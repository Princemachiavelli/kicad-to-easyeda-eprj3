'use strict';
// The copper of a net tie is a bridge between its nets, on the board.
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, convert, MIL, near } = require('./helper');

const tie = (ref, side, angle, shape) => `(footprint "NetTie" (layer "${side}.Cu") (at 10 20 ${angle})
  (property "Reference" "${ref}" (at 0 0) (layer "${side}.SilkS"))
  (net_tie_pad_groups "1, 2")
  ${shape}
  (fp_line (start -1 1) (end 1 1) (stroke (width 0.1) (type solid)) (layer "${side}.SilkS"))
  (pad "1" smd circle (at -0.5 0 ${angle}) (size 0.5 0.5) (layers "${side}.Cu") (net 1 "A"))
  (pad "2" smd circle (at 0.5 0 ${angle}) (size 0.5 0.5) (layers "${side}.Cu") (net 2 "B")))`;
const poly = side => `(fp_poly (pts (xy -0.5 -0.1) (xy 0.5 -0.1) (xy 0.5 0.1) (xy -0.5 0.1))
  (stroke (width 0) (type solid)) (fill yes) (layer "${side}.Cu"))`;
const { of } = convert({
  'demo.kicad_pcb': board(tie('NT1', 'F', 0, poly('F')) + tie('NT2', 'B', 90, poly('B')))
});
const fills = of('PCB')[0].of('FILL').map(r => r.body);
const box = path => {
  const v = path[0].filter(n => typeof n === 'number');
  const xs = v.filter((_, i) => i % 2 === 0), ys = v.filter((_, i) => i % 2);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(n => n / MIL);
};
const same = (got, want) => assert.ok(got.every((v, i) => near(v, want[i])), JSON.stringify({ got, want }));

test('there is one bridge for each net tie, with both nets', () => {
  assert.equal(fills.length, 2);
  for (const f of fills) {
    assert.equal(f.isBridgingCopper, true);
    assert.deepEqual(f.networkList, ['A', 'B']);
  }
  assert.deepEqual(fills.map(f => f.layerId), [1, 2]);
});
test('the copper is where KiCad has it, also when the footprint is turned', () => {
  same(box(fills[0].path), [9.5, -20.1, 10.5, -19.9]);
  same(box(fills[1].path), [9.9, -20.5, 10.1, -19.5]);
});
test('the copper is no longer a drawing in the footprint', () => {
  for (const doc of of('FOOTPRINT')) assert.equal(doc.of('POLY', 'FILL').length, 1);
});
