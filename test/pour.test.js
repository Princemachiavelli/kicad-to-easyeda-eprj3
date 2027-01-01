'use strict';
// The fill of a zone plus the pen of EasyEDA is the copper of KiCad.
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, convert, near } = require('./helper');

const zone = (layer, minThickness, pts) => `(zone (net 1) (net_name "A") (layer "${layer}") (min_thickness ${minThickness})
  (polygon (pts (xy 0 0) (xy 30 0) (xy 30 20) (xy 0 20)))
  (filled_polygon (layer "${layer}") (pts ${pts})))`;
const square = '(xy 1 1) (xy 11 1) (xy 11 11) (xy 1 11)';
// A 2 mm hole, which KiCad connects with the edge: (1 5) to (5 5) and back
const withHole = '(xy 1 5) (xy 5 5) (xy 7 5) (xy 7 7) (xy 5 7) (xy 5 5) (xy 1 5) (xy 1 11) (xy 11 11) (xy 11 1) (xy 1 1)';
const box = path => {
  const v = path.filter(n => typeof n === 'number').map(n => n * 0.254);
  const xs = v.filter((_, i) => i % 2 === 0), ys = v.filter((_, i) => i % 2);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
const same = (got, want) => assert.ok(got.every((v, i) => near(v, want[i])), JSON.stringify({ got, want }));
const pours = (text, args) => {
  const { of, output } = convert({ 'demo.kicad_pcb': text }, args);
  return { output, pour: of('PCB')[0].of('POUR').map(r => r.body), fill: of('PCB')[0].of('POURED').map(r => r.body.pourFill) };
};

test('the pen is thinner than the minimum width of the zone', () => {
  const { pour } = pours(board(zone('F.Cu', 0.2, square) + zone('B.Cu', 0.5, square)));
  assert.deepEqual(pour.map(p => p.pourType.fineness), [6, 8]); // 0.2 mm = 7.9 mil
  const thin = pours(board(zone('F.Cu', 0.5, square)), ['--pour-fineness', '3']);
  assert.equal(thin.pour[0].pourType.fineness, 3);
});
test('the fill is smaller by half of the pen and 2 um', () => {
  const { fill, output } = pours(board(zone('F.Cu', 0.2, square)));
  const d = 3 * 0.0254 + 0.002;
  assert.equal(fill[0].length, 1);
  same(box(fill[0][0].path[0]), [1 + d, -11 + d, 11 - d, -1 - d]);
  assert.ok(!output.includes('warn:'), output);
});
test('a hole becomes a path of its own, and is larger', () => {
  const { fill } = pours(board(zone('F.Cu', 0.2, withHole)));
  const d = 3 * 0.0254 + 0.002;
  assert.equal(fill[0].length, 1);
  assert.equal(fill[0][0].path.length, 2);
  same(box(fill[0][0].path[1]), [5 - d, -7 - d, 7 + d, -5 + d]);
});
test('a part that is narrower than the pen gives a warning', () => {
  const bar = '(xy 1 1) (xy 5 1) (xy 5 2.95) (xy 9 2.95) (xy 9 1) (xy 13 1) (xy 13 5) (xy 9 5) (xy 9 3.05) (xy 5 3.05) (xy 5 5) (xy 1 5)';
  assert.match(pours(board(zone('F.Cu', 0.2, bar))).output, /narrower than the pen of 6 mil/);
});
test('the fills of KiCad 5 are already smaller', () => {
  const { pour, fill } = pours(board(zone('F.Cu', 0.2, square)).replace('20241229', '20171130'));
  assert.equal(pour[0].pourType.fineness, 7);
  same(box(fill[0][0].path[0]), [1, -11, 11, -1]);
});
