'use strict';
// Clearances and thermal reliefs of KiCad are the design rules in EasyEDA.
const test = require('node:test');
const assert = require('node:assert/strict');
const { board, convert, MIL, near } = require('./helper');

const zone = (clearance, mode = '', gap = 0.2) => `(zone (net 1) (net_name "A") (layer "F.Cu") (min_thickness 0.2)
  (connect_pads ${mode} (clearance ${clearance})) (fill yes (thermal_gap ${gap}) (thermal_bridge_width 0.3))
  (polygon (pts (xy 0 0) (xy 30 0) (xy 30 20))))`;
const keepout = '(zone (layer "F.Cu") (connect_pads (clearance 0)) (keepout (tracks not_allowed)) (polygon (pts (xy 0 0) (xy 3 0) (xy 3 2))))';
const rules = (items, rules = { min_clearance: 0.1, min_copper_edge_clearance: 0.3, min_hole_clearance: 0.25 }) => {
  const { of, output } = convert({
    'demo.kicad_pcb': board(items),
    'demo.kicad_pro': JSON.stringify({
      board: { design_settings: { rules } }, net_settings: { classes: { Default: { clearance: 0.15 } } }
    })
  });
  const rule = id => of('PCB')[0].of('RULE').find(r => r.id.includes(id)).body.ruleContext;
  return { output, table: rule('"SAFE","copperThickness1oz"').safeSpacing[0].content, copper: rule('copperRegion') };
};
const same = (values, mm) => assert.ok(values.every(v => near(v, mm * MIL)), JSON.stringify({ values, mm }));

test('the clearance table has the clearances of the net class, the zones, the edge and the holes', () => {
  const { table, output } = rules(zone(0.18) + keepout);
  same(table.slice(0, 7).flat(), 0.15);
  same(table[7], 0.18);
  same(table.slice(8, 11).map(row => row[7]), 0.18);
  same(table[11], 0.3);
  same(table[12], 0.25);
  assert.deepEqual(table.map(row => row.length), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 11, 12]);
  assert.ok(!output.includes('warn:'), output);
});
test('a zone never has a smaller clearance than its net class', () => same(rules(zone(0.05)).table[7], 0.15));
test('without zones and limits the values of the template stay', () => {
  const { table } = rules('', {});
  assert.equal(table[7][0], 10);
  assert.equal(table[12][0], 6.929);
});
test('the thermal relief is that of the zones', () => {
  const { copper } = rules(zone(0.18));
  for (const pad of [copper.sglPad, copper.mulPad]) {
    assert.equal(pad.content[0].connType, 'DIVERGENCE');
    same([pad.content[0].spoSpac], 0.2);
    same([pad.content[0].spoWidth], 0.3);
  }
});
test('solid connections stay solid', () => {
  const kinds = mode => { const { copper } = rules(zone(0.18, mode)); return [copper.sglPad, copper.mulPad].map(p => p.content[0].connType); };
  assert.deepEqual(kinds('yes'), ['DIRECT', 'DIRECT']);
  assert.deepEqual(kinds('thru_hole_only'), ['DIRECT', 'DIVERGENCE']);
  assert.deepEqual(kinds('no'), ['NON_CONNECT', 'NON_CONNECT']);
});
test('zones with different values give a warning', () => {
  const { table, output } = rules(zone(0.18) + zone(0.3));
  same(table[7], 0.18);
  assert.match(output, /zones with different clearance/);
});
