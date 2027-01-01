'use strict';
// The escape sequences of KiCad strings
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, convert } = require('./helper');

test('a text with two lines keeps the line break', () => {
  const { of } = convert({
    'demo.kicad_pcb': board(String.raw`(gr_text "A \"1\"\nB\\n" (at 5 5) (layer "F.SilkS")
      (effects (font (size 1 1) (thickness 0.15))))`)
  });
  assert.equal(of('PCB')[0].of('STRING')[0].body.text, 'A "1"\nB\\n');
});
