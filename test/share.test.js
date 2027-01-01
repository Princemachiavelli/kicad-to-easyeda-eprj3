'use strict';
// Equal parts have one footprint document, also when they have different rotations.
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, convert } = require('./helper');

const part = (ref, x, angle, size = 1) => `(footprint "L:R" (layer "F.Cu") (at ${x} 10 ${angle})
  (property "Reference" "${ref}" (at 0 0) (layer "F.SilkS"))
  (pad "1" smd rect (at -1 0 ${angle}) (size ${size} 1) (layers "F.Cu" "F.Mask" "F.Paste") (net 1 "A")))`;

test('the rotation on the board does not make a new footprint', () => {
  const { of } = convert({ 'demo.kicad_pcb': board(part('R1', 10, 0) + part('R2', 20, 90) + part('R3', 30, 45) + part('R4', 40, 0, 2)) });
  const pcb = of('PCB')[0];
  const footprints = pcb.of('COMPONENT').map(c => pcb.attrs(c.id).Footprint);
  assert.equal(footprints[1], footprints[0]);
  assert.equal(footprints[2], footprints[0]);
  assert.notEqual(footprints[3], footprints[0]); // a pad with a different size
  assert.equal(of('FOOTPRINT').length, 2);
});
