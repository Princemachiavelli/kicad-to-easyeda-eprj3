'use strict';
/**
 * epro2.js — pack a converted project into one .epro2 file, the project format
 * that EasyEDA Pro exports and imports ("File > Import > EasyEDA (Professional)").
 *
 * An .epro2 file is a ZIP with project2.json and <name>.epru. The .epru file has
 * all documents of the project, each one time. In the folder format, each file
 * has its own copies of the library documents, and the index has the boards.
 */
const fs = require('fs');
const path = require('path');
const { readRecords, formatRecord } = require('./eprj3');
const { docHead } = require('./convert-util');
const { createZip } = require('./zip');

const ORDER = ['CONFIG', 'FOOTPRINT', 'SYMBOL', 'DEVICE', 'BOARD', 'SCH', 'SCH_PAGE', 'PCB'];
const EDITOR_VERSION = '4.1.36';

const document = (type, uuid, meta) => [docHead(type, uuid), { head: { type: 'META', ticket: 1, id: 'META' }, body: meta }];

// dir: a project in the folder format; file: the .epro2 file
function packProject(dir, file) {
  const indexFile = fs.readdirSync(dir).find(f => f.endsWith('.eprj3'));
  const { name, profile } = JSON.parse(fs.readFileSync(path.join(dir, indexFile), 'utf8'));
  const docs = new Map();
  const addAll = source => {
    let doc = [];
    for (const r of readRecords(source)) {
      if (r.type === 'DOCHEAD') {
        const { docType, uuid } = r.body;
        if (!ORDER.includes(docType)) throw new Error(`A ${docType} document in an .epro2 file is not supported`);
        doc = [];
        if (!docs.has(uuid)) docs.set(uuid, doc);
      }
      doc.push(r);
    }
  };
  docs.set('CONFIG', document('CONFIG', 'CONFIG', { defaultSheet: '' }));
  for (const { uuid, title, zIndex } of Object.values(profile.boards)) docs.set(uuid, document('BOARD', uuid, { title, zIndex }));
  for (const schematic of Object.values(profile.schematics)) {
    const folder = path.join(dir, 'sch', schematic.name);
    for (const f of fs.readdirSync(folder).sort()) if (/\.(ecfg|esch2)$/.test(f)) addAll(path.join(folder, f));
    // The folder format keeps the configuration of a reuse block empty, see convert-project.js
    if (!docs.has(schematic.uuid)) throw new Error('Hierarchical sheets in an .epro2 file are not supported: use a directory as the output');
  }
  for (const f of fs.readdirSync(path.join(dir, 'pcb')).sort()) addAll(path.join(dir, 'pcb', f));

  const typeOf = doc => ORDER.indexOf(doc[0].body.docType);
  const sorted = [...docs.values()].sort((a, b) => typeOf(a) - typeOf(b));
  const project = {
    uuid: '', title: name, cbb_project: false, editorVersion: EDITOR_VERSION, introduction: '', description: '', custom_tags: ''
  };
  fs.writeFileSync(file, createZip([
    { name: 'project2.json', data: JSON.stringify(project, null, 2) },
    { name: `${name}.epru`, data: sorted.flat().map(r => formatRecord(r.head, r.body)).join('\n') + '\n' }
  ]));
  return sorted.length;
}

module.exports = { packProject };
