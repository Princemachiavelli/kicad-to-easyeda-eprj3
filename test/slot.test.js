'use strict';
// An oval drill is a slot, not a round hole with the long side as diameter.
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, convert, MIL, near } = require('./helper');

const pad = (number, drill, angle = 0) =>
  `(pad "${number}" thru_hole oval (at 0 ${number} ${angle}) (size 1 2) (drill ${drill}) (layers "*.Cu" "*.Mask"))`;
const { of } = convert({
  'demo.kicad_pcb': board(`(footprint "USB" (layer "F.Cu") (at 10 10)
    (property "Reference" "J1" (at 0 0) (layer "F.SilkS"))
    ${pad(1, 'oval 0.6 1.7')} ${pad(2, 'oval 1.7 0.6')} ${pad(3, '0.8')} ${pad(4, 'oval 0.9')})`)
});
const pads = Object.fromEntries(of('FOOTPRINT')[0].of('PAD').map(r => [r.body.num, r.body]));

test('a tall slot has the long side as the width and is turned by 90 degrees', () => {
  assert.equal(pads[1].hole.holeType, 'SLOT');
  assert.ok(near(pads[1].hole.width, 1.7 * MIL) && near(pads[1].hole.height, 0.6 * MIL));
  assert.equal(pads[1].relativeAngle, 90);
});
test('a wide slot is not turned', () => {
  assert.equal(pads[2].hole.holeType, 'SLOT');
  assert.ok(near(pads[2].hole.width, 1.7 * MIL) && near(pads[2].hole.height, 0.6 * MIL));
  assert.equal(pads[2].relativeAngle, 0);
});
test('a round drill stays round', () => {
  for (const [n, d] of [[3, 0.8], [4, 0.9]]) {
    assert.equal(pads[n].hole.holeType, 'ROUND');
    assert.ok(near(pads[n].hole.width, d * MIL) && near(pads[n].hole.height, d * MIL));
    assert.equal(pads[n].relativeAngle, 0);
  }
});
