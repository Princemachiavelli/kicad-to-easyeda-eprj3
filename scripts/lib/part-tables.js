'use strict';
/**
 * part-tables.js — the CSV files with the parts of a board that the JLCPCB
 * tools for KiCad write.
 */
const fs = require('fs');
const { toMil } = require('./convert-util');

// CSV text → rows of fields (RFC 4180: quotes, line breaks in quotes)
function parseCsv(text) {
  const rows = [[]];
  let field = '', quoted = false;
  const endField = () => { rows[rows.length - 1].push(field); field = ''; };
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (source[i + 1] === '"') { field += c; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') endField();
    else if (c === '\n') { endField(); rows.push([]); }
    else field += c;
  }
  endField();
  return rows.filter(row => row.some(f => f.trim()));
}

// columns: { name: [accepted titles], ... }; a column with a "?" at the end of
// its name can be absent. Returns one object for each row.
function readTable(file, columns) {
  const [titles = [], ...rows] = parseCsv(fs.readFileSync(file, 'utf8'));
  const known = titles.map(t => t.trim().toLowerCase());
  const at = Object.entries(columns).map(([name, accepted]) => {
    const index = known.findIndex(t => accepted.some(a => a.toLowerCase() === t));
    if (index < 0 && !name.endsWith('?')) throw new Error(`${file}: no column "${accepted[0]}"`);
    return [name.replace('?', ''), index];
  });
  return rows.map(row => Object.fromEntries(at.map(([name, index]) => [name, (row[index] || '').trim()])));
}

// Designator → the attributes that EasyEDA and JLCPCB use to order the part
function readBom(file) {
  const parts = new Map();
  const rows = readTable(file, {
    refs: ['Designator', 'Designators', 'Reference'],
    number: ['JLCPCB Part #', 'JLCPCB Part #(optional)', 'JLC Part #', 'LCSC Part #', 'LCSC', 'Supplier Part'],
    'maker?': ['Manufacturer Part', 'Manufacturer Part Number', 'MPN']
  });
  for (const { refs, number, maker } of rows) {
    const data = {};
    if (number) Object.assign(data, { Supplier: 'LCSC', 'Supplier Part': number });
    if (maker) data['Manufacturer Part'] = maker;
    for (const ref of refs.split(',').map(r => r.trim()).filter(Boolean)) {
      if (parts.has(ref)) throw new Error(`${file}: ${ref} is there two times`);
      parts.set(ref, data);
    }
  }
  return parts;
}

// Designator → { x, y, angle, bottom }: mil, degrees, Y up as in EasyEDA
function readPlacements(file) {
  const places = new Map();
  const rows = readTable(file, {
    ref: ['Designator', 'Ref'],
    x: ['Mid X', 'PosX'], y: ['Mid Y', 'PosY'],
    layer: ['Layer', 'Side'], angle: ['Rotation', 'Rot']
  });
  for (const row of rows) {
    const [x, y, angle] = ['x', 'y', 'angle'].map(key => {
      const value = Number(row[key].replace(/mm$/, ''));
      if (!row[key] || !Number.isFinite(value)) throw new Error(`${file}: ${row.ref} has "${row[key]}" as ${key}`);
      return value;
    });
    if (places.has(row.ref)) throw new Error(`${file}: ${row.ref} is there two times`);
    places.set(row.ref, { x: toMil(x), y: toMil(y), angle: ((angle % 360) + 360) % 360, bottom: /^b/i.test(row.layer) });
  }
  return places;
}

module.exports = { parseCsv, readTable, readBom, readPlacements };
