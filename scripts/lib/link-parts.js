'use strict';
/**
 * link-parts.js — one device for the two sides of a part.
 *
 * The schematic and the board are converted one after the other, each with its
 * own DEVICE documents. EasyEDA then handles the symbol and the footprint of a
 * part as two parts: the DRC reports a netlist error for each, "Import changes"
 * replaces all parts, and the BOM has no footprints.
 *
 * As in a project that EasyEDA made: the two COMPONENTs refer to one DEVICE, have
 * the same attributes, and the board has the number of the schematic part as the
 * Channel ID. Each file has all documents that its parts use.
 */
const { uuid, randId, readRecords, writeRecords } = require('./eprj3');
const { docHead, metaRec } = require('./convert-util');

// File → its documents, with the COMPONENTs of the page or board (always last)
function readFile(file) {
  const docs = [];
  for (const r of readRecords(file)) {
    if (r.type === 'DOCHEAD') docs.push({ type: r.body.docType, uuid: r.body.uuid, records: [] });
    docs[docs.length - 1].records.push(r);
  }
  const main = docs.pop();
  const attrs = new Map();
  for (const r of main.records) {
    if (r.type !== 'ATTR') continue;
    if (!attrs.has(r.body.parentId)) attrs.set(r.body.parentId, {});
    attrs.get(r.body.parentId)[r.body.key] = r.body;
  }
  const components = main.records.filter(r => r.type === 'COMPONENT')
    .map((r, i) => ({ id: r.id, number: i + 1, body: r.body, attrs: attrs.get(r.id) || {} }));
  const ticket = main.records.reduce((max, r) => Math.max(max, r.head.ticket || 0), 0);
  return { file, docs, main, components, ticket };
}

const valueOf = (component, key) => (component && component.attrs[key] && component.attrs[key].value) || '';

// The attributes that the two sides have in common
function partData(onSheet, onBoard, footprint, hasCopies, bom) {
  const sides = [onSheet, onBoard];
  const footprintValue = footprint && footprint.records.find(r => r.type === 'ATTR' && r.body.key === 'Value');
  const value = valueOf(onSheet, 'Name') || (footprintValue && footprintValue.body.value) || '';
  const ref = valueOf(onBoard, 'Designator');
  const no = key => sides.some(c => valueOf(c, key) === 'no');
  return {
    Name: value, Value: value, Description: '',
    // A part without a symbol must stay when EasyEDA updates the board.
    'Convert to PCB': (!onSheet && !hasCopies) || no('Convert to PCB') ? 'no' : 'yes',
    'Add into BOM': (bom ? !bom.has(ref) : no('Add into BOM')) ? 'no' : 'yes',
    ...(bom && bom.get(ref))
  };
}

function setAttr(target, component, key, value) {
  if (component.attrs[key]) { component.attrs[key].value = value; return; }
  const body = { ...component.attrs.Device, key, value };
  component.attrs[key] = body;
  target.main.records.push({ type: 'ATTR', head: { type: 'ATTR', ticket: ++target.ticket, id: randId() }, body });
}

// pages: [{ file, isChild }], board: file name, bom: readBom() of part-tables.js.
// With a BOM, the parts that it does not have are not for the BOM of EasyEDA.
function linkParts(pages, boardFile, bom) {
  const board = readFile(boardFile);
  const refs = new Set(board.components.map(c => valueOf(c, 'Designator')));
  const absent = [...(bom || new Map()).keys()].filter(ref => !refs.has(ref));
  if (absent.length) throw new Error(`In the BOM, but not on the board: ${absent.join(', ')}`);
  const sheets = pages.map(p => ({ ...readFile(p.file), isChild: p.isChild }));
  const library = new Map([...sheets, board].flatMap(f => f.docs).map(d => [d.uuid, d]));
  const devices = new Map();
  const named = id => {
    const doc = library.get(id);
    return doc ? JSON.stringify({ name: doc.records.find(r => r.head.type === 'META').body.title, uuid: id, source: '' }) : '';
  };

  // The parts of a child sheet have other designators in each copy of the sheet,
  // so they are not linked: their device has only the footprint.
  const hasCopies = sheets.some(s => s.isChild);
  const symbols = new Map();
  for (const sheet of sheets) {
    for (const c of sheet.components) {
      const ref = valueOf(c, 'Designator');
      if (!ref || !c.attrs.Device || sheet.isChild) continue;
      if (!symbols.has(ref)) symbols.set(ref, []);
      symbols.get(ref).push({ sheet, c }); // more than one for a part with units
    }
  }

  for (const c of board.components) {
    const ref = valueOf(c, 'Designator');
    const units = symbols.get(ref) || [];
    if (!ref) continue;
    const footprint = valueOf(c, 'Footprint'), symbol = units.length ? valueOf(units[0].c, 'Symbol') : '';
    const data = partData(units[0] && units[0].c, c, library.get(footprint), hasCopies, bom);
    const title = data['Manufacturer Part'] || data.Name || ref;
    const key = JSON.stringify([symbol, footprint, data]);
    if (!devices.has(key)) {
      const id = uuid(16);
      devices.set(key, id);
      library.set(id, {
        type: 'DEVICE', uuid: id,
        records: [docHead('DEVICE', id), metaRec(title, {
          images: [],
          attributes: {
            Symbol: symbol, SymbolName: named(symbol), Footprint: footprint, FootprintName: named(footprint),
            Designator: ref.replace(/\d+$/, '') + '?', ...data
          }
        })]
      });
    }
    const device = devices.get(key);
    const name = JSON.stringify({ uuid: device, name: title, source: '' });
    // $<page>I<number>: each KiCad sheet is page 1 of its own schematic
    c.body.attrs['Channel ID'] = units.length ? '$1I' + units[0].c.number : '';
    for (const { sheet, c: side } of [...units, { sheet: board, c }]) {
      side.body.attrs.DeviceName = name;
      for (const [k, v] of Object.entries({ Device: device, Footprint: footprint, ...data })) setAttr(sheet, side, k, v);
    }
  }

  for (const f of [...sheets, board]) {
    const used = new Set();
    const use = id => {
      const doc = library.get(id);
      if (!doc || used.has(id)) return;
      used.add(id);
      if (doc.type === 'DEVICE') {
        const { attributes } = doc.records.find(r => r.head.type === 'META').body;
        use(attributes.Symbol); use(attributes.Footprint);
      }
    };
    for (const c of f.components) for (const key of ['Symbol', 'Footprint', 'Device']) use(valueOf(c, key));
    const docs = ['FOOTPRINT', 'SYMBOL', 'DEVICE'].flatMap(type =>
      [...library.values()].filter(d => d.type === type && used.has(d.uuid)));
    writeRecords(f.file, [...docs, f.main].flatMap(d => d.records));
  }
}

module.exports = { linkParts };
