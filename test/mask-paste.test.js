'use strict';
// The solder mask and the paste are open only where KiCad opens them.
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, convert, MIL, near } = require('./helper');

const pad = (number, type, layers, extra = '') =>
  `(pad "${number}" ${type} rect (at ${number} 0) (size 1 2) ${type === 'smd' ? '' : '(drill 0.5)'} (layers ${layers}) ${extra})`;
const footprint = (side, pads) => `(footprint "${side}" (layer "${side}.Cu") (at 10 10)
  (property "Reference" "R${side}" (at 0 0) (layer "${side}.SilkS")) ${pads})`;
const { of } = convert({
  'demo.kicad_pcb': board(footprint('F', [
    pad(1, 'smd', '"F.Cu" "F.Mask" "F.Paste"'), pad(2, 'smd', '"F.Cu" "F.Mask"'), pad(3, 'smd', '"F.Cu"'),
    pad(4, 'thru_hole', '"*.Cu" "*.Mask"'), pad(5, 'thru_hole', '"*.Cu" "F.Mask"'),
    pad(6, 'smd', '"F.Cu" "F.Mask" "F.Paste"', '(solder_mask_margin 0.1) (solder_paste_margin -0.2)')
  ].join(' ')) + footprint('B', [
    pad(1, 'smd', '"B.Cu" "B.Mask"'), pad(2, 'thru_hole', '"*.Cu" "F.Mask"')
  ].join(' ')), '(setup (pad_to_mask_clearance 0.05) (pad_to_paste_clearance -0.01))')
});
const values = side => Object.fromEntries(of('FOOTPRINT').find(d => d.of('META')[0].body.title === side).of('PAD')
  .map(({ body: b }) => [b.num, [b.topSolderExpansion, b.bottomSolderExpansion, b.topPasteExpansion, b.bottomPasteExpansion]]));
const F = values('F'), B = values('B');
const same = (got, want) => assert.ok(got.every((v, i) => near(v, want[i])), JSON.stringify({ got, want }));
const mask = 0.05 * MIL, paste = -0.01 * MIL, closed = -1000;

test('usual pads follow the rule of the board', () => {
  for (const n of [1, 4]) assert.deepEqual(F[n], [null, null, null, null]);
});
test('a pad without paste layer gets no paste', () => same(F[2], [mask, mask, closed, closed]));
test('a pad without mask layer stays covered', () => same(F[3], [closed, closed, closed, closed]));
test('a through hole pad can be open on one side only', () => same(F[5], [mask, closed, closed, closed]));
test('margins of a pad replace those of the board', () => same(F[6], [0.1 * MIL, 0.1 * MIL, -0.2 * MIL, -0.2 * MIL]));
test('a footprint on the bottom has its sides exchanged', () => {
  same(B[1], [mask, mask, closed, closed]);
  same(B[2], [closed, mask, closed, closed]);
});
test('the rules have the margins of the board', () => {
  const rule = id => of('PCB')[0].of('RULE').find(r => r.id.includes(id)).body.ruleContext;
  for (const key of ['padTopExpan', 'padBotExpan']) {
    assert.ok(near(rule('solderMaskExpansion')[key], mask));
    assert.ok(near(rule('pasteMaskExpansion')[key], paste));
  }
});
