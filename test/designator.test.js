'use strict';
// A designator has the place, the layer and the visibility that it has in KiCad.
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, convert, MIL, near } = require('./helper');

const part = (ref, side, field) => `(footprint "${ref}" (layer "${side}.Cu") (at 10 20 90) ${field})`;
const effects = more => `(effects (font (size 0.8 0.8) (thickness 0.12)) ${more})`;
const { of } = convert({
  'demo.kicad_pcb': board([
    part('R1', 'F', `(property "Reference" "R1" (at 2 1 0) (layer "F.SilkS") ${effects('(justify left)')})`),
    part('R2', 'F', `(property "Reference" "R2" (at 0 0 90) (layer "F.Fab") ${effects('')})`),
    part('R3', 'F', `(property "Reference" "R3" (at 0 0 90) (layer "F.SilkS") (hide yes) ${effects('')})`),
    part('R4', 'B', `(property "Reference" "R4" (at 0 0 90) (layer "B.SilkS") ${effects('(justify mirror)')})`),
    part('R5', 'F', `(fp_text reference "R5" (at 0 0 90) (layer "F.SilkS") hide ${effects('')})`)
  ].join(' '))
});
const fields = Object.fromEntries(of('PCB')[0].of('ATTR')
  .filter(r => r.body.key === 'Designator').map(r => [r.body.value, r.body]));

test('the offset turns with the footprint, the angle of the text does not', () => {
  // (2, 1) in a footprint that is turned by 90 degrees: 1 mm right, 2 mm up
  assert.ok(near(fields.R1.x, 11 * MIL) && near(fields.R1.y, -18 * MIL), JSON.stringify(fields.R1));
  assert.equal(fields.R1.angle, 0);
});
test('size, line width and justification are those of KiCad', () => {
  assert.ok(near(fields.R1.fontSize, 0.8 * MIL) && near(fields.R1.strokeWidth, 0.12 * MIL));
  assert.equal(fields.R1.origin, 'LEFT_MIDDLE');
  assert.equal(fields.R2.origin, 'CENTER_MIDDLE');
});
test('a designator on the fabrication layer is not on the silkscreen', () => {
  assert.deepEqual([fields.R1, fields.R2, fields.R4].map(f => f.layerId), [3, 9, 4]);
});
test('a hidden designator stays hidden', () => {
  assert.deepEqual(['R1', 'R2', 'R3', 'R4', 'R5'].map(r => fields[r].valueVisible), [true, true, false, true, false]);
});
test('a designator on the bottom is mirrored', () => {
  assert.deepEqual([fields.R1.mirror, fields.R4.mirror], [false, true]);
});
