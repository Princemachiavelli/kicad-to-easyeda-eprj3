'use strict';
// A roundrect pad keeps its corner radius.
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, convert } = require('./helper');

const pad = (number, shape, extra = '') =>
  `(pad "${number}" smd ${shape} (at ${number} 0) (size 1 2) (layers "F.Cu" "F.Mask" "F.Paste") ${extra})`;
const { of } = convert({
  'demo.kicad_pcb': board(`(footprint "R" (layer "F.Cu") (at 10 10)
    (property "Reference" "R1" (at 0 0) (layer "F.SilkS"))
    ${pad(1, 'roundrect', '(roundrect_rratio 0.25)')} ${pad(2, 'roundrect', '(roundrect_rratio 0.5)')}
    ${pad(3, 'rect')})`)
});
const radius = Object.fromEntries(of('FOOTPRINT')[0].of('PAD').map(r => [r.body.num, r.body.defaultPad.radius]));

test('the radius is percent of half of the short side', () => assert.equal(radius[1], 50));
test('a ratio of 0.5 is a full round end', () => assert.equal(radius[2], 100));
test('a rect pad has no radius', () => assert.equal(radius[3], 0));
