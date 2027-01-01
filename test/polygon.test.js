'use strict';
// scripts/lib/polygon.js: copper areas with holes, made smaller by a distance.
const test = require('node:test');
const assert = require('node:assert/strict');
const { area, splitRing, inset, groupRings, distanceToSegment } = require('../scripts/lib/polygon');

const near = (a, b, tolerance) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not ${b}`);
const square = (x, y, size) => [[x, y], [x + size, y], [x + size, y + size], [x, y + size]];
const inside = (rings, [x, y]) => {
  let count = 0;
  for (const ring of rings) ring.forEach(([x1, y1], i) => {
    const [x2, y2] = ring[(i + 1) % ring.length];
    if ((y1 > y) !== (y2 > y) && x < (x2 - x1) * (y - y1) / (y2 - y1) + x1) count++;
  });
  return count % 2 === 1;
};
const edgeDistance = (rings, p) => Math.min(...rings.flatMap(ring =>
  ring.map((a, i) => distanceToSegment(p, a, ring[(i + 1) % ring.length]))));

// 10 mm square with a 2 mm hole, as KiCad writes it: a line goes to the hole and back
const withHole = [[0, 0], [1e7, 0], [1e7, 1e7], [0, 1e7], [0, 5e6],
  [4e6, 5e6], [4e6, 6e6], [6e6, 6e6], [6e6, 4e6], [4e6, 4e6], [4e6, 5e6], [0, 5e6]];

test('splitRing separates a hole from the edge', () => {
  const rings = splitRing(withHole);
  assert.deepEqual(rings.map(area).sort((a, b) => a - b), [-4e12, 1e14]);
});
test('splitRing gives the same result for a clockwise ring', () => {
  const rings = splitRing(withHole.slice().reverse());
  assert.deepEqual(rings.map(area).sort((a, b) => a - b), [-4e12, 1e14]);
});
test('the edge moves in, and the hole grows with round corners', () => {
  const d = 1e5;
  const [outer, hole] = inset(splitRing(withHole), d).sort((a, b) => area(b) - area(a));
  near(area(outer), (1e7 - 2 * d) ** 2, 1);
  near(-area(hole), 4e12 + 4 * 2e6 * d + Math.PI * d * d, 0.01 * d * d);
});
test('a part that is narrower than the distance is lost, the remainder stays', () => {
  // Two squares with a bar of 0.1 mm between them
  const dumbbell = [[0, 0], [1e6, 0], [1e6, 45e4], [2e6, 45e4], [2e6, 0], [3e6, 0], [3e6, 1e6], [2e6, 1e6],
    [2e6, 55e4], [1e6, 55e4], [1e6, 1e6], [0, 1e6]];
  assert.equal(inset([dumbbell], 4e4).length, 1);
  const parts = inset([dumbbell], 1e5);
  assert.equal(parts.length, 2);
  for (const p of parts) near(area(p), 8e5 ** 2, 1e9);
  assert.deepEqual(inset([square(0, 0, 1e5)], 6e4), []);
});
test('groupRings puts each hole in its area', () => {
  const hole = (x, y) => square(x, y, 1e6).reverse();
  const areas = groupRings([hole(2e6, 2e6), square(0, 0, 5e6), square(6e6, 0, 5e6), hole(7e6, 1e6), hole(9e6, 1e6)]);
  assert.deepEqual(areas.map(a => a.length), [2, 3]);
});
test('random shapes: the result has all points that are farther from the edge than the distance', () => {
  let seed = 1;
  const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  for (let shape = 0; shape < (Number(process.env.SHAPES) || 200); shape++) {
    const star = (r0, r1, n) => Array.from({ length: n }, (_, i) => {
      const r = r0 + (r1 - r0) * random(), a = 2 * Math.PI * (i + random() * 0.9) / n;
      return [Math.round(r * Math.cos(a)), Math.round(r * Math.sin(a))];
    });
    const rings = [star(3e6, 1e7, 8 + Math.floor(random() * 60))];
    if (random() < 0.5) rings.push(star(5e5, 2e6, 5 + Math.floor(random() * 20)).reverse());
    const d = 2e4 + random() * 8e5;
    const result = inset(rings, d);
    assert.ok(result, `shape ${shape} has no result`);
    for (let k = 0; k < 300; k++) {
      const p = [(random() * 2 - 1) * 1e7, (random() * 2 - 1) * 1e7];
      const distance = edgeDistance(rings, p);
      if (Math.abs(distance - d) < 0.01 * d + 3000) continue; // arcs are polylines
      assert.equal(inside(result, p), inside(rings, p) && distance > d, `shape ${shape}, point ${p}`);
    }
  }
});
