'use strict';
// KiCad schematic page → EasyEDA SCH_PAGE conversion: hierarchy blocks (CBB),
// symbols/power flags/net ports, wires/buses/labels, page graphics and the
// drawing-sheet frame. The CLI flow lives in scripts/convert-kicad.js.
const fs = require('fs');
const path = require('path');
const {
  parse: parseSex, nodeSymbol, extractArc,
  findSub, findSubNode, findChildValue, findFlags, collectProperties,
  findAtXY, findValue
} = require('./kicad');
const {
  buildSymbolRecords, buildBlockSymbolRecords, buildNetportSymbolRecords,
  NETPORT_LIBRARY, EPRJ_LIBRARY_ID, kicadToSchUnit, flipYSch, mapStroke, mapFill
} = require('./kicad-to-eprj3');
const { uuid, randId, writeRecords, sheetDocRecords } = require('./eprj3');
const {
  toSch, PAGE_HEIGHT_UNITS, PAPER_SIZE_MM, MAGIC_PART_ID,
  docHead, metaRec, nextGge, warn
} = require('./convert-util');
const { instantiateFrameTemplate } = require('./frame-template');

function convertSchematic(srcFile, dst, sch, sheet, opts = {}) {
  const root = parseSex(fs.readFileSync(srcFile, 'utf8'));

  // (paper "A4" [portrait]) or (paper "User" WIDTH HEIGHT)
  const [paper = 'A4', ...paperArgs] = findSub(root, 'paper') || [];
  const portrait = paperArgs.includes('portrait');
  let sheetSize = PAPER_SIZE_MM[paper];
  let pageH = PAGE_HEIGHT_UNITS[paper];
  if (paper === 'User' && parseFloat(paperArgs[0]) > 0 && parseFloat(paperArgs[1]) > 0) {
    sheetSize = paperArgs.slice(0, 2).map(parseFloat);
  } else if (!sheetSize) {
    warn(`unknown paper "${paper}", using A4`);
    sheetSize = PAPER_SIZE_MM.A4;
    pageH = PAGE_HEIGHT_UNITS.A4;
  }
  if (portrait) sheetSize = [sheetSize[1], sheetSize[0]];
  // A multiple of 5 units (50 mil) keeps the pins on the grid of EasyEDA.
  if (portrait || !pageH) pageH = Math.round(toSch(sheetSize[1]) / 5) * 5;
  const pageCount = opts.pageCount || 1;

  // KiCad title_block → the frame's title-block attrs (Company/Drawed/Version).
  const titleBlock = root.slice(1).find(n => Array.isArray(n) && n[0].v === 'title_block');
  const tb = {};
  if (titleBlock) {
    const company = findChildValue(titleBlock, 'company');
    const date = findChildValue(titleBlock, 'date');
    const rev = findChildValue(titleBlock, 'rev');
    if (company) tb.Company = company;
    if (date) tb.Drawed = date;
    if (rev) tb.Version = rev;
  }
  // Values for the KiCad default title-block texts (%x format substitutions).
  const kicadFrameFields = {
    date: (titleBlock && findChildValue(titleBlock, 'date')) || '',
    rev: (titleBlock && findChildValue(titleBlock, 'rev')) || '',
    title: (titleBlock && findChildValue(titleBlock, 'title')) || '',
    company: (titleBlock && findChildValue(titleBlock, 'company')) || '',
    version: findChildValue(root, 'generator_version') || '',
    file: srcFile.split(/[\\/]/).pop() || '',
    comments: (() => {
      const out = {};
      if (titleBlock) for (const it of titleBlock.slice(1)) {
        if (Array.isArray(it) && it[0].v === 'comment') out[it[1]?.v] = it[2]?.v || '';
      }
      return out;
    })()
  };
  // KiCad sheet (Y-down, origin top-left) → eprj3 page (Y-down, origin at the
  // frame's bottom-left corner): only a constant downward shift, no flip.
  const pageY = v => flipYSch(v, pageH);

  // lib_symbols: top-level entries are keyed by full lib_id (e.g. "Device:R")
  const libNodes = {};
  for (const node of root.slice(1)) {
    if (Array.isArray(node) && node[0].v === 'lib_symbols') {
      for (const symNode of node.slice(1)) {
        if (Array.isArray(symNode) && symNode[0].v === 'symbol') {
          const key = symNode[1]?.v || '';
          if (key) libNodes[key] = symNode;
        }
      }
    }
  }

  // KiCad 10 disambiguates multiple embedded symbols with the same base name by
  // appending _<n> (e.g. DIODE_1) while instances still reference the base
  // lib_id (Simulation_SPICE:DIODE). Fall back to that base-name match.
  function findLibNode(libId) {
    const short = libId.split(':').pop();
    if (libNodes[libId]) return libNodes[libId];
    if (libNodes[short]) return libNodes[short];
    for (const key of Object.keys(libNodes)) {
      if (key.split(':').pop().replace(/_\d+$/, '') === short) return libNodes[key];
    }
    return null;
  }

  const libDocs = [];
  const symbolDocs = new Map(); // libId -> one SYMBOL doc holding every used PART/unit
  const usedDevices = {};
  function ensureSymbolDoc(libId, footprintName, unit = 1, forcedPower = false, openPins = []) {
    const shortName = libId.split(':').pop();
    const libNode = findLibNode(libId);
    const libSym = libNode ? nodeSymbol(libNode, unit) : null;
    const name = (libSym && libSym.name) || shortName;
    // Power/net-identifier symbols live in project libraries too; the
    // (power) marker in the lib_symbols entry is authoritative, not the
    // "power:" lib_id prefix.
    const isPower = forcedPower || /^power:/i.test(libId) || !!(libSym && libSym.isPower);
    const netName = isPower
      // KiCad names a power net after the power pin, not after the library
      // symbol's Value (project libs often carry a stale/translated Value:
      // lib "+3,3V" whose pin is "+3.3V").
      ? ((libSym && (libSym.pins || []).find(p => p.electric === 'power_in' && p.name) || {}).name
        || (libSym && libSym.properties && libSym.properties.Value) || shortName)
      : null;

    // Multi-unit symbols must live in ONE SYMBOL document with one PART per
    // unit (EDA multi-part). Separate docs with the same partId made the
    // netlist drop the device entirely.
    // A no-connect mark is an attribute of the pin in this document, so parts
    // with different open pins cannot share it.
    const docKey = [libId, forcedPower ? 'P' : '', ...openPins].join('\u0000');
    let doc = symbolDocs.get(docKey);
    if (!doc) {
      doc = {
        uuid: uuid(16),
        name, isPower, netName, nameOff: null,
        records: [
          docHead('SYMBOL', uuid(16)),
          isPower
            ? { head: { type: 'META', ticket: 1, id: 'META' }, body: { title: name, description: '', tags: ['特殊器件', '网络标识'], docType: 18, source: '' } }
            : metaRec(name, { docType: 2 })
        ],
        parts: new Map(),
        unitPins: new Map()
      };
      // keep DOCHEAD uuid in sync with the doc uuid
      doc.records[0].body.uuid = doc.uuid;
      symbolDocs.set(docKey, doc);
      libDocs.push({ __symbolDoc: doc });
    }
    let partId = doc.parts.get(unit);
    if (!partId) {
      partId = isPower ? MAGIC_PART_ID : name + '.' + unit;
      const { records, nameOff } = buildSymbolRecords(libSym || { name, pins: [], shapes: [] }, {
        partId,
        partTitle: isPower ? '' : partId,
        isPower,
        netName,
        openPins
      });
      // Extra units contribute only their PART block; CANVAS and the doc-level
      // Device/Symbol attrs are written once.
      const recs = doc.parts.size
        ? records.filter(r => r.head.type !== 'CANVAS'
            && !(r.head.type === 'ATTR' && r.body && r.body.parentId === ''))
        : records;
      doc.records.push(...recs);
      doc.parts.set(unit, partId);
      doc.unitPins.set(unit, (libSym && libSym.pins) || []);
      if (nameOff) doc.nameOff = nameOff;
    }
    const sym = { symDocUuid: doc.uuid, partId, name, isPower, netName, nameOff: doc.nameOff, pins: doc.unitPins.get(unit) || [] };

    // One DEVICE per (symbol, footprint): the same KiCad symbol can be placed
    // with different Footprint properties (R1/R2), and each component must bind
    // to a device whose FootprintName matches. All units share the device.
    const fp = footprintName || '';
    const devKey = docKey + '\u0000' + fp;
    let dev = usedDevices[devKey];
    if (!dev) {
      const devUuid = uuid(16);
      const fpJson = fp ? JSON.stringify({ name: fp, uuid: '', source: '' }) : null;
      libDocs.push(
        docHead('DEVICE', devUuid),
        metaRec(sym.name, {
          images: [],
          attributes: sym.isPower
            ? { Symbol: sym.symDocUuid, 'Global Net Name': sym.netName, Description: '', Name: sym.netName, SymbolName: JSON.stringify({ name: sym.name, uuid: sym.symDocUuid, source: '' }) }
            : {
                Symbol: sym.symDocUuid,
                SymbolName: JSON.stringify({ name: sym.name, uuid: sym.symDocUuid, source: '' }),
                FootprintName: fpJson,
                Footprints: '[]'
              }
        })
      );
      dev = { devUuid };
      usedDevices[devKey] = dev;
    }
    return { ...sym, devUuid: dev.devUuid };
  }

  const pageRecords = sheetDocRecords(sch, sheet); // DOCHEAD SCH_PAGE + META + CANVAS
  let ticket = 2;
  let busEntryOrder = 0;
  let componentZ = 0; // placed components need a real zIndex (official exports use 1,2,3…)
  const rec = (type, body, id) => {
    ticket++;
    pageRecords.push({ head: { type, ticket, id: id || randId() }, body: { ...body, zIndex: body.zIndex != null ? body.zIndex : ticket } });
  };

  // KiCad sheet rectangle → EasyEDA block symbol (SYMBOL docType 17) linked by
  // name to the child schematic. The block symbol is appended to the page's
  // embedded docs; the rectangle is placed as a COMPONENT on this page.
  const embeddedBlocks = new Map();
  const embeddedPartIds = new Map();
  const emitSheetBlock = entry => {
    const info = entry && entry.node;
    if (!info || !info.target) {
      warn(`schematic: sheet "${info && info.sheetName || '?'}" target file not found, skipped`);
      return;
    }
    const childName = entry.schName;
    if (!childName) { warn(`schematic: no schematic for sheet file ${info.sheetFile}`); return; }
    const W = toSch(info.w), H = toSch(info.h);
    // One block symbol per child schematic per page (same schematic placed
    // twice on one page shares it). Each page embeds its own copy with a fresh
    // document uuid so the project scanner sees no duplicate documents.
    const project = opts.project;
    let blockUuid = embeddedBlocks.get(childName);
    if (!blockUuid) {
      blockUuid = uuid(16);
      embeddedBlocks.set(childName, blockUuid);
      // Full 16-hex PART id: the client only instantiates the CBB (netlist
      // expansion as REF$CBBn) when the block symbol's PART id has this form.
      embeddedPartIds.set(childName, uuid(16));
      project.profile.profile.blockSymbols = project.profile.profile.blockSymbols || {};
      project.profile.profile.blockSymbols[blockUuid] = {
        uuid: blockUuid, title: childName, docType: 17, source: '',
        version: String(Date.now()), updateTime: Date.now()
      };
      const EPS = 0.01;
      const pins = (info.pins || []).map((p, i) => {
        let lx, ly, rot;
        if (Math.abs(p.x - info.x) < EPS) { lx = -W / 2; ly = H / 2 - toSch(p.y - info.y); rot = 0; }
        else if (Math.abs(p.x - (info.x + info.w)) < EPS) { lx = W / 2; ly = H / 2 - toSch(p.y - info.y); rot = 180; }
        else if (Math.abs(p.y - info.y) < EPS) { lx = toSch(p.x - info.x) - W / 2; ly = H / 2; rot = 90; }
        else if (Math.abs(p.y - (info.y + info.h)) < EPS) { lx = toSch(p.x - info.x) - W / 2; ly = -H / 2; rot = 270; }
        else {
          // Fall back to the pin angle (outward normal, KiCad Y-down).
          const edge = ((p.angle % 360) + 360) % 360;
          if (edge === 0) { lx = W / 2; ly = H / 2 - toSch(p.y - info.y); rot = 180; }
          else if (edge === 90) { lx = toSch(p.x - info.x) - W / 2; ly = H / 2; rot = 90; }
          else if (edge === 270) { lx = toSch(p.x - info.x) - W / 2; ly = -H / 2; rot = 270; }
          else { lx = -W / 2; ly = H / 2 - toSch(p.y - info.y); rot = 0; }
        }
        return { name: p.name, number: i + 1, type: p.type, x: lx, y: ly, rotation: rot, length: 10 };
      });
      // The placed block component references an embedded copy in the parent
      // page; the child schematic's .ecfg stores the schematic's own block
      // symbol (the CBB interface). The two copies must use different document
      // uuids or the CLI rejects the project as a duplicate document.
      const blockDocRecords = [
        docHead('SYMBOL', blockUuid),
        metaRec(childName, { docType: 17 }),
        ...buildBlockSymbolRecords({
          title: childName, width: W, height: H, pins,
          partId: embeddedPartIds.get(childName), symbolUuid: blockUuid
        })
      ];
      libDocs.push(...blockDocRecords);
    }
    const compId = randId();
    const cx = toSch(info.x) + W / 2;
    const cy = pageY(info.y) + H / 2;
    opts.project.__cbbCounter = (opts.project.__cbbCounter || 0) + 1;
    ticket++;
    pageRecords.push({
      head: { type: 'COMPONENT', ticket, id: compId },
      body: {
        partId: embeddedPartIds.get(childName) || '1', x: cx, y: cy, rotation: 0, isMirror: false,
        attrs: {}, zIndex: ++componentZ
      }
    });
    const topY = pageY(info.y);
    const bottomY = pageY(info.y + info.h);
    const leftX = toSch(info.x);
    const pos = (key, value, x, y, align, visible) => {
      pageRecords.push(pageAttr(compId, ++ticket, key, value, x, y, align, { valueVisible: visible }));
    };
    pos('Symbol', blockUuid, cx, cy, 'LEFT_BOTTOM', false);
    pos('Name', childName, cx, cy, 'LEFT_BOTTOM', false);
    pos('Designator', 'CBB' + opts.project.__cbbCounter, cx, cy, 'LEFT_BOTTOM', false);
    if (info.sheetName) pos('Sheetname', info.sheetName, leftX, topY - 2.8, 'LEFT_BOTTOM', true);
    if (info.sheetFile) pos('Sheetfile', info.sheetFile, leftX, bottomY + 2.3, 'LEFT_TOP', true);
  };
  // PWR_FLAG is KiCad's ERC-only marker: it sits on an existing net but does
  // not name it. EasyEDA's non-electrical symbol (SYMBOL docType 21, no PIN)
  // keeps the KiCad glyph on the sheet without joining every flagged net.
  const nonelecDocs = new Map();
  function ensureNonelecDoc(kicadSym, displayName) {
    let d = nonelecDocs.get(displayName);
    if (d) return d;
    const symUuid = uuid(16);
    const devUuid = uuid(16);
    const { records } = buildSymbolRecords(
      { ...(kicadSym || {}), name: displayName, pins: [], shapes: (kicadSym && kicadSym.shapes) || [] },
      { partId: MAGIC_PART_ID, partTitle: '', isPower: false }
    );
    libDocs.push(
      docHead('SYMBOL', symUuid),
      { head: { type: 'META', ticket: 1, id: 'META' }, body: {
        title: displayName, description: '', tags: ['特殊器件', '无电气'], docType: 21, source: ''
      } },
      ...records,
      docHead('DEVICE', devUuid),
      metaRec(displayName, {
        images: [],
        attributes: {
          Symbol: symUuid, Description: '', Name: displayName,
          SymbolName: JSON.stringify({ name: displayName, uuid: symUuid, source: '' }),
          'Add into BOM': 'no'
        }
      })
    );
    d = { symUuid, devUuid, displayName };
    nonelecDocs.set(displayName, d);
    return d;
  }
  // KiCad instance property (field) metadata. EDA ATTRs need the absolute
  // anchor position plus text angle and effects (size/justify/hide/bold/
  // italic); ignoring justify/hide/rotation/size put converted designators and
  // values at the wrong anchor, in the wrong orientation, or visible when the
  // original hid them.
  const readPropMeta = node => {
    const out = {};
    for (const it of node.slice(1)) {
      if (!(Array.isArray(it) && it[0].v === 'property')) continue;
      const name = it[1] && it[1].v;
      if (!name) continue;
      const meta = {
        value: it[2] ? it[2].v : '', x: null, y: null, rot: 0, size: null,
        align: null, bold: null, italic: null, hide: false
      };
      const at = findSub(it, 'at');
      if (at && at.length >= 2 && /^[\d.-]+$/.test(String(at[0])) && /^[\d.-]+$/.test(String(at[1]))) {
        meta.x = toSch(at[0]);
        meta.y = pageY(at[1]);
        const a = at[2] != null ? parseFloat(at[2]) : 0;
        if (isFinite(a)) meta.rot = ((a % 360) + 360) % 360;
      }
      const eff = findSubNode(it, 'effects');
      if (eff) {
        const font = findSubNode(eff, 'font');
        if (font) {
          const sz = findSub(font, 'size');
          if (sz) meta.size = Math.max(1, Math.round(toSch(sz[0]) * 100) / 100);
          const flag = key => findFlags(font, key).includes('yes')
            || font.slice(1).some(x => x && !Array.isArray(x) && x.v === key);
          if (flag('bold')) meta.bold = true;
          if (flag('italic')) meta.italic = true;
        }
        const justify = findSub(eff, 'justify');
        if (justify) {
          const h = justify.includes('left') ? 'LEFT' : justify.includes('right') ? 'RIGHT' : 'CENTER';
          const v = justify.includes('top') ? 'TOP' : justify.includes('bottom') ? 'BOTTOM' : 'MIDDLE';
          meta.align = `${h}_${v}`;
        }
        if (findFlags(eff, 'hide').includes('yes')
          || eff.slice(1).some(x => x && !Array.isArray(x) && x.v === 'hide')) meta.hide = true;
      }
      out[name] = meta;
    }
    return out;
  };

  // EDA's default schematic field text is 80 mil while KiCad's is 50 mil
  // (1.27 mm). Keep the client default for KiCad's default size and scale any
  // custom size by the same ratio — copying KiCad's 50 mil verbatim makes
  // designators/values look smaller than a normal EDA schematic (user report).
  const EDA_FIELD_FONT = 8;   // 0.08 inch = 80 mil
  const KICAD_FIELD_FONT = 5; // 1.27 mm = 50 mil, in 0.01-inch units
  const fieldFontSize = size => {
    if (size == null) return null; // let the client use its default
    if (Math.abs(size - KICAD_FIELD_FONT) < 0.01) return null;
    return Math.round(size * (EDA_FIELD_FONT / KICAD_FIELD_FONT) * 100) / 100;
  };

  // EasyEDA does not join two pins that merely sit on the same point (KiCad
  // does); a wire touching that point connects them. KiCad power symbols are
  // placed directly on pins, so give every power flag / net port a stub when
  // no wire already reaches the point. The stub spans one 50-mil grid step so
  // its free end stays on the grid the rest of the drawing uses (a 10-mil tail
  // looked like an off-grid pin end and made users re-route by hand).
  const stubGroups = new Map();
  const stubStarts = new Set();
  const emitPinStub = (cx, cy, endX, endY) => {
    const ex = endX == null ? cx : endX;
    const ey = endY == null ? cy + 5 : endY;
    const key = cx.toFixed(4) + ',' + cy.toFixed(4) + '->' + ex.toFixed(4) + ',' + ey.toFixed(4);
    stubStarts.add(cx.toFixed(4) + ',' + cy.toFixed(4));
    if (stubGroups.has(key)) return stubGroups.get(key);
    const groupId = randId();
    ticket++;
    pageRecords.push({ head: { type: 'WIRE', ticket, id: groupId }, body: { zIndex: ticket } });
    ticket++;
    pageRecords.push({
      head: { type: 'LINE', ticket, id: randId() },
      body: {
        fillColor: null, fillStyle: 'NONE', strokeColor: null, strokeStyle: 'SOLID', strokeWidth: null,
        startX: cx, startY: cy, endX: ex, endY: ey, lineGroup: groupId
      }
    });
    stubGroups.set(key, groupId);
    return groupId;
  };

  // World position of a symbol pin. KiCad rotates symbol-local points CCW on
  // screen (Y-down): x' = px*cos + py*sin, y' = -px*sin + py*cos. Symbol lib
  // coordinates are Y-up, so the local point is converted first; (mirror y)
  // flips left-right, (mirror x) flips top-bottom.
  const pinWorldAt = (node, pin, mirrors, rot) => {
    const [sx, sy] = findAtXY(node);
    const a = ((rot || 0) % 360) * Math.PI / 180;
    const c = Math.cos(a), sn = Math.sin(a);
    let px = pin.x, py = pin.y;
    if (mirrors.includes('y')) px = -px;
    if (mirrors.includes('x')) py = -py;
    const pdy = -py;
    return [sx + px * c + pdy * sn, sy - px * sn + pdy * c];
  };
  const pinPoints = [];
  const collectPinPoints = (pins, node, mirrors, rot) => {
    for (const pin of pins || []) {
      if (!pin) continue;
      pinPoints.push(pinWorldAt(node, pin, mirrors, rot));
    }
  };

  // Hidden power_in pins (e.g. 74HC04 pins 7/14) are invisible global net
  // connections in KiCad. EasyEDA has no implicit power-pin nets, so place a
  // netflag component bound to the pin name at each such pin.
  const netflagDocs = new Map();
  function ensureNetflagDoc(netName) {
    let d = netflagDocs.get(netName);
    if (d) return d;
    const symUuid = uuid(16);
    const devUuid = uuid(16);
    const synthetic = {
      name: netName, isPower: true, properties: { Value: netName },
      pins: [{ name: netName, number: '1', x: 0, y: 0, rotation: 90, length: 0, electric: 'power_in', style: 'line' }],
      shapes: []
    };
    const { records } = buildSymbolRecords(synthetic, {
      partId: MAGIC_PART_ID, partTitle: '', isPower: true, netName
    });
    libDocs.push(
      docHead('SYMBOL', symUuid),
      { head: { type: 'META', ticket: 1, id: 'META' }, body: { title: netName, description: '', tags: ['特殊器件', '网络标识'], docType: 18, source: '' } },
      ...records,
      docHead('DEVICE', devUuid),
      metaRec(netName, { images: [], attributes: { Symbol: symUuid, 'Global Net Name': netName, Description: '', Name: netName, SymbolName: JSON.stringify({ name: netName, uuid: symUuid, source: '' }) } })
    );
    d = { symUuid, devUuid, netName };
    netflagDocs.set(netName, d);
    return d;
  }
  const placeHiddenPowerPins = (pins, node, mirrors, rot) => {
    for (const pin of pins || []) {
      if (pin.electric !== 'power_in' || !pin.hide || !pin.name) continue;
      const [kx, ky] = pinWorldAt(node, pin, mirrors, rot);
      // KiCad only creates the implicit global net for a hidden power pin when
      // it is not wired. An attached wire (with its own label) wins; placing a
      // net flag named after the pin there split the wire net in two
      // (VCCA/VRH, +3.3V/VCC, +3V3/IOVDD in the demos).
      if (wireGroupAt(kx, ky)) continue;
      const X = toSch(kx);
      const Y = pageY(ky);
      const d = ensureNetflagDoc(pin.name);
      const compId = randId();
      ticket++;
      pageRecords.push({
        head: { type: 'COMPONENT', ticket, id: compId },
        body: { partId: MAGIC_PART_ID, x: X, y: Y, rotation: 0, isMirror: false,
          attrs: { Footprints: '[]', Devices: '[]', DeviceName: null, FootprintName: null }, zIndex: ++componentZ }
      });
      const vis = { fontSize: null, keyVisible: null, valueVisible: null };
      pageRecords.push(pageAttr(compId, ++ticket, 'Symbol', d.symUuid, X, Y + 10, null, vis));
      pageRecords.push(pageLinkAttr(compId, ++ticket, 'Device', d.devUuid));
      pageRecords.push(pageLinkAttr(compId, ++ticket, 'Relevance', '[]'));
      pageRecords.push(pageAttr(compId, ++ticket, 'Name', pin.name, X, Y + 10, 'CENTER_TOP', vis));
      pageRecords.push(pageAttr(compId, ++ticket, 'Global Net Name', pin.name, X, Y + 10, 'CENTER_TOP', vis));
      emitPinStub(X, Y);
    }
  };

  // Wires: KiCad connectivity is geometric across *all* wire segments, while
  // EasyEDA only joins LINEs that belong to the same WIRE group. Emit one
  // WIRE/BUS group per connected wire network (splitting segments at KiCad
  // junctions), otherwise every KiCad wire becomes an isolated net.
  const emittedWireGroups = [];
  const emitAllWires = () => {    const raw = [];
    for (const node of root.slice(1)) {
      if (!Array.isArray(node) || (node[0].v !== 'wire' && node[0].v !== 'bus')) continue;
      const kind = node[0].v;
      const pts = extractWirePoints(node);
      for (let i = 0; i + 1 < pts.length; i++) raw.push({ kind, a: pts[i], b: pts[i + 1] });
    }
    if (!raw.length) return emittedWireGroups;
    const junctions = [];
    for (const node of root.slice(1)) {
      if (!Array.isArray(node)) continue;
      const h = node[0] && node[0].v;
      // Labels often sit mid-wire; the wire is split there so the label/net
      // port pin lands on a wire endpoint (EasyEDA only joins at endpoints).
      if (['junction', 'label', 'global_label', 'hierarchical_label'].includes(h)) {
        const at = findSub(node, 'at');
        if (at) junctions.push([parseFloat(at[0]), parseFloat(at[1])]);
        continue;
      }
      // Power symbols attach anywhere on a wire in KiCad; split there as well
      // so the net-flag pin and the wire share an endpoint (no extra stub).
      if (h !== 'symbol') continue;
      const libId = findChildValue(node, 'lib_id');
      if (!libId) continue;
      const libNode = findLibNode(libId);
      const unitArr = findSub(node, 'unit');
      const unit = unitArr ? (parseInt(unitArr[0], 10) || 1) : 1;
      const libSym = libNode ? nodeSymbol(libNode, unit) : null;
      const ref = collectProperties(node).Reference || '';
      const isPowerSym = /^power:/i.test(libId) || !!(libSym && libSym.isPower) || /^#/.test(ref);
      if (!isPowerSym) continue;
      const pin = (libSym && libSym.pins || [])[0];
      if (pin) junctions.push(pinWorldAt(node, pin, findFlags(node, 'mirror'), findAtXY(node)[2]));
    }
    const segs = [];
    for (const s of raw) {
      const [ax, ay] = s.a, [bx, by] = s.b;
      const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
      if (!len2) continue;
      const ts = [];
      for (const [jx, jy] of junctions) {
        const t = ((jx - ax) * (bx - ax) + (jy - ay) * (by - ay)) / len2;
        if (t <= 1e-9 || t >= 1 - 1e-9) continue;
        if (Math.hypot(ax + (bx - ax) * t - jx, ay + (by - ay) * t - jy) > 1e-6) continue;
        ts.push(t);
      }
      ts.sort((p, q) => p - q);
      let prev = s.a;
      for (const t of ts) {
        const p = [ax + (bx - ax) * t, ay + (by - ay) * t];
        segs.push({ kind: s.kind, a: prev, b: p });
        prev = p;
      }
      segs.push({ kind: s.kind, a: prev, b: s.b });
    }
    const pkey = (kind, p) => kind + ':' + p[0].toFixed(6) + ',' + p[1].toFixed(6);
    const parent = new Map();
    const find = k => {
      if (!parent.has(k)) parent.set(k, k);
      let r = k;
      while (parent.get(r) !== r) r = parent.get(r);
      while (parent.get(k) !== r) { const n = parent.get(k); parent.set(k, r); k = n; }
      return r;
    };
    const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
    for (const s of segs) union(pkey(s.kind, s.a), pkey(s.kind, s.b));
    const groups = new Map();
    for (const s of segs) {
      const r = find(pkey(s.kind, s.a));
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(s);
    }
    for (const list of groups.values()) {
      const kind = list[0].kind;
      const groupId = randId();
      ticket++;
      pageRecords.push({ head: { type: kind === 'wire' ? 'WIRE' : 'BUS', ticket, id: groupId }, body: { zIndex: ticket } });
      for (const s of list) {
        ticket++;
        pageRecords.push({
          head: { type: 'LINE', ticket, id: randId() },
          body: {
            fillColor: null, fillStyle: 'NONE', strokeColor: null, strokeStyle: 'SOLID', strokeWidth: null,
            startX: toSch(s.a[0]), startY: pageY(s.a[1]),
            endX: toSch(s.b[0]), endY: pageY(s.b[1]),
            lineGroup: groupId
          }
        });
      }
      emittedWireGroups.push({ groupId, kind, segs: list });
    }
    return emittedWireGroups;
  };
  const wireGroups = emitAllWires();
  // Which WIRE/BUS group owns a point (KiCad labels attach anywhere on a wire)?
  const wireGroupAt = (x, y) => {
    for (const g of wireGroups) {
      for (const s of g.segs) {
        const [ax, ay] = s.a, [bx, by] = s.b;
        const len = Math.hypot(bx - ax, by - ay);
        if (!len) continue;
        const cross = (x - ax) * (by - ay) - (y - ay) * (bx - ax);
        if (Math.abs(cross) / len > 1e-6) continue;
        const dot = (x - ax) * (bx - ax) + (y - ay) * (by - ay);
        if (dot >= -1e-6 && dot <= len * len + 1e-6) return g.groupId;
      }
    }
    return null;
  };

  let sheetNodeIdx = 0;

  // KiCad hierarchical_label → EasyEDA net port (SYMBOL docType 19). Net ports
  // are the child page side of the parent's block-symbol pins; without them the
  // hierarchy is not electrically connected.
  const NETPORT_TYPE = {
    input: 'IN', output: 'OUT', bidirectional: 'BI', tri_state: 'Undefined',
    passive: 'Undefined', unspecified: 'Undefined'
  };
  const netportDocs = new Map();
  const emitNetport = node => {
    const name = findValue(node);
    if (!name) return;
    const [x, y, rot] = findAtXY(node);
    const shapeArr = findSub(node, 'shape');
    const type = NETPORT_TYPE[shapeArr ? shapeArr[0] : 'input'] || 'Undefined';
    let docs = netportDocs.get(name);
    if (!docs) {
      const symUuid = uuid(16);
      const devUuid = uuid(16);
      const lib = NETPORT_LIBRARY[type === 'OUT' ? 'OUT' : 'IN'];
      libDocs.push(
        docHead('SYMBOL', symUuid),
        metaRec(lib.title, {
          docType: 19, description: lib.title,
          source: lib.symbol + '|' + EPRJ_LIBRARY_ID
        }),
        ...buildNetportSymbolRecords({ name, type, partId: MAGIC_PART_ID, symbolUuid: symUuid }),
        docHead('DEVICE', devUuid),
        metaRec(lib.title, {
          tags: ['特殊器件', '网络端口'],
          source: lib.device + '|' + EPRJ_LIBRARY_ID,
          images: [''],
          attributes: {
            Symbol: symUuid, Description: lib.title, Name: '', Relevance: '',
            SymbolName: JSON.stringify({ name: lib.title, uuid: symUuid, source: '' }),
            'Add into BOM': 'no'
          }
        })
      );
      docs = { symUuid, devUuid, type };
      netportDocs.set(name, docs);
    }
    const compId = randId();
    const cx = toSch(x), cy = pageY(y);
    const rotation = ((((rot || 0) % 360) + 360) % 360);
    ticket++;
    pageRecords.push({
      head: { type: 'COMPONENT', ticket, id: compId },
      body: { partId: MAGIC_PART_ID, x: cx, y: cy, rotation, isMirror: false, attrs: {}, zIndex: ++componentZ }
    });
    const ax = cx - 7.5;
    pageRecords.push(pageAttr(compId, ++ticket, 'Device', docs.devUuid, ax, cy, 'RIGHT_MIDDLE', { valueVisible: false }));
    pageRecords.push(pageAttr(compId, ++ticket, 'Symbol', docs.symUuid, ax, cy, 'RIGHT_MIDDLE', { valueVisible: false }));
    pageRecords.push(pageAttr(compId, ++ticket, 'Name', name, ax, cy, 'RIGHT_MIDDLE'));
    // A net port names the wire it sits on (mid-wire labels are split before
    // grouping), which is also how a CBB instance resolves this net.
    const portGroup = wireGroupAt(x, y);
    if (portGroup) {
      pageRecords.push(pageAttr(portGroup, ++ticket, 'NET', name, cx, cy, 'CENTER_TOP', { valueVisible: false }));
    }
    // A hier label may attach directly to a pin in KiCad; EasyEDA needs a wire.
    // When it already sits on a wire, the wire is the connection — a second
    // stub at that point would add a junction.
    if (!portGroup) emitPinStub(cx, cy);
  };

  const readInstance = node => {
    const libId = findChildValue(node, 'lib_id');
    const props = collectProperties(node);
    // Reused sheets: the designator/unit live in the instance matching this
    // page's path, not in the shared symbol properties.
    const inst = readSymbolInstance(node, opts.instancePath);
    // KiCad <=6: reference lives in the root file's symbol_instances table,
    // keyed by the symbol uuid under this page's legacy path.
    const legacy = opts.legacyRefs && opts.legacyRefs.get(
      (opts.legacyPath || '/') + (findChildValue(node, 'uuid') || ''));
    const unitArr = findSub(node, 'unit');
    const unit = (inst && inst.unit) || (legacy && legacy.unit) || (unitArr ? parseInt(unitArr[0], 10) || 1 : 1);
    const ref = (inst && inst.reference) || (legacy && legacy.reference) || props.Reference || '';
    return { libId, props, unit, ref };
  };

  // no_connect → the pins under the marks: designator → pin numbers of all units
  const openPins = new Map();
  const pointKey = ([x, y]) => x.toFixed(3) + ',' + y.toFixed(3);
  const marks = new Map(root.slice(1)
    .filter(n => Array.isArray(n) && n[0].v === 'no_connect')
    .map(n => [pointKey(findAtXY(n)), false]));
  for (const node of marks.size ? root.slice(1) : []) {
    if (!Array.isArray(node) || node[0].v !== 'symbol') continue;
    const { libId, unit, ref } = readInstance(node);
    const libNode = libId && findLibNode(libId);
    if (!libNode) continue;
    for (const pin of nodeSymbol(libNode, unit).pins) {
      const key = pointKey(pinWorldAt(node, pin, findFlags(node, 'mirror'), findAtXY(node)[2]));
      if (!marks.has(key)) continue;
      marks.set(key, true);
      if (!openPins.has(ref)) openPins.set(ref, new Set());
      openPins.get(ref).add(pin.number);
    }
  }
  for (const [point, used] of marks) if (!used) warn(`no_connect at ${point}: no pin there, skipped`);

  for (const node of root.slice(1)) {
    if (!Array.isArray(node)) continue;
    const head = node[0].v;

    if (head === 'wire' || head === 'bus') {
      // Emitted up-front as one group per connected wire network (emitAllWires).
      continue;
    } else if (head === 'bus_entry') {
      const at = findSub(node, 'at');
      const size = findSub(node, 'size');
      if (!at || !size) { warn('bus_entry without at/size'); continue; }
      const x1 = toSch(at[0]), y1 = pageY(at[1]);
      const x2 = toSch(parseFloat(at[0]) + parseFloat(size[0])), y2 = pageY(parseFloat(at[1]) + parseFloat(size[1]));
      const rot = Math.round((((Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI) % 360) + 360) % 360 / 90) * 90 % 360;
      ticket++;
      pageRecords.push({
        head: { type: 'BUSENTRY', ticket, id: randId() },
        body: { order: ++busEntryOrder, pointX: x2, pointY: y2, rotation: rot, groupId: '', locked: false, zIndex: ticket }
      });
    } else if (head === 'junction') {
      // Junction dots are not drawn: a junction only means the wires meet
      // there. emitAllWires() already splits the segments at this point and
      // keeps every resulting LINE in the same WIRE group.
      continue;
    } else if (head === 'no_connect') {
      continue; // an attribute of the pin, see openPins
    } else if (head === 'hierarchical_label') {
      emitNetport(node);
    } else if (head === 'label') {
      // Local net label: official exports name the net through an ATTR key NET
      // attached to the WIRE/BUS group (standalone NETLABEL records are not
      // used for connectivity). A label on a pin gets a stub wire.
      const [x, y] = findAtXY(node);
      const val = findValue(node);
      if (!val) continue;
      let groupId = wireGroupAt(x, y);
      if (!groupId) groupId = emitPinStub(toSch(x), pageY(y));
      pageRecords.push(pageAttr(groupId, ++ticket, 'NET', val, toSch(x), pageY(y), 'LEFT_BOTTOM', { valueVisible: true }));
    } else if (head === 'global_label') {
      // Global labels are global net identifiers: EasyEDA net flags merge by
      // name across the whole design (the standalone NETLABEL record is only
      // a graphic and does not join nets).
      const [x, y] = findAtXY(node);
      const val = findValue(node);
      if (!val) continue;
      const d = ensureNetflagDoc(val);
      const X = toSch(x), Y = pageY(y);
      const compId = randId();
      ticket++;
      pageRecords.push({
        head: { type: 'COMPONENT', ticket, id: compId },
        body: { partId: MAGIC_PART_ID, x: X, y: Y, rotation: 0, isMirror: false,
          attrs: { Footprints: '[]', Devices: '[]', DeviceName: null, FootprintName: null }, zIndex: ++componentZ }
      });
      const vis = { fontSize: null, keyVisible: null, valueVisible: null };
      pageRecords.push(pageAttr(compId, ++ticket, 'Symbol', d.symUuid, X, Y + 10, null, vis));
      pageRecords.push(pageLinkAttr(compId, ++ticket, 'Device', d.devUuid));
      pageRecords.push(pageLinkAttr(compId, ++ticket, 'Relevance', '[]'));
      pageRecords.push(pageAttr(compId, ++ticket, 'Name', val, X, Y + 10, 'CENTER_TOP', vis));
      pageRecords.push(pageAttr(compId, ++ticket, 'Global Net Name', val, X, Y + 10, 'CENTER_TOP', vis));
      // A global label often sits mid-wire; the net flag's own stub is a
      // separate WIRE group and would not join that wire. Name the touched
      // wire group too, so same-named groups merge (Q17ng p+/p-).
      const labelGroup = wireGroupAt(x, y);
      if (labelGroup) {
        pageRecords.push(pageAttr(labelGroup, ++ticket, 'NET', val, X, Y, 'CENTER_TOP', { valueVisible: false }));
      } else {
        emitPinStub(X, Y);
      }
    } else if (head === 'text' || head === 'text_box') {
      const [x, y, rot] = findAtXY(node);
      const val = findValue(node);
      if (!val) continue;
      const fx = textEffects(node);
      if (head === 'text_box') {
        const s = findSub(node, 'start');
        const e = findSub(node, 'end');
        const pts = findPtsSub(node);
        let x1, y1, x2, y2;
        if (pts && pts.length >= 4) {
          x1 = toSch(pts[0][0]); y1 = pageY(pts[0][1]); x2 = toSch(pts[2][0]); y2 = pageY(pts[2][1]);
        } else if (s && e) {
          x1 = toSch(s[0]); y1 = pageY(s[1]); x2 = toSch(e[0]); y2 = pageY(e[1]);
        } else { x1 = x2 = toSch(x); y1 = y2 = pageY(y); }
        rec('RECT', {
          partId: '', groupId: '', locked: false,
          dotX1: x1, dotY1: y1, dotX2: x2, dotY2: y2,
          radiusX: 0, radiusY: 0, rotation: 0,
          strokeColor: null, strokeStyle: null, fillColor: '', strokeWidth: 1, fillStyle: 'NONE'
        });
      }
      ticket++;
      pageRecords.push({
        head: { type: 'TEXT', ticket, id: randId() },
        body: {
          groupId: '', x: toSch(x), y: pageY(y), rotation: ((rot || 0) % 360 + 360) % 360, color: null, fontFamily: null,
          fontSize: fx.size || 5, fontWeight: fx.bold || null, italic: fx.italic || null,
          underline: null, strikeout: null, align: fx.align, value: val, fillColor: null,
          locked: false, zIndex: ticket
        }
      });
    } else if (head === 'polyline') {
      const pts = extractWirePoints(node);
      if (pts.length < 2) continue;
      rec('POLY', shapeCommon(node, {
        points: pts.map(p => ({ x: toSch(p[0]), y: pageY(p[1]) })),
        closed: false, startShape: 'NONE', endShape: 'NONE'
      }));
    } else if (head === 'rectangle') {
      const s = findSub(node, 'start');
      const e = findSub(node, 'end');
      if (!s || !e) continue;
      rec('RECT', shapeCommon(node, {
        dotX1: toSch(s[0]), dotY1: pageY(s[1]), dotX2: toSch(e[0]), dotY2: pageY(e[1]),
        radiusX: 0, radiusY: 0, rotation: 0
      }));
    } else if (head === 'circle') {
      const c = findSub(node, 'center');
      const r = findSub(node, 'radius');
      if (!c || !r) continue;
      rec('CIRCLE', shapeCommon(node, {
        centerX: toSch(c[0]), centerY: pageY(c[1]), radius: toSch(r[0])
      }));
    } else if (head === 'arc') {
      const a = require('./kicad').extractArc(node);
      if (a.mx == null) continue;
      const cx1 = toSch(a.x1), cy1 = pageY(a.y1);
      const cxm = toSch(a.mx), cym = pageY(a.my);
      const cx2 = toSch(a.x2), cy2 = pageY(a.y2);
      // eprj3 schematic ARC refer is a point ON the arc (KiCad's mid), not the
      // circumcenter; writing the center bends the arc the wrong way.
      rec('ARC', shapeCommon(node, {
        startX: cx1, startY: cy1, referX: cxm, referY: cym, endX: cx2, endY: cy2
      }));
    } else if (head === 'bezier') {
      const pts = extractWirePoints(node);
      if (pts.length < 4) continue;
      rec('BEZIER', shapeCommon(node, {
        controls: pts.flatMap(p => [toSch(p[0]), pageY(p[1])])
      }));
    } else if (head === 'image') {
      const [x, y] = findAtXY(node);
      const dataArr = findSub(node, 'data');
      const sc = findSub(node, 'scale');
      const sx = sc ? parseFloat(sc[0]) || 1 : 1;
      const sy = sc ? parseFloat(sc[1]) || 1 : 1;
      if (!dataArr || !dataArr[0]) { warn('image without embedded data'); continue; }
      ticket++;
      pageRecords.push({
        head: { type: 'OBJ', ticket, id: randId() },
        body: {
          partId: '', groupId: '', locked: false, zIndex: ticket,
          fileName: 'image.png', startX: toSch(x), startY: pageY(y),
          width: Math.round(20 * sx), height: Math.round(20 * sy),
          rotation: 0, isMirror: false,
          content: 'data:image/png;base64,' + dataArr[0]
        }
      });
    } else if (head === 'sheet') {
      // Hierarchical sheet rectangle: converted to a block symbol component
      // whose title is the child schematic name (EDA links by title).
      emitSheetBlock((opts.sheetNodes || [])[sheetNodeIdx++]);
    } else if (head === 'symbol') {
      const { libId, props, unit, ref } = readInstance(node);
      if (!libId) continue;
      const propMeta = readPropMeta(node);
      const refMeta = propMeta.Reference || {};
      const valMeta = propMeta.Value || {};
      // PWR_FLAG is KiCad's ERC-only marker: it attaches to an existing net but
      // does not name one. Converting it as an EDA power flag (Name=PWR_FLAG)
      // ties together every net that carries a flag (GND/VCC/VPP short).
      const shortLib = libId.split(':').pop();
      const libNode = findLibNode(libId);
      const probeSym = libNode ? nodeSymbol(libNode, unit) : null;
      const powerish = /^power:/i.test(libId) || !!(probeSym && probeSym.isPower);
      const flagName = (((probeSym && probeSym.name) || shortLib) + '').split(':').pop();
      if (powerish && /PWR_FLAG/i.test(flagName)) {
        // Non-electrical marker: keep the KiCad glyph (no PIN, no Global Net
        // Name, no stub), so it neither renames nor joins the net it sits on.
        const d = ensureNonelecDoc(probeSym, flagName || 'PWR_FLAG');
        const [fx, fy, frot] = findAtXY(node);
        const fmirrors = findFlags(node, 'mirror');
        let fRotation = (((frot || 0) % 360) + 360) % 360;
        let fMirror = fmirrors.includes('y');
        if (fmirrors.includes('x')) { fMirror = true; fRotation = (fRotation + 180) % 360; }
        const fxSch = toSch(fx), fySch = pageY(fy);
        const compId = randId();
        ticket++;
        pageRecords.push({
          head: { type: 'COMPONENT', ticket, id: compId },
          body: {
            partId: MAGIC_PART_ID, x: fxSch, y: fySch, rotation: fRotation, isMirror: fMirror,
            attrs: { Footprints: '[]', Devices: '[]', DeviceName: null, FootprintName: null },
            zIndex: ++componentZ
          }
        });
        const nvis = { fontSize: null, keyVisible: null, valueVisible: null };
        pageRecords.push(pageAttr(compId, ++ticket, 'Symbol', d.symUuid, fxSch, fySch + 30, null, nvis));
        pageRecords.push(pageLinkAttr(compId, ++ticket, 'Device', d.devUuid));
        pageRecords.push(pageLinkAttr(compId, ++ticket, 'Relevance', '[]'));
        // KiCad draws the Value text beside the flag; show the same text with
        // the original anchor, angle, size and visibility.
        const nameX = valMeta.x != null ? valMeta.x : fxSch;
        const nameY = valMeta.y != null ? valMeta.y : fySch - 20;
        pageRecords.push(pageAttr(compId, ++ticket, 'Name', props.Value || 'PWR_FLAG', nameX, nameY,
          valMeta.align || 'CENTER_MIDDLE', {
            fontSize: fieldFontSize(valMeta.size), rotation: valMeta.rot || 0,
            fontWeight: valMeta.bold ? true : null, italic: valMeta.italic ? true : null,
            valueVisible: !valMeta.hide
          }));
        continue;
      }
      // A '#' reference marks a KiCad power/net symbol even when its library
      // entry lost the (power) marker: hidden power pins define a global net.
      // KiCad resolves ${SIM.PARAMS} from the Sim.Params field at export time;
      // do the same so simulation symbols keep their real value text.
      const value = props.Value === '${SIM.PARAMS}'
        ? (props['Sim.Params'] || props.Value || '')
        : (props.Value || '');
      const forcedPower = /^#/.test(ref) && !!value;
      const lib = ensureSymbolDoc(libId, props.Footprint || '', unit, forcedPower, [...openPins.get(ref) || []].sort());
      const [x, y, rot] = findAtXY(node);
      const mirrors = findFlags(node, 'mirror');
      // KiCad (mirror y) = left-right flip = eprj3 isMirror; (mirror x) = top-bottom
      // flip = isMirror + 180°. Sheet angles are CCW-on-screen like eprj3 — no flip.
      let isMirror = mirrors.includes('y');
      let rotation = (((rot || 0) % 360) + 360) % 360;
      if (mirrors.includes('x')) { isMirror = true; rotation = (rotation + 180) % 360; }
      const compId = randId();
      const compX = toSch(x), compY = pageY(y);
      // Power symbols often land exactly on a component pin with no wire. The
      // pin-to-pin point alone is not a connection in EasyEDA, and adding a
      // stub ending on that same point makes three ends meet (component pin +
      // power pin + wire end) which the client draws as a correction junction.
      // Place the symbol one grid step past the pin, in the direction its
      // glyph points, and link the two with a short wire: two ends on each
      // side, no junction, still connected.
      const powerGroup = lib.isPower ? wireGroupAt(x, y) : null;
      const powerOnPin = lib.isPower && !powerGroup;
      let placeX = compX, placeY = compY;
      if (powerOnPin) {
        // Direction of the glyph in symbol-local screen space, rotated by the
        // instance angle and mirrored like the component itself.
        const ox = lib.nameOff && isFinite(lib.nameOff.x) ? lib.nameOff.x : 0;
        const oy = lib.nameOff && isFinite(lib.nameOff.y) ? lib.nameOff.y : 10;
        const a = rotation * Math.PI / 180;
        let rx = ox * Math.cos(a) + oy * Math.sin(a);
        const ry = -ox * Math.sin(a) + oy * Math.cos(a);
        if (isMirror) rx = -rx;
        const len = Math.hypot(rx, ry) || 1;
        placeX = compX + (rx / len) * 5;
        placeY = compY + (ry / len) * 5;
      }
      ticket++;
      // KiCad's Footprint property is the package name for this instance.
      // eprj3 stores it in attrs.FootprintName as a JSON string ({uuid,name,
      // source}); the uuid may be empty because the schematic is not bound to
      // a specific PCB footprint document yet.
      const footprintName = props.Footprint || '';
      pageRecords.push({
        head: { type: 'COMPONENT', ticket, id: compId },
        body: {
          partId: lib.partId,
          x: placeX, y: placeY, rotation, isMirror,
          attrs: lib.isPower
            ? { Footprints: '[]', Devices: '[]', DeviceName: null, FootprintName: null }
            : {
                Footprints: '[]', Devices: '[]',
                DeviceName: JSON.stringify({ uuid: lib.devUuid, name: value || lib.name || libId, source: '' }),
                FootprintName: footprintName
                  ? JSON.stringify({ uuid: '', name: footprintName, source: '' })
                  : null,
                pinClass: {}, differentialPairClass: {}, Symbols: '[]'
              },
          zIndex: ++componentZ
        }
      });
      if (lib.isPower) {
        // Power flags bind through Symbol/Device and carry the net name in
        // Name + Global Net Name, positioned like the symbol-doc attr offsets.
        // Official exports leave kv/vv null here; visibility comes from the
        // symbol doc's own Name attr.
        const powerVis = { fontSize: null, keyVisible: null, valueVisible: null };
        pageRecords.push(pageAttr(compId, ++ticket, 'Symbol', lib.symDocUuid, placeX, placeY + 30, null, powerVis));
        pageRecords.push(pageLinkAttr(compId, ++ticket, 'Device', lib.devUuid));
        pageRecords.push(pageLinkAttr(compId, ++ticket, 'Relevance', '[]'));
        // Field placement comes from the KiCad Value property (anchor, angle,
        // size, justification, visibility); fall back to the symbol-doc offset
        // when the instance has no usable property.
        const off = lib.nameOff || { x: 0, y: -10, align: 'CENTER_BOTTOM' };
        const dOffX = placeX - compX, dOffY = placeY - compY;
        const field = valMeta.x != null
          ? {
              x: valMeta.x + dOffX, y: valMeta.y + dOffY, rot: valMeta.rot || 0,
              align: valMeta.align || off.align, size: fieldFontSize(valMeta.size),
              visible: !valMeta.hide, bold: valMeta.bold, italic: valMeta.italic
            }
          : {
              x: compX + off.x + dOffX, y: compY + off.y + dOffY, rot: 0,
              align: off.align, size: null, visible: true, bold: null, italic: null
            };
        pageRecords.push(pageAttr(compId, ++ticket, 'Name', lib.netName || value || lib.name, field.x, field.y, field.align, {
          fontSize: field.size, rotation: field.rot,
          fontWeight: field.bold ? true : null, italic: field.italic ? true : null,
          valueVisible: field.visible
        }));
        pageRecords.push(pageAttr(compId, ++ticket, 'Global Net Name', lib.netName || value || lib.name, field.x, field.y, field.align, {
          fontSize: field.size, rotation: field.rot, valueVisible: false
        }));
        // The power symbol may sit mid-wire; the stub is its own WIRE group and
        // would leave the touched wire unnamed/isolated. Name that group too.
        if (powerGroup) {
          pageRecords.push(pageAttr(powerGroup, ++ticket, 'NET', lib.netName || value || lib.name, compX, compY, 'CENTER_TOP', { valueVisible: false }));
          // A wire already reaches the pin: no stub. A second WIRE group on the
          // same point adds a junction dot and an off-grid tail (user report:
          // converted GND showed a junction where the wire meets the pin).
        } else if (powerOnPin) {
          // Link the component pin to the symbol that was moved past it.
          emitPinStub(compX, compY, placeX, placeY);
        }
      } else {
        // Binding ATTRs, as in official app exports: EasyEDA resolves the placed
        // symbol through them (Symbol = SYMBOL doc uuid, Device = DEVICE doc uuid);
        // without them the instance renders empty.
        pageRecords.push(pageLinkAttr(compId, ++ticket, 'Symbol', lib.symDocUuid));
        pageRecords.push(pageLinkAttr(compId, ++ticket, 'Device', lib.devUuid));
        pageRecords.push(pageLinkAttr(compId, ++ticket, 'Unique ID', ref || 'gge' + nextGge()));
        // Designator/Name use the KiCad field anchor, text angle, font size,
        // justification and visibility; only missing properties fall back to
        // the official export's +10/+10 offset.
        const fieldAttr = (key, text, meta, fbX, fbY) => {
          const fx = meta.x != null ? meta.x : fbX;
          const fy = meta.y != null ? meta.y : fbY;
          pageRecords.push(pageAttr(compId, ++ticket, key, text, fx, fy,
            meta.align || 'CENTER_MIDDLE', {
              fontSize: fieldFontSize(meta.size), rotation: meta.rot || 0,
              fontWeight: meta.bold ? true : null, italic: meta.italic ? true : null,
              valueVisible: !meta.hide
            }));
        };
        if (ref) fieldAttr('Designator', ref, refMeta, compX + 10, compY);
        pageRecords.push(pageLinkAttr(compId, ++ticket, 'Footprint', ''));
        if (value) fieldAttr('Name', value, valMeta, compX + 10, compY + 10);
        pageRecords.push(pageLinkAttr(compId, ++ticket, 'Reuse Block', ''));
        pageRecords.push(pageLinkAttr(compId, ++ticket, 'Group ID', ''));
        pageRecords.push(pageLinkAttr(compId, ++ticket, 'Channel ID', ''));
        const flag = name => (findSub(node, name) || [])[0];
        if (flag('in_bom') === 'no' || flag('dnp') === 'yes') {
          pageRecords.push(pageLinkAttr(compId, ++ticket, 'Add into BOM', 'no'));
        }
        if (flag('on_board') === 'no') pageRecords.push(pageLinkAttr(compId, ++ticket, 'Convert to PCB', 'no'));
        collectPinPoints(lib.pins, node, mirrors, rot);
        placeHiddenPowerPins(lib.pins, node, mirrors, rot);
      }
    } else if (!['lib_symbols', 'uuid', 'paper', 'title_block', 'version', 'generator', 'generator_version', 'junction', 'at', 'instances', 'path', 'sheet_instances', 'symbol_instances', 'embedded_fonts'].includes(head)) {
      warn(`schematic: unhandled "${head}" skipped`);
    }
  }

  // KiCad connects pins that touch each other; EasyEDA keeps coincident pins
  // isolated unless a wire joins them. Stacked power pins / directly-abutting
  // symbols (74LS125 output onto a resistor, RP2040 power pins) need a 1-unit
  // stub at the shared point.
  const pinHit = new Map();
  for (const [x, y] of pinPoints) {
    const k = x.toFixed(4) + ',' + y.toFixed(4);
    pinHit.set(k, (pinHit.get(k) || 0) + 1);
  }
  for (const [k, count] of pinHit) {
    if (count < 2) continue;
    // A power flag already moved past this point left its own connecting wire.
    if (stubStarts.has(k)) continue;
    const [x, y] = k.split(',').map(Number);
    if (wireGroupAt(x, y)) continue;
    emitPinStub(toSch(x), pageY(y));
  }

  // Sheet frame (docType 20 "Drawing-Symbol_A4"): the app renders the border
  // from this built-in template; we embed its SYMBOL + DEVICE docs verbatim and
  // place a frame COMPONENT at the page origin with the title-block ATTRs.
  // Every page needs its own document uuid: project files are scanned by doc
  // uuid across all .esch2 files, and reusing the template's uuid in several
  // pages makes the CLI refuse to open the project (DUPLICATE_DOCUMENT_FILE).
  const frame = instantiateFrameTemplate();
  const frameCompId = randId();
  const frameDeviceUuid = frame.deviceUuid;
  const frameSymbolUuid = frame.symbolUuid;
  const now = new Date();
  const pad2 = n => String(n).padStart(2, '0');
  const dateStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const timeStr = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
  const frameValueOverrides = {
    '@Project Name': opts.projectName || 'KiCad Project',
    '@Schematic Name': sch.title || 'Schematic1',
    '@Page Name': sheet.title,
    '@Page No': String(sheet.zIndex || 1),
    '@Page Count': String(pageCount),
    '@Create Date': dateStr, '@Update Date': dateStr,
    '@Create Time': timeStr, '@Update Time': timeStr,
    // The built-in frame graphics are suppressed; KiCad's own frame is drawn
    // below as native records instead (keeps the A4 page size handling).
    Border: '0', 'Title Block': '0',
    ...tb
  };
  pageRecords.push({
    head: { type: 'COMPONENT', ticket: ++ticket, id: frameCompId },
    body: {
      partId: MAGIC_PART_ID, x: 0, y: 0, rotation: 0, isMirror: false,
      attrs: {
        Footprints: '[]', Devices: '[]',
        DeviceName: JSON.stringify({ uuid: frameDeviceUuid, name: 'Drawing-Symbol_A4', source: '' })
      },
      zIndex: null
    }
  });
  for (const r of frame.pageAttrs) {
    ticket++;
    pageRecords.push({
      head: { type: 'ATTR', ticket, id: randId() },
      body: { ...r.body, parentId: frameCompId, value: frameValueOverrides[r.body.key] != null ? frameValueOverrides[r.body.key] : r.body.value, zIndex: ticket }
    });
  }
  drawKicadFrame(rec, sheetSize, pageH, {
    ...kicadFrameFields,
    sheetNo: String(sheet.zIndex || 1),
    sheetCount: String(pageCount),
    paper,
    sheetPath: '/'
  });

  writeRecords(dst, [
    ...frame.symbol, ...frame.device,
    ...libDocs.flatMap(e => e && e.__symbolDoc ? e.__symbolDoc.records : [e]), ...pageRecords
  ]);
}

// Draw KiCad's default worksheet frame (double border, 50 mm grid references,
// title block) as native LINE/TEXT records — a faithful port of
// kicad-source-mirror common/page_layout/page_layout_default_description.cpp:
// margins 10 mm, ref pitch 50 mm, title block 108×32 mm at the bottom-right,
// all coordinates relative to the corners (default = bottom-right).
function drawKicadFrame(rec, [W, H], pageH, f) {
  const M = 10; // margins in mm
  const X = mm => toSch(mm);
  const Y = mm => flipYSch(mm, pageH);
  const LW = 0.59; // KiCad default 0.15 mm stroke
  // The drawing sheet and its title-block table are graphics, not electrical
  // wires: emit POLY (折线) records, not WIRE+LINE groups.
  const line = (x1, y1, x2, y2) => {
    rec('POLY', {
      partId: '', groupId: '', locked: false,
      points: [{ x: X(x1), y: Y(y1) }, { x: X(x2), y: Y(y2) }],
      closed: false, startShape: 'NONE', endShape: 'NONE',
      strokeColor: null, strokeStyle: 'SOLID', fillColor: '', fillStyle: 'NONE',
      strokeWidth: LW
    });
  };
  const text = (value, xmm, ymm, fontSize, opts = {}) => {
    if (!value) return;
    rec('TEXT', {
      groupId: '', x: X(xmm), y: Y(ymm), rotation: 0, color: null, fontFamily: null,
      fontSize, fontWeight: opts.bold || null, italic: opts.italic || null,
      underline: null, strikeout: null, align: opts.align || 'LEFT_MIDDLE',
      value, fillColor: null, locked: false
    });
  };
  const nextNum = v => (/\d/.test(v) ? String(parseInt(v, 10) + 1) : String.fromCharCode(v.charCodeAt(0) + 1));

  // double border: (M,M)-(W-M,H-M) and (M+2,M+2)-(W-M-2,H-M-2)
  line(M, M, W - M, M); line(W - M, M, W - M, H - M); line(W - M, H - M, M, H - M); line(M, H - M, M, M);
  line(M + 2, M + 2, W - M - 2, M + 2); line(W - M - 2, M + 2, W - M - 2, H - M - 2); line(W - M - 2, H - M - 2, M + 2, H - M - 2); line(M + 2, H - M - 2, M + 2, M + 2);

  // grid reference bands: ticks + auto-incrementing refs (1,2,3... / A,B,C...).
  // Top/bottom refs count from the left; left counts from the top, right from
  // the bottom (ltcorner/lbcorner/rtcorner origins in the KiCad description).
  const refSize = 5.1; // 1.3 mm
  for (let x = M + 50; x < W - M; x += 50) { line(x, M, x, M + 2); line(x, H - M - 2, x, H - M); }
  for (let y = M + 50; y < H - M; y += 50) line(M, y, M + 2, y);
  for (let y = H - M - 50; y > M; y -= 50) line(W - M - 2, y, W - M, y);
  for (let x = M + 25, n = '1'; x <= W - M; x += 50, n = nextNum(n)) {
    text(n, x, M + 1, refSize, { align: 'CENTER_MIDDLE' });
    text(n, x, H - M - 1, refSize, { align: 'CENTER_MIDDLE' });
  }
  for (let y = M + 25, n = 'A'; y <= H - M; y += 50, n = nextNum(n)) {
    text(n, M + 1, y, refSize, { align: 'CENTER_MIDDLE' });
    text(n, W - M - 1, H - y, refSize, { align: 'CENTER_MIDDLE' });
  }

  // title block, anchored to the INNER frame border so no cell falls outside
  const TB_R = W - M - 2, TB_B = H - M - 2;
  const TX = TB_R - 110, TY = TB_B - 34, BX = TB_R, BY = TB_B;
  line(TX, TY, BX, TY); line(BX, TY, BX, BY); line(BX, BY, TX, BY); line(TX, BY, TX, TY);
  line(TX, BY - 3.5, BX, BY - 3.5);
  line(TX, BY - 6.5, BX, BY - 6.5);
  line(TX, BY - 10.5, BX, BY - 10.5);
  line(TX, BY - 16.5, BX, BY - 16.5);
  line(BX - 88, BY - 6.5, BX - 88, BY - 3.5);
  line(BX - 24, BY - 6.5, BX - 24, BY);
  const ts = 5.9;  // 1.5 mm default text
  text(`Id: ${f.sheetNo}/${f.sheetCount}`, BX - 22, BY - 2.1, ts);
  text(f.version, BX - 107, BY - 2.1, ts);
  text(`Date: ${f.date}`, BX - 85, BY - 4.9, ts);
  text(`Rev: ${f.rev}`, BX - 22, BY - 4.9, ts, { bold: true });
  text(`Size: ${f.paper}`, BX - 107, BY - 4.9, ts);
  text(`Title: ${f.title}`, BX - 107, BY - 8.7, 7.9, { bold: true, italic: true });
  text(`File: ${f.file}`, BX - 107, BY - 12.3, ts);
  text(`Sheet: ${f.sheetPath}`, BX - 107, BY - 15, ts);
  text(f.company, BX - 107, BY - 18, ts, { bold: true });
  for (let i = 0; i < 4; i++) text(f.comments[i] || '', BX - 107, BY - 21 - 3 * i, ts);
}

// KiCad graphical-item stroke/fill → eprj3 schematic shape common fields
function shapeCommon(node, extra) {
  const strokeNode = findSubNode(node, 'stroke');
  const fillNode = findSubNode(node, 'fill');
  const s = strokeNode ? mapStroke({ width: parseFloat((findSub(strokeNode, 'width') || [null])[0]), type: (findSub(strokeNode, 'type') || [null])[0] }) : { strokeWidth: null, strokeStyle: 'SOLID' };
  const f = mapFill(fillNode ? (findSub(fillNode, 'type') || [null])[0] : null);
  return {
    partId: '', groupId: '', locked: false,
    strokeColor: null, strokeStyle: s.strokeStyle, fillColor: f.fillColor,
    strokeWidth: s.strokeWidth, fillStyle: f.fillStyle,
    ...extra
  };
}

// Hierarchical sheet: box + name text + per-pin net labels
function textEffects(node) {
  const out = { size: null, bold: null, italic: null, align: null };
  const eff = findSubNode(node, 'effects');
  if (!eff) return out;
  const font = findSubNode(eff, 'font');
  if (font) {
    const size = findSub(font, 'size');
    if (size) out.size = Math.max(1, Math.round(toSch(size[0]) * 100) / 100);
    out.bold = findFlags(font, 'bold').length ? true : null;
    out.italic = findFlags(font, 'italic').length ? true : null;
  }
  const justify = findSub(eff, 'justify');
  if (justify) {
    const h = justify.includes('left') ? 'LEFT' : justify.includes('right') ? 'RIGHT' : 'CENTER';
    const v = justify.includes('top') ? 'TOP' : justify.includes('bottom') ? 'BOTTOM' : 'MIDDLE';
    out.align = `${h}_${v}`;
  }
  return out;
}

function pageAttr(parentId, ticket, key, value, x, y, align, extra = {}) {
  return {
    head: { type: 'ATTR', ticket, id: randId() },
    body: {
      x, y, rotation: 0, color: null, fontFamily: null, fontSize: 5,
      fontWeight: null, italic: null, underline: null, strikeout: null, align,
      value, keyVisible: false, valueVisible: true, key,
      fillColor: null, groupId: '', parentId, zIndex: ticket, locked: false,
      ...extra
    }
  };
}

// Non-visual binding ATTR (Symbol/Device/Unique ID): no position, as the
// official app writes them on placed components.
function pageLinkAttr(parentId, ticket, key, value) {
  return {
    head: { type: 'ATTR', ticket, id: randId() },
    body: {
      x: null, y: null, rotation: null, color: null, fontFamily: null, fontSize: null,
      fontWeight: null, italic: null, underline: null, strikeout: null, align: null,
      value, keyVisible: null, valueVisible: null, key,
      fillColor: null, parentId, zIndex: ticket
    }
  };
}

function extractWirePoints(node) {
  // wire/polyline nodes have (pts (xy x y) (xy x y) ...)
  const out = [];
  for (const it of node.slice(1)) {
    if (Array.isArray(it) && it[0].v === 'pts') {
      for (const xy of it.slice(1)) {
        if (Array.isArray(xy) && xy[0].v === 'xy') out.push([parseFloat(xy[1].v), parseFloat(xy[2].v)]);
      }
    }
  }
  return out;
}

function findPtsSub(node) {
  const ptsNode = findSubNode(node, 'pts');
  if (!ptsNode) return null;
  const out = [];
  for (const xy of ptsNode.slice(1)) {
    if (Array.isArray(xy) && xy[0].v === 'xy') out.push([parseFloat(xy[1].v), parseFloat(xy[2].v)]);
  }
  return out.length ? out : null;
}

// ---- KiCad hierarchical sheets ----
// KiCad <=6 projects store the designators in a project-wide
// (symbol_instances) table keyed by "/<sheetUuid>/<symbolUuid>" (root:
// "/<symbolUuid>"); per-symbol (instances) blocks only appeared in v7+.
function readLegacySymbolInstances(absFile) {
  const out = new Map();
  let root;
  try { root = parseSex(fs.readFileSync(absFile, 'utf8')); } catch (e) { return out; }
  for (const node of root.slice(1)) {
    if (!Array.isArray(node) || node[0].v !== 'symbol_instances') continue;
    for (const p of node.slice(1)) {
      if (!Array.isArray(p) || p[0].v !== 'path') continue;
      const path = p[1]?.v || '';
      let reference = '', unit = 0;
      for (const x of p.slice(2)) {
        if (!Array.isArray(x)) continue;
        if (x[0].v === 'reference') reference = x[1]?.v || '';
        else if (x[0].v === 'unit') unit = parseInt(x[1]?.v, 10) || 0;
      }
      if (path && reference) out.set(path, { reference, unit });
    }
  }
  return out;
}

// Symbols carry their per-instance designator under (instances (project ...
// (path "/root/sheetUuid" (reference "R1") (unit 1)))). A sheet file placed
// twice has two entries, so the designator depends on the instance path.
function readSymbolInstance(node, instancePath) {
  let best = null, single = null, count = 0;
  for (const it of node.slice(1)) {
    if (!Array.isArray(it) || it[0].v !== 'instances') continue;
    for (const proj of it.slice(1)) {
      if (!Array.isArray(proj) || proj[0].v !== 'project') continue;
      for (const p of proj.slice(2)) {
        if (!Array.isArray(p) || p[0].v !== 'path') continue;
        count++;
        const rec = { path: p[1]?.v || '', reference: '', unit: 0 };
        for (const x of p.slice(2)) {
          if (!Array.isArray(x)) continue;
          if (x[0].v === 'reference') rec.reference = x[1]?.v || '';
          else if (x[0].v === 'unit') rec.unit = parseInt(x[1]?.v, 10) || 0;
        }
        if (instancePath && rec.path === instancePath) best = rec;
        if (!single) single = rec;
      }
    }
  }
  return best || (count === 1 ? single : null);
}
// Reads every (sheet ...) node of a .kicad_sch: rectangle, Sheetname/Sheetfile
// and the sheet pins (the hierarchical interface to the child page).
function readSheetNodes(absFile, present) {
  const out = [];
  let root;
  try { root = parseSex(fs.readFileSync(absFile, 'utf8')); } catch (e) { return out; }
  for (const node of root.slice(1)) {
    if (!Array.isArray(node) || node[0].v !== 'sheet') continue;
    const at = findSub(node, 'at');
    let size = findSub(node, 'size');
    let x = 0, y = 0, w = 0, h = 0;
    if (at) {
      x = parseFloat(at[0]) || 0; y = parseFloat(at[1]) || 0;
      if (at.length >= 4 && !size) { w = parseFloat(at[2]) || 0; h = parseFloat(at[3]) || 0; }
    }
    if (size) { w = parseFloat(size[0]) || 0; h = parseFloat(size[1]) || 0; }
    const props = collectProperties(node);
    const sheetFile = props.Sheetfile || '';
    const target = sheetFile ? path.resolve(path.dirname(absFile), sheetFile) : null;
    const pins = [];
    for (const it of node.slice(1)) {
      if (!Array.isArray(it) || it[0].v !== 'pin') continue;
      const pat = findSub(it, 'at');
      pins.push({
        name: it[1]?.v || '',
        type: it[2]?.v || 'passive',
        x: pat ? parseFloat(pat[0]) : x,
        y: pat ? parseFloat(pat[1]) : y,
        angle: pat && pat[2] != null ? parseFloat(pat[2]) || 0 : 0
      });
    }
    out.push({
      x, y, w, h,
      uuid: findChildValue(node, 'uuid') || '',
      sheetName: props.Sheetname || '',
      sheetFile,
      target: target && present.has(target) ? target : null,
      pins
    });
  }
  return out;
}

module.exports = { convertSchematic, readSheetNodes, readLegacySymbolInstances };
