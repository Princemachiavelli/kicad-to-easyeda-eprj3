'use strict';
// A no-connect mark belongs to the pin that it is on.
const test = require('node:test');
const assert = require('node:assert/strict');
const { schematic, convert } = require('./helper');

const library = `(lib_symbols (symbol "L:DUAL" (property "Reference" "U")
  (symbol "DUAL_1_1" (pin input line (at -5.08 0 0) (length 2.54) (name "A") (number "1"))
                     (pin output line (at 5.08 0 180) (length 2.54) (name "B") (number "2")))
  (symbol "DUAL_2_1" (pin input line (at -5.08 0 0) (length 2.54) (name "C") (number "3"))
                     (pin output line (at 5.08 2.54 180) (length 2.54) (name "D") (number "4")))))`;
const part = (ref, x, y, { unit = 1, angle = 0 } = {}) => `(symbol (lib_id "L:DUAL") (at ${x} ${y} ${angle}) (unit ${unit})
  (property "Reference" "${ref}" (at 0 0 0)) (property "Value" "DUAL" (at 0 0 0)))`;
const mark = (x, y) => `(no_connect (at ${x} ${y}))`;
const openPins = items => {
  const { of, output } = convert({ 'demo.kicad_sch': schematic(library + items) });
  const page = of('SCH_PAGE')[0];
  const found = {};
  for (const { id } of page.of('COMPONENT')) {
    const { Designator, Symbol } = page.attrs(id);
    if (!/^U/.test(Designator)) continue;
    const symbol = of('SYMBOL').find(d => d.uuid === Symbol);
    found[Designator] = symbol.of('PIN').map(pin => symbol.attrs(pin.id))
      .filter(a => a.NO_CONNECT === 'yes').map(a => a['Pin Number']).sort();
  }
  return { found, page, output };
};

test('the pin under the mark is open, and there are no loose lines', () => {
  const { found, page, output } = openPins(part('U1', 50, 50) + mark(55.08, 50));
  assert.deepEqual(found, { U1: ['2'] });
  assert.equal(page.of('LINE').length, 0);
  assert.ok(!output.includes('warn:'), output);
});
test('a second part with the same symbol keeps its pins', () => {
  const { found } = openPins(part('U1', 50, 50) + part('U2', 50, 70) + mark(55.08, 50));
  assert.deepEqual(found, { U1: ['2'], U2: [] });
});
test('the mark finds the pin of a part that is turned', () => {
  const { found } = openPins(part('U1', 50, 50, { angle: 90 }) + mark(50, 44.92));
  assert.deepEqual(found, { U1: ['2'] });
});
test('the units of a part keep one symbol', () => {
  const { found } = openPins(part('U1', 50, 50) + part('U1', 50, 70, { unit: 2 }) + mark(55.08, 50) + mark(55.08, 67.46));
  assert.deepEqual(found, { U1: ['2', '4'] });
});
test('a mark without a pin gives a warning', () => {
  assert.match(openPins(part('U1', 50, 50) + mark(10, 10)).output, /no_connect at 10.000,10.000: no pin there/);
});
