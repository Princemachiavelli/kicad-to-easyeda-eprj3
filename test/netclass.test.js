'use strict';
// The default net class of the .kicad_pro gives the default track and via.
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, convert, MIL, near } = require('./helper');

const rules = classes => {
  const { of } = convert({
    'demo.kicad_pcb': board(''),
    'demo.kicad_pro': JSON.stringify({ net_settings: { classes } })
  });
  const rule = id => of('PCB')[0].of('RULE').find(r => r.id === id).body.ruleContext;
  return [rule('["RULE","TRACK","copperThickness1oz"]').track.content[0].stroDef, rule('["RULE","RADIUS","viaSize"]')];
};
const Default = { name: 'Default', track_width: 0.3, via_diameter: 0.7, via_drill: 0.4 };

test('KiCad 6 and later have a list of net classes', () => {
  const [track, via] = rules([{ name: 'Power', track_width: 2 }, Default]);
  assert.ok(near(track, 0.3 * MIL), String(track));
  assert.ok(near(via.defRadius, 0.35 * MIL) && near(via.defInner, 0.2 * MIL), JSON.stringify(via));
});
test('an object with the names as keys still works', () => {
  assert.ok(near(rules({ Default })[0], 0.3 * MIL));
});
