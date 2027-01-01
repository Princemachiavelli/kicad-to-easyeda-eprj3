'use strict';
// Records that the format check of easyeda-format-skill refuses (issue #5)
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, convert } = require('./helper');

const { of } = convert({
  'demo.kicad_pcb': board(`(arc (start 0 0) (mid 1 1) (end 2 0) (width 0.2) (layer "F.Cu") (net 1))
    (gr_arc (start 0 5) (mid 1 6) (end 2 5) (stroke (width 0.1) (type solid)) (layer "F.SilkS"))
    (footprint "R" (layer "F.Cu") (at 10 10) (property "Reference" "R1" (at 0 0) (layer "F.SilkS"))
      (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu" "F.Mask" "F.Paste") (net 1 "A")))`)
});
const pcb = of('PCB')[0], footprint = of('FOOTPRINT')[0];

test('a footprint has the canvas fields of a board', () => {
  const [canvas] = footprint.of('CANVAS');
  for (const field of ['unit', 'gridXSize', 'gridYSize', 'snapXSize', 'snapYSize', 'gridType', 'multiGridType',
    'highlightValue', 'layerBrightness']) assert.ok(field in canvas.body, field);
  assert.equal(canvas.body.unit, 'mil');
});
test('a footprint has no PART, which belongs to a symbol', () => assert.equal(footprint.of('PART').length, 0));
test('there is no rule selector without a rule', () => assert.equal(pcb.of('RULE_SELECTOR').length, 0));
test('the preferences are complete', () => assert.equal(pcb.of('PREFERENCE')[0].body.preferenceConfig, ''));
test('an arc has its type', () => assert.deepEqual(pcb.of('ARC').map(r => r.body.arcType), ['DOT', 'DOT']));
