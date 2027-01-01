'use strict';
/**
 * polygon.js — the copper areas of KiCad, smaller by a distance.
 *
 * EasyEDA draws the edge of a poured area with a round pen, which makes the area
 * larger by half of the pen on all sides. The stored area must be smaller by the
 * same distance. KiCad's zone filler leaves no part that is narrower than the
 * minimum width of the zone, so a pen below that width loses no connection.
 *
 * Coordinates are nanometers. Points are [x, y]; a ring is a list of points that
 * does not repeat the first one. The copper is on the left side of each ring: an
 * outer ring is counterclockwise (Y up), a hole is clockwise.
 */

const ARC_STEP = Math.PI / 32;

function area(ring) {
  let twice = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    twice += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return twice / 2;
}

// KiCad writes an area with holes as one ring: a line that goes to the hole and
// comes back connects each hole with the edge. Remove these lines.
// Returns the outer ring(s) and the holes.
function splitRing(points) {
  const pts = points.filter((p, i) => {
    const q = points[(i + points.length - 1) % points.length];
    return p[0] !== q[0] || p[1] !== q[1];
  });
  const n = pts.length;
  const next = pts.map((_, i) => (i + 1) % n);
  const prev = pts.map((_, i) => (i + n - 1) % n);
  const alive = pts.map(() => true);
  const waiting = new Map(); // "from>to" → edges (edge i goes from point i to point i + 1)
  for (let i = 0; i < n; i++) {
    const from = pts[i].join(), to = pts[(i + 1) % n].join();
    const back = waiting.get(to + '>' + from);
    if (!back || !back.length) {
      const key = from + '>' + to;
      if (waiting.has(key)) waiting.get(key).push(i); else waiting.set(key, [i]);
      continue;
    }
    const j = back.pop();
    const [a, b, c, d] = [prev[j], next[j], prev[i], next[i]];
    if (a !== i) { next[a] = d; prev[d] = a; }
    if (b !== i) { next[c] = b; prev[b] = c; }
    alive[i] = alive[j] = false;
  }
  const rings = [];
  for (let i = 0; i < n; i++) {
    if (!alive[i]) continue;
    const ring = [];
    for (let e = i; alive[e]; e = next[e]) { ring.push(pts[e]); alive[e] = false; }
    if (ring.length > 2 && area(ring) !== 0) rings.push(ring);
  }
  const largest = rings.reduce((m, r) => (Math.abs(area(r)) > Math.abs(m) ? area(r) : m), 0);
  if (largest < 0) for (const r of rings) r.reverse();
  return rings;
}

// Points that are on the line between their neighbors have no direction change.
function withoutStraightPoints(ring) {
  const out = ring.slice();
  for (let i = 0; i < out.length && out.length > 3;) {
    const a = out[(i + out.length - 1) % out.length], p = out[i], b = out[(i + 1) % out.length];
    const ux = p[0] - a[0], uy = p[1] - a[1], vx = b[0] - p[0], vy = b[1] - p[1];
    const off = Math.abs(ux * vy - uy * vx) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
    if (off < 0.5 && ux * vx + uy * vy > 0) out.splice(i, 1);
    else i++;
  }
  return out;
}

// The ring moved by d to the copper side. At an inner corner of the copper it
// follows an arc. At an outer corner the two lines are cut at their crossing. If
// an edge is too short for that, the lines go on and cross other lines: trace()
// leaves out what is behind a crossing.
// Returns the points, and for each point whether a moved edge starts there.
function moveRing(ring, d) {
  const n = ring.length;
  const edges = ring.map((p, i) => {
    const q = ring[(i + 1) % n];
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    return { length, ux: (q[0] - p[0]) / length, uy: (q[1] - p[1]) / length };
  });
  const corners = ring.map((_, i) => {
    const e = edges[(i + n - 1) % n], f = edges[i];
    const cross = e.ux * f.uy - e.uy * f.ux, dot = e.ux * f.ux + e.uy * f.uy;
    return { cross, dot, cut: cross >= 0 ? d * cross / Math.max(1 + dot, 1e-12) : 0 };
  });
  const short = edges.map((e, i) => corners[i].cut + corners[(i + 1) % n].cut >= e.length);
  const out = [];
  ring.forEach(([x, y], i) => {
    const e = edges[(i + n - 1) % n], f = edges[i], { cross, dot, cut } = corners[i];
    const from = [x - e.uy * d, y + e.ux * d], to = [x - f.uy * d, y + f.ux * d];
    if (cross < 0) {
      const start = Math.atan2(e.ux, -e.uy), turn = Math.atan2(cross, dot);
      const steps = Math.max(1, Math.ceil(-turn / ARC_STEP));
      out.push({ p: from });
      for (let k = 1; k < steps; k++) {
        const a = start + turn * k / steps;
        out.push({ p: [x + d * Math.cos(a), y + d * Math.sin(a)] });
      }
      out.push({ p: to, edge: true });
    } else if (cut < 1 || (!short[(i + n - 1) % n] && !short[i])) {
      out.push({ p: [from[0] - e.ux * cut, from[1] - e.uy * cut], edge: true });
    } else {
      out.push({ p: from }, { p: [x, y] }, { p: to, edge: true });
    }
  });
  return out;
}

function distanceToSegment([x, y], [x1, y1], [x2, y2]) {
  const dx = x2 - x1, dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - x1 - t * dx, y - y1 - t * dy);
}

// Segments of the moved rings, each with its crossings { t, other, s } in order
function crossings(rings) {
  const segments = [];
  for (const ring of rings) {
    const first = segments.length;
    ring.forEach(({ p, edge }, i) => {
      const q = ring[(i + 1) % ring.length].p;
      segments.push({
        p, q, edge, cuts: [], seen: new Set(),
        next: i + 1 < ring.length ? first + i + 1 : first,
        minX: Math.min(p[0], q[0]), maxX: Math.max(p[0], q[0]),
        minY: Math.min(p[1], q[1]), maxY: Math.max(p[1], q[1])
      });
    });
  }
  let active = [];
  for (const i of segments.map((_, k) => k).sort((a, b) => segments[a].minX - segments[b].minX)) {
    const a = segments[i];
    active = active.filter(j => segments[j].maxX >= a.minX);
    for (const j of active) {
      const b = segments[j];
      if (b.minY > a.maxY || b.maxY < a.minY || a.next === j || b.next === i) continue;
      const rx = a.q[0] - a.p[0], ry = a.q[1] - a.p[1], sx = b.q[0] - b.p[0], sy = b.q[1] - b.p[1];
      const cross = rx * sy - ry * sx;
      if (cross === 0) continue;
      const wx = b.p[0] - a.p[0], wy = b.p[1] - a.p[1];
      const t = (wx * sy - wy * sx) / cross, s = (wx * ry - wy * rx) / cross;
      if (t < 0 || t >= 1 || s < 0 || s >= 1) continue;
      a.cuts.push({ t, other: j, s });
      b.cuts.push({ t: s, other: i, s: t });
    }
    active.push(i);
  }
  for (const s of segments) s.cuts.sort((a, b) => a.t - b.t);
  return segments;
}

// Follow the edge of the smaller area from a point that is on it. At a crossing
// the edge always goes on with the other line. Returns the ring, or null.
function trace(segments, start, startT) {
  const pointAt = (s, t) => [s.p[0] + (s.q[0] - s.p[0]) * t, s.p[1] + (s.q[1] - s.p[1]) * t];
  const ring = [];
  let i = start, t = startT, limit = segments.length * 4 + 100;
  for (;;) {
    const s = segments[i];
    const k = s.cuts.findIndex(c => c.t > t);
    const end = k < 0 ? 1 : s.cuts[k].t;
    s.seen.add(k < 0 ? s.cuts.length : k);
    if (i === start && ring.length && t < startT && end >= startT) return ring;
    if (--limit < 0) return null;
    ring.push(pointAt(s, end));
    if (k < 0) { i = s.next; t = -1; } else { i = s.cuts[k].other; t = s.cuts[k].s; }
  }
}

// Make the area smaller by d. Returns the rings, or null if that is not possible.
// A part that is narrower than 2 d is lost. It changes the number of rings when
// it was a connection between other parts.
function inset(rings, d) {
  const source = rings.map(withoutStraightPoints);
  const segments = crossings(source.map(r => moveRing(r, d)));
  const clear = p => source.every(ring => ring.every((a, i) =>
    distanceToSegment(p, a, ring[(i + 1) % ring.length]) >= d - 1));
  const out = [];
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (!s.edge) continue;
    const length = Math.hypot(s.q[0] - s.p[0], s.q[1] - s.p[1]);
    for (let k = 0; k <= s.cuts.length; k++) {
      const from = k ? s.cuts[k - 1].t : 0, to = k < s.cuts.length ? s.cuts[k].t : 1;
      if (s.seen.has(k) || (to - from) * length < 2000) continue;
      const t = (from + to) / 2;
      if (!clear([s.p[0] + (s.q[0] - s.p[0]) * t, s.p[1] + (s.q[1] - s.p[1]) * t])) continue;
      const ring = trace(segments, i, t);
      if (!ring) return null;
      if (ring.length > 2) out.push(ring);
    }
  }
  return out;
}

function contains(ring, [x, y]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Rings → one list [outer, ...holes] for each separate area
function groupRings(rings) {
  const areas = rings.filter(r => area(r) > 0).map(r => [r]);
  for (const hole of rings.filter(r => area(r) < 0)) {
    const around = areas.filter(([outer]) => contains(outer, hole[0]))
      .sort((a, b) => area(a[0]) - area(b[0]))[0];
    if (around) around.push(hole);
  }
  return areas;
}

module.exports = { area, splitRing, inset, groupRings, distanceToSegment };
