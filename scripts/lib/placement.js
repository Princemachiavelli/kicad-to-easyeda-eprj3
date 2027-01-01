'use strict';
/**
 * placement.js — the position and the rotation of each part as in a placement
 * file (CPL) for JLCPCB.
 *
 * The zero position of a footprint is different in KiCad and in the library of
 * LCSC, so the placement file for JLCPCB has corrected values. The COMPONENT gets
 * these values, and its footprint the opposite change: nothing moves on the board.
 */
const { uuid, readRecords, writeRecords } = require('./eprj3');
const { warn } = require('./convert-util');

const round = (v, digits) => Number(v.toFixed(digits));
const full = angle => round(((angle % 360) + 360) % 360, 4);

// The change of a part in the coordinates of its footprint
function changeOf(body, place) {
  const a = body.angle * Math.PI / 180;
  const dx = place.x - body.x, dy = place.y - body.y;
  return {
    x: round(dx * Math.cos(a) + dy * Math.sin(a), 2),
    y: round(dy * Math.cos(a) - dx * Math.sin(a), 2),
    turn: full(place.angle - body.angle)
  };
}

function movePath(path, move) {
  if (Array.isArray(path[0])) return path.map(p => movePath(p, move));
  if (path[0] === 'CIRCLE') return ['CIRCLE', ...move(path[1], path[2]), ...path.slice(3)];
  const out = [];
  for (let i = 0; i < path.length;) {
    if (path[i] === 'ARC') { out.push(path[i], path[i + 1]); i += 2; }
    else if (path[i] === 'L') out.push(path[i++]);
    else if (typeof path[i] === 'string') throw new Error(`"${path[i]}" in the path of a footprint`);
    else { out.push(...move(path[i], path[i + 1])); i += 2; }
  }
  return out;
}

function moveFootprint(records, { x: x0, y: y0, turn }) {
  const a = turn * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  const move = (x, y) => [
    round((x - x0) * cos + (y - y0) * sin, 5),
    round((y - y0) * cos - (x - x0) * sin, 5)
  ];
  return records.map(r => {
    const body = { ...r.body };
    if (Array.isArray(body.path)) body.path = movePath(body.path, move);
    if (r.type === 'PAD') {
      [body.centerX, body.centerY] = move(body.centerX, body.centerY);
      body.padAngle = full(body.padAngle - turn);
    }
    return { ...r, body };
  });
}

// places: readPlacements() of part-tables.js
function applyPlacements(boardFile, places) {
  const docs = [];
  for (const r of readRecords(boardFile)) {
    if (r.type === 'DOCHEAD') docs.push([]);
    docs[docs.length - 1].push(r);
  }
  const board = docs[docs.length - 1];
  const attrs = new Map();
  for (const r of board) {
    if (r.type === 'ATTR') attrs.set(r.body.parentId + ' ' + r.body.key, r.body);
  }
  const open = new Map(places);
  const users = new Map(); // footprint → change → { change, parts }
  for (const { id, type, body } of board) {
    if (type !== 'COMPONENT') continue;
    const ref = attrs.get(id + ' Designator'), footprint = attrs.get(id + ' Footprint');
    if (!ref || !footprint) continue;
    let place = open.get(ref.value);
    open.delete(ref.value);
    // KiCad and JLCPCB count the rotation of the bottom side in different ways
    if (place && (place.bottom || body.layerId === 2)) {
      warn(`cpl: ${ref.value} is on the bottom side and keeps its KiCad position`);
      place = null;
    }
    const change = place ? changeOf(body, place) : { x: 0, y: 0, turn: 0 };
    if (!users.has(footprint.value)) users.set(footprint.value, new Map());
    const changes = users.get(footprint.value), key = JSON.stringify(change);
    if (!changes.has(key)) changes.set(key, { change, parts: [] });
    changes.get(key).parts.push(footprint);
    if (place) Object.assign(body, { x: place.x, y: place.y, angle: place.angle });
  }
  if (open.size) throw new Error(`In the placement file, but not on the board: ${[...open.keys()].join(', ')}`);

  const out = docs.flatMap(doc => {
    const changes = users.get(doc[0].body.uuid);
    if (!changes) return [doc];
    // Parts with one KiCad footprint can need different changes: one copy for each
    return [...changes.values()].map(({ change, parts }, i) => {
      const moved = moveFootprint(doc, change);
      if (i) {
        const id = uuid(16);
        moved[0].head = { ...moved[0].head };
        moved[0].body.uuid = id;
        for (const footprint of parts) footprint.value = id;
      }
      return moved;
    });
  });
  writeRecords(boardFile, out.flat());
}

module.exports = { applyPlacements };
