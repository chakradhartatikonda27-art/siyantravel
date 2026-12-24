import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { hasPermission } from '../auth.js';
import { getDb, withTransaction } from '../../db/database.js';
import { addDays, HttpError, json, logActivity, logAudit, nextTableId, normalizePhone, readBody, TODAY } from '../helpers.js';
import { hydrateTrip, tripToQuoteSheet } from './planner.js';

export function computeOptionPricing(opt = {}) {
  const rows = Array.isArray(opt.rows) ? opt.rows : [];
  const pax = Math.max(1, Number(opt.pax || 2));
  const rooms = Math.max(1, Number(opt.rooms || Math.ceil(pax / 2)));
  const marginPct = Math.max(0, Number(opt.marginPct ?? 12));
  const gstMode = opt.gstMode === 'gross' ? 'gross' : 'margin';
  const gstPct = Math.max(0, Number(opt.gstPct ?? (gstMode === 'margin' ? 18 : 5)));
  const roundRule = ['ceil100', 'ceil50', 'exact'].includes(opt.roundRule) ? opt.roundRule : 'exact';

  const hotelTotal = rows.reduce((s, r) => s + Math.max(0, Number(r.tariff || 0)), 0);
  const transportTotal = rows.reduce((s, r) => s + Math.max(0, Number(r.transport || 0)), 0);
  const netCost = Math.round(hotelTotal + transportTotal);
  const marginAmount = Math.round((netCost * marginPct) / 100);
  const gstAmount = gstMode === 'margin'
    ? Math.round((marginAmount * gstPct) / 100)
    : Math.round(((netCost + marginAmount) * gstPct) / 100);
  const total = netCost + marginAmount + gstAmount;
  const rawPerAdult = total / pax;
  const roundedPerAdult = roundRule === 'ceil100'
    ? Math.ceil(rawPerAdult / 100) * 100
    : roundRule === 'ceil50'
      ? Math.ceil(rawPerAdult / 50) * 50
      : Math.round(rawPerAdult);
  const manualPerAdult = Number(opt.manualPerAdult || 0) > 0 ? Math.round(Number(opt.manualPerAdult)) : null;
  const offerPerAdult = manualPerAdult || roundedPerAdult;

  return {
    hotelTotal,
    transportTotal,
    netCost,
    marginPct,
    marginAmount,
    gstMode,
    gstPct,
    gstAmount,
    total,
    pax,
    rooms,
    rawPerAdult: Math.round(rawPerAdult),
    roundedPerAdult,
    offerPerAdult,
  };
}

export function sanitizeSheetForClient(rawSheet, fallbackPax = 2) {
  const options = Array.isArray(rawSheet?.options) ? rawSheet.options : [];
  if (!options.length) return { mode: 'package', selectedOpt: 0, options: [] };

  const selectedOpt = Math.max(0, Math.min(options.length - 1, Number(rawSheet.selectedOpt || 0)));
  const cleanOpts = options.map((opt, idx) => {
    const cleanRows = (Array.isArray(opt.rows) ? opt.rows : []).map((r, i) => ({
      day: String(r.day || `Day ${i + 1}`).trim(),
      date: String(r.date || '').trim(),
      prog: String(r.prog || '').trim(),
      city: String(r.city || '').trim(),
      hotel: String(r.hotel || '').trim(),
      room: String(r.room || '').trim(),
      tariff: Math.max(0, Number(r.tariff || 0)),
      transport: Math.max(0, Number(r.transport || 0)),
      vehicle: String(r.vehicle || '').trim(),
      meal: String(r.meal || '').trim(),
    }));
    const priced = computeOptionPricing({
      ...opt,
      pax: Number(opt.pax || fallbackPax || 2),
      rows: cleanRows,
    });
    return {
      label: String(opt.label || `${opt.star || 'Standard'} · Option ${idx + 1}`).trim(),
      star: String(opt.star || '3 Star').trim(),
      pax: priced.pax,
      rooms: priced.rooms,
      marginPct: priced.marginPct,
      gstMode: priced.gstMode,
      gstPct: priced.gstPct,
      roundRule: opt.roundRule || 'exact',
      manualPerAdult: opt.manualPerAdult ? Number(opt.manualPerAdult) : null,
      rows: cleanRows,
      ...priced,
    };
  });

  return { mode: 'sheet', selectedOpt, options: cleanOpts };
}

export function stripSheetForPublic(sheet) {
  if (!sheet || sheet.mode !== 'sheet' || !Array.isArray(sheet.options)) return null;
  return {
    mode: 'sheet',
    selectedOpt: sheet.selectedOpt || 0,
    options: sheet.options.map((o) => ({
      label: o.label,
      star: o.star,
      pax: o.pax,
      rooms: o.rooms,
      total: o.total,
      rawPerAdult: o.rawPerAdult,
      offerPerAdult: o.offerPerAdult,
      gstMode: o.gstMode,
      gstPct: o.gstPct,
      rows: (o.rows || []).map((r) => ({
        day: r.day,
        date: r.date,
        prog: r.prog,
        city: r.city,
        hotel: r.hotel,
        room: r.room,
        vehicle: r.vehicle,
        meal: r.meal,
      })),
    })),
  };
}

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function unzipEntries(buf) {
  const entries = new Map();
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new HttpError(400, 'File is not a valid .xlsx workbook.');
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const totalEntries = buf.readUInt16LE(eocd + 10);
  let ptr = cdOffset;
  for (let i = 0; i < totalEntries && ptr + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
    const compMethod = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const lfhOffset = buf.readUInt32LE(ptr + 42);
    const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (lfhOffset + 30 > buf.length || buf.readUInt32LE(lfhOffset) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(lfhOffset + 26);
    const lExtraLen = buf.readUInt16LE(lfhOffset + 28);
    const dataStart = lfhOffset + 30 + lNameLen + lExtraLen;
    const slice = buf.subarray(dataStart, dataStart + compSize);
    if (compMethod === 0) entries.set(name, slice);
    else if (compMethod === 8) entries.set(name, zlib.inflateRawSync(slice));
  }
  return entries;
}

function colToIdx(colRef) {
  let idx = 0;
  for (const ch of colRef) {
    idx = idx * 26 + (ch.charCodeAt(0) - 64);
  }
  return idx - 1;
}

function excelSerialToIso(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 30000 || n > 70000) return String(v || '').trim();
  const utc = new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000);
  return utc.toISOString().slice(0, 10);
}

function parseSharedStrings(xml) {
  const list = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = siRe.exec(xml))) {
    const tList = [];
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tm;
    while ((tm = tRe.exec(m[1]))) tList.push(decodeXmlEntities(tm[1]));
    list.push(tList.join(''));
  }
  return list;
}

function parseSheetGrid(xml, sst) {
  const rows = [];
  const rowRe = /<row\b[^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const rIdx = Number(rm[1]);
    const cells = [];
    const cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    while ((cm = cRe.exec(rm[2]))) {
      const attrs = cm[1];
      const inner = cm[2] || '';
      const refM = /r="([A-Z]+)\d+"/.exec(attrs);
      if (!refM) continue;
      const cIdx = colToIdx(refM[1]);
      const tM = /\bt="([^"]+)"/.exec(attrs);
      const t = tM ? tM[1] : 'n';
      let val = '';
      if (t === 's') {
        const vm = /<v>([\s\S]*?)<\/v>/.exec(inner);
        val = vm ? sst[Number(vm[1])] ?? '' : '';
      } else if (t === 'inlineStr') {
        const tm = /<t\b[^>]*>([\s\S]*?)<\/t>/.exec(inner);
        val = tm ? decodeXmlEntities(tm[1]) : '';
      } else if (t === 'str') {
        const vm = /<v>([\s\S]*?)<\/v>/.exec(inner);
        val = vm ? decodeXmlEntities(vm[1]) : '';
      } else {
        const vm = /<v>([\s\S]*?)<\/v>/.exec(inner);
        val = vm ? vm[1].trim() : '';
      }
      cells[cIdx] = String(val).trim();
    }
    rows.push({ rowNum: rIdx, cells });
  }
  return rows;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function normalizeDateCell(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{5}$/.test(s)) return excelSerialToIso(s);
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(s);
  if (slash) {
    const m = slash[1].padStart(2, '0');
    const d = slash[2].padStart(2, '0');
    const y = slash[3].length === 2 ? '20' + slash[3] : slash[3];
    if (+m <= 12 && +d <= 31) return `${y}-${m}-${d}`;
    if (+d <= 12 && +m <= 31) return `${y}-${d}-${m}`;
  }
  const dm = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3,9})(?:[\s,-]+(\d{2,4}))?$/i.exec(s);
  if (dm) {
    const mon = MONTHS[dm[2].slice(0, 3).toLowerCase()];
    if (mon) {
      const day = dm[1].padStart(2, '0');
      const mStr = String(mon).padStart(2, '0');
      let yr = dm[3] ? (dm[3].length === 2 ? '20' + dm[3] : dm[3]) : TODAY.slice(0, 4);
      if (!dm[3] && `${yr}-${mStr}-${day}` < TODAY) yr = String(Number(yr) + 1);
      return `${yr}-${mStr}-${day}`;
    }
  }
  return s;
}

function detectColMap(headerCells) {
  const findCol = (re, def) => {
    const idx = headerCells.findIndex((c) => re.test(String(c || '').trim()));
    return idx >= 0 ? idx : def;
  };
  return {
    day: findCol(/^day\b/i, 0),
    date: findCol(/date/i, 1),
    prog: findCol(/program|itinerary|sightseeing/i, 2),
    city: findCol(/overnight|city|dest/i, 3),
    hotel: findCol(/hotel|property|stay/i, 4),
    room: findCol(/room/i, 5),
    tariff: findCol(/tar+if+f|cost|land|hotel\s*rate/i, 6),
    transport: findCol(/transport|cab|vehicle\s*cost/i, 7),
    vehicle: findCol(/vehicle/i, 8),
    meal: findCol(/meal/i, 9),
  };
}

function extractBlocksFromRows(sheetName, gridRows) {
  const blocks = [];
  let title = '';
  const sheetStarM = /(\d+)\s*star/i.exec(sheetName);
  const sheetStar = sheetStarM ? `${sheetStarM[1]} Star` : '';
  let defaultMeta = { star: sheetStar || '3 Star', pax: null, rooms: null };
  let explicitHeaderStar = '';

  for (let i = 0; i < gridRows.length; i++) {
    const row = gridRows[i];
    const lineTxt = row.cells.filter(Boolean).join(' · ');
    if (i <= 2 && lineTxt && !/^(day|date|programme)/i.test(row.cells[0] || '')) {
      if (!title && lineTxt.length > 4) title = lineTxt;
    }
    const starM = /(\d+)\s*star/i.exec(lineTxt);
    if (starM) {
      explicitHeaderStar = `${starM[1]} Star`;
      defaultMeta.star = explicitHeaderStar;
    }
    const paxM = /(\d+)\s*(?:pax|adults?)/i.exec(lineTxt);
    if (paxM) defaultMeta.pax = Number(paxM[1]);
    const rmM = /(\d+)\s*rooms?/i.exec(lineTxt);
    if (rmM) defaultMeta.rooms = Number(rmM[1]);

    const c0 = (row.cells[0] || '').toLowerCase();
    const rowTxtLow = lineTxt.toLowerCase();
    if (c0 === 'day' && (rowTxtLow.includes('program') || rowTxtLow.includes('hotel'))) {
      const cmap = detectColMap(row.cells);
      const blockRows = [];
      let marginPct = 15;
      let gstPct = 18;
      let pax = defaultMeta.pax || 2;
      let rooms = defaultMeta.rooms || Math.max(1, Math.ceil(pax / 2));
      let star = defaultMeta.star || '3 Star';
      const headerPax = defaultMeta.pax;
      const headerStar = explicitHeaderStar;
      let manualPerAdult = null;
      let reportedNet = null;
      let reportedMargin = null;
      let reportedGst = null;
      let reportedTotal = null;
      const blockWarnings = [];
      if (sheetStar && headerStar && sheetStar !== headerStar) {
        blockWarnings.push(`"${sheetName}": Worksheet tab says "${sheetStar}" while header text says "${headerStar}".`);
      }
      // Reset per-block header meta so consecutive stacked blocks don't inherit stale overrides
      defaultMeta.pax = null;
      defaultMeta.rooms = null;
      explicitHeaderStar = '';
      let j = i + 1;

      while (j < gridRows.length) {
        const cur = gridRows[j].cells;
        const first = (cur[cmap.day] || cur[0] || '').trim();
        const joined = cur.filter(Boolean).join(' ');
        if (/^day$/i.test(first)) break;
        if (/\d+\s*(pax|adults?|rooms?)/i.test(joined) && blockRows.length > 0 && !/margin|gst|net|total|per/i.test(joined)) {
          break;
        }
        if (/^day[\s-]*\d+/i.test(first)) {
          blockRows.push({
            rowNum: gridRows[j].rowNum,
            day: first.replace(/\s+/g, ' '),
            date: normalizeDateCell(cur[cmap.date]),
            prog: cur[cmap.prog] || '',
            city: cur[cmap.city] || '',
            hotel: cur[cmap.hotel] || '',
            room: cur[cmap.room] || '',
            tariff: Number(String(cur[cmap.tariff] || '0').replace(/[^\d.]/g, '')) || 0,
            transport: Number(String(cur[cmap.transport] || '0').replace(/[^\d.]/g, '')) || 0,
            vehicle: cur[cmap.vehicle] || '',
            meal: cur[cmap.meal] || '',
          });
        } else {
          const labelIdx = cur.findIndex((c) => /net|margin|gst|total|per adult|per person/i.test(String(c || '')));
          if (labelIdx >= 0) {
            const lbl = String(cur[labelIdx]).toLowerCase();
            const numsAfter = cur
              .slice(labelIdx + 1)
              .map((v, off) => ({ idx: labelIdx + 1 + off, num: Number(String(v || '').replace(/[^\d.]/g, '')) }))
              .filter((x) => String(cur[x.idx] || '').trim() !== '' && Number.isFinite(x.num) && x.num > 0);

            if (lbl.includes('net')) {
              const amt = numsAfter[numsAfter.length - 1]?.num;
              if (amt) reportedNet = amt;
            } else if (lbl.includes('margin')) {
              const pct = numsAfter.find((x) => x.num <= 100)?.num;
              if (pct !== undefined) marginPct = pct;
              const amt = numsAfter.find((x) => x.num > 100 || (numsAfter.length > 1 && x.idx > numsAfter[0].idx))?.num;
              if (amt) reportedMargin = amt;
            } else if (lbl.includes('gst')) {
              const pct = numsAfter.find((x) => x.num <= 100)?.num;
              if (pct !== undefined) gstPct = pct;
              const amt = numsAfter.find((x) => x.num > 100 || (numsAfter.length > 1 && x.idx > numsAfter[0].idx))?.num;
              if (amt) reportedGst = amt;
            } else if (lbl.includes('per adult') || lbl.includes('per person')) {
              const px = numsAfter.find((x) => x.num >= 1 && x.num <= 60)?.num;
              if (px) {
                if (headerPax && px !== headerPax) {
                  blockWarnings.push(`"${sheetName}": Header lists ${headerPax} pax but Per Adult row divides by ${px} pax.`);
                }
                pax = px;
                if (!defaultMeta.rooms) rooms = Math.max(1, rooms);
              }
              const largeNums = numsAfter.filter((x) => x.num > 60);
              if (largeNums.length >= 2) manualPerAdult = Math.round(largeNums[largeNums.length - 1].num);
            } else if (lbl.includes('total')) {
              const amt = numsAfter[numsAfter.length - 1]?.num;
              if (amt) reportedTotal = amt;
            }
          }
        }
        j++;
      }

      if (blockRows.length) {
        const vehList = [...new Set(blockRows.map((r) => String(r.vehicle || '').trim()).filter(Boolean))];
        const veh = vehList.join(' ').replace(/\s+/g, ' ').trim() || 'Custom';
        const opt = {
          label: `${star} · ${veh} (${pax} pax)`,
          star,
          pax,
          rooms,
          marginPct,
          gstMode: 'margin',
          gstPct,
          roundRule: 'exact',
          manualPerAdult,
          rows: blockRows,
          vehLabel: veh,
        };
        const priced = { ...opt, ...computeOptionPricing(opt), blockWarnings };
        if (reportedNet && Math.abs(reportedNet - priced.netCost) > 2) {
          blockWarnings.push(`"${sheetName}" (${opt.label}): Excel Net ₹${reportedNet} differs from line sum ₹${priced.netCost}.`);
        }
        if (reportedTotal && Math.abs(reportedTotal - priced.total) > 5) {
          blockWarnings.push(`"${sheetName}" (${opt.label}): Excel Total ₹${reportedTotal} differs from computed Total ₹${priced.total}.`);
        }
        if (manualPerAdult && Math.abs(manualPerAdult - priced.rawPerAdult) > 5) {
          blockWarnings.push(`"${sheetName}" (${opt.label}): Preserved manual Per Adult ₹${manualPerAdult} (exact formula ₹${priced.rawPerAdult}).`);
        }
        blocks.push(priced);
      }
      i = j - 1;
    }
  }

  return { title, blocks };
}

export function parseXlsxWorkbook(buf) {
  const entries = unzipEntries(buf);
  const sstXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') || '';
  const sst = sstXml ? parseSharedStrings(sstXml) : [];
  const wbXml = entries.get('xl/workbook.xml')?.toString('utf8') || '';

  const sheetNames = [];
  const sRe = /<sheet\b[^>]*name="([^"]+)"/g;
  let sm;
  while ((sm = sRe.exec(wbXml))) sheetNames.push(decodeXmlEntities(sm[1]));

  const sheetPaths = [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
    .sort((a, b) => Number(/\d+/.exec(a)[0]) - Number(/\d+/.exec(b)[0]));

  if (!sheetPaths.length) throw new HttpError(400, 'No worksheets found inside this .xlsx file.');

  const allOptions = [];
  let quoteTitle = '';
  const warnings = [];

  sheetPaths.forEach((p, idx) => {
    const sName = sheetNames[idx] || `Option ${idx + 1}`;
    const xml = entries.get(p).toString('utf8');
    const grid = parseSheetGrid(xml, sst);
    const { title, blocks } = extractBlocksFromRows(sName, grid);
    if (!quoteTitle && title) quoteTitle = title;
    if (!blocks.length) warnings.push(`Skipped sheet "${sName}" (no Day/Programme/Hotel costing table detected).`);
    blocks.forEach((b, bIdx) => {
      if (Array.isArray(b.blockWarnings)) warnings.push(...b.blockWarnings);
      const suffix = blocks.length > 1 ? ` #${bIdx + 1}` : '';
      allOptions.push({
        ...b,
        sheetName: sName,
        blockIndex: bIdx,
        label: `${sName}${suffix} · ${b.vehLabel || b.star}`,
      });
    });
  });

  if (!allOptions.length) {
    throw new HttpError(400, 'Could not find a costing table (Day | Date | Programme | Overnight | Hotel) in this workbook.');
  }

  const firstIsoDate = allOptions[0]?.rows?.find((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date))?.date || addDays(TODAY, 21);

  return {
    title: quoteTitle || 'Imported Excel Quotation',
    travelDate: firstIsoDate,
    sheetNames,
    rawOptions: allOptions,
    sheet: sanitizeSheetForClient({ mode: 'sheet', selectedOpt: 0, options: allOptions }),
    warnings: [...new Set(warnings)],
  };
}

function xmlEsc(s) {
  return String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

export function buildSpreadsheetMlExport(qRow, sheet) {
  const opts = sheet?.options?.length ? sheet.options : [];
  const sheetsXml = opts.map((opt, idx) => {
    const rows = opt.rows || [];
    const dataRowsXml = rows.map((r) => `<Row>
      <Cell><Data ss:Type="String">${xmlEsc(r.day)}</Data></Cell>
      <Cell><Data ss:Type="String">${xmlEsc(r.date)}</Data></Cell>
      <Cell><Data ss:Type="String">${xmlEsc(r.prog)}</Data></Cell>
      <Cell><Data ss:Type="String">${xmlEsc(r.city)}</Data></Cell>
      <Cell><Data ss:Type="String">${xmlEsc(r.hotel)}</Data></Cell>
      <Cell><Data ss:Type="String">${xmlEsc(r.room)}</Data></Cell>
      <Cell><Data ss:Type="Number">${Number(r.tariff || 0)}</Data></Cell>
      <Cell><Data ss:Type="Number">${Number(r.transport || 0)}</Data></Cell>
      <Cell><Data ss:Type="String">${xmlEsc(r.vehicle)}</Data></Cell>
      <Cell><Data ss:Type="String">${xmlEsc(r.meal)}</Data></Cell>
    </Row>`).join('');

    const n = rows.length;
    const sumFormulaG = n ? `=SUM(R[-${n}]C:R[-1]C)` : '=0';
    const sumFormulaH = n ? `=SUM(R[-${n}]C:R[-1]C)` : '=0';

    return `<Worksheet ss:Name="${xmlEsc((opt.label || `Option ${idx + 1}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31))}">
      <Table>
        <Row ss:StyleID="hdr">
          <Cell ss:MergeAcross="9"><Data ss:Type="String">${xmlEsc(qRow.name)} · ${xmlEsc(opt.star)} · ${opt.pax} Adults · ${opt.rooms} Rooms</Data></Cell>
        </Row>
        <Row ss:StyleID="th">
          <Cell><Data ss:Type="String">Day</Data></Cell>
          <Cell><Data ss:Type="String">Date</Data></Cell>
          <Cell><Data ss:Type="String">Programme</Data></Cell>
          <Cell><Data ss:Type="String">Overnight</Data></Cell>
          <Cell><Data ss:Type="String">Hotel</Data></Cell>
          <Cell><Data ss:Type="String">Room Type</Data></Cell>
          <Cell><Data ss:Type="String">Tariff</Data></Cell>
          <Cell><Data ss:Type="String">Transport</Data></Cell>
          <Cell><Data ss:Type="String">Vehicle</Data></Cell>
          <Cell><Data ss:Type="String">Meal Plan</Data></Cell>
        </Row>
        ${dataRowsXml}
        <Row ss:StyleID="sub">
          <Cell ss:Index="7" ss:Formula="${sumFormulaG}"><Data ss:Type="Number">${opt.hotelTotal}</Data></Cell>
          <Cell ss:Formula="${sumFormulaH}"><Data ss:Type="Number">${opt.transportTotal}</Data></Cell>
        </Row>
        <Row ss:StyleID="sum">
          <Cell ss:Index="6"><Data ss:Type="String">Net</Data></Cell>
          <Cell ss:Index="8" ss:Formula="=R[-1]C[-1]+R[-1]C"><Data ss:Type="Number">${opt.netCost}</Data></Cell>
        </Row>
        <Row ss:StyleID="sum">
          <Cell ss:Index="6"><Data ss:Type="String">Margin (%)</Data></Cell>
          <Cell><Data ss:Type="Number">${opt.marginPct}</Data></Cell>
          <Cell ss:Formula="=(R[-1]C*RC[-1])/100"><Data ss:Type="Number">${opt.marginAmount}</Data></Cell>
        </Row>
        <Row ss:StyleID="sum">
          <Cell ss:Index="6"><Data ss:Type="String">GST (${opt.gstMode === 'margin' ? 'on Margin' : 'Gross'})</Data></Cell>
          <Cell><Data ss:Type="Number">${opt.gstPct}</Data></Cell>
          <Cell ss:Formula="${opt.gstMode === 'margin' ? '=(R[-1]C*RC[-1])/100' : '=((R[-2]C+R[-1]C)*RC[-1])/100'}"><Data ss:Type="Number">${opt.gstAmount}</Data></Cell>
        </Row>
        <Row ss:StyleID="tot">
          <Cell ss:Index="6"><Data ss:Type="String">Total</Data></Cell>
          <Cell ss:Index="8" ss:Formula="=R[-3]C+R[-2]C+R[-1]C"><Data ss:Type="Number">${opt.total}</Data></Cell>
        </Row>
        <Row ss:StyleID="sum">
          <Cell ss:Index="6"><Data ss:Type="String">Per Adult</Data></Cell>
          <Cell><Data ss:Type="Number">${opt.pax}</Data></Cell>
          <Cell ss:Formula="=R[-1]C/RC[-1]"><Data ss:Type="Number">${opt.offerPerAdult}</Data></Cell>
        </Row>
      </Table>
    </Worksheet>`;
  }).join('');

  return `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="hdr"><Font ss:Bold="1" ss:Size="12"/></Style>
    <Style ss:ID="th"><Font ss:Bold="1"/><Interior ss:Color="#FFF200" ss:Pattern="Solid"/></Style>
    <Style ss:ID="sub"><Font ss:Bold="1"/><Interior ss:Color="#FFF200" ss:Pattern="Solid"/></Style>
    <Style ss:ID="sum"><Font ss:Bold="1"/><Interior ss:Color="#F8CBAD" ss:Pattern="Solid"/></Style>
    <Style ss:ID="tot"><Font ss:Bold="1"/><Interior ss:Color="#F4B183" ss:Pattern="Solid"/></Style>
  </Styles>
  ${sheetsXml}
</Workbook>`;
}

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQ = false;
  const src = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQ) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQ = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length || row.length) {
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
  }
  return rows.map((cells, idx) => ({ rowNum: idx + 1, cells }));
}

function extractLeadImportRows(db, buf, fileName) {
  const isZip = buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b;
  let grid = [];
  if (isZip || /\.xlsx$/i.test(fileName)) {
    const entries = unzipEntries(buf);
    const sstXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') || '';
    const sst = sstXml ? parseSharedStrings(sstXml) : [];
    const sheetPath = [...entries.keys()]
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
      .sort((a, b) => Number(/\d+/.exec(a)[0]) - Number(/\d+/.exec(b)[0]))[0];
    if (!sheetPath) throw new HttpError(400, 'No worksheet found inside this .xlsx file.');
    grid = parseSheetGrid(entries.get(sheetPath).toString('utf8'), sst);
  } else {
    grid = parseCsvRows(buf.toString('utf8'));
  }

  let hdrIdx = -1;
  let cmap = null;
  for (let i = 0; i < Math.min(grid.length, 15); i++) {
    const cells = grid[i].cells;
    const find = (re) => cells.findIndex((c) => re.test(String(c || '').trim()));
    const nameCol = find(/^(full\s*)?name$|^customer(\s*name)?$|^client(\s*name)?$|^lead(\s*name)?$/i);
    const phoneCol = find(/phone|mobile|whatsapp|contact\s*(no|num|number)?|tel/i);
    if (nameCol >= 0 && phoneCol >= 0) {
      hdrIdx = i;
      cmap = {
        name: nameCol,
        phone: phoneCol,
        email: find(/email|mail/i),
        dest: find(/dest|package|place|trip|tour|circuit/i),
        date: find(/date|travel/i),
        pax: find(/pax|traveller|traveler|person|adult|guest/i),
        budget: find(/budget|amount|price|cost/i),
        source: find(/source|channel|from/i),
        owner: find(/assign|owner|staff/i),
        note: find(/note|remark|comment|msg|message|requirement/i),
      };
      break;
    }
  }
  if (hdrIdx < 0 || !cmap) {
    throw new HttpError(400, 'Could not find "Name" and "Phone / Mobile" columns in this file.');
  }

  const pkgs = db.prepare('SELECT id, name, dest, price FROM packages ORDER BY rowid ASC').all();
  const matchPkg = (txt) => {
    const q = String(txt || '').trim().toLowerCase();
    if (!q) return pkgs[0] || { id: 'P1', name: 'Manali', price: 18500 };
    return (
      pkgs.find((p) => p.id.toLowerCase() === q || p.dest.toLowerCase().includes(q) || q.includes(p.dest.toLowerCase()) || p.name.toLowerCase().includes(q)) ||
      pkgs[0] ||
      { id: 'P1', name: 'Manali', price: 18500 }
    );
  };

  const existingPhones = new Set(
    db
      .prepare("SELECT phone FROM leads WHERE status NOT IN ('Converted', 'Lost')")
      .all()
      .map((l) => normalizePhone(l.phone))
      .filter((p) => p.length >= 10)
  );
  const seenInFile = new Set();
  const rows = [];
  let valid = 0;
  let duplicates = 0;
  let invalid = 0;

  for (let i = hdrIdx + 1; i < grid.length; i++) {
    const cur = grid[i].cells;
    const name = String(cur[cmap.name] || '').trim();
    const phone = String(cur[cmap.phone] || '').trim();
    if (!name && !phone) continue;

    const np = normalizePhone(phone);
    const destTxt = cmap.dest >= 0 ? String(cur[cmap.dest] || '').trim() : '';
    const pkg = matchPkg(destTxt);
    const pax = cmap.pax >= 0 ? Math.max(1, Number(String(cur[cmap.pax] || '').replace(/[^\d]/g, '')) || 2) : 2;
    const rawDate = cmap.date >= 0 ? normalizeDateCell(cur[cmap.date]) : '';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : addDays(TODAY, 30);
    const budget = cmap.budget >= 0 ? Math.max(0, Number(String(cur[cmap.budget] || '').replace(/[^\d]/g, '')) || 0) : pax * pkg.price;
    const source = (cmap.source >= 0 && String(cur[cmap.source] || '').trim()) || 'Excel Import';
    const owner = cmap.owner >= 0 ? String(cur[cmap.owner] || '').trim() : '';
    const email = cmap.email >= 0 ? String(cur[cmap.email] || '').trim() : '';
    const rawNote = cmap.note >= 0 ? String(cur[cmap.note] || '').trim() : '';
    const note = [destTxt ? `Requested: ${destTxt}` : '', rawNote].filter(Boolean).join(' · ') || `Imported from ${fileName}`;

    let status = 'valid';
    if (!name || np.length < 10) {
      status = 'invalid';
      invalid++;
    } else if (existingPhones.has(np)) {
      status = 'duplicate_existing';
      duplicates++;
    } else if (seenInFile.has(np)) {
      status = 'duplicate_in_file';
      duplicates++;
    } else {
      seenInFile.add(np);
      valid++;
    }

    rows.push({
      rowNum: grid[i].rowNum,
      name,
      phone,
      email,
      pkg: pkg.id,
      pkgName: pkg.name,
      destRaw: destTxt || pkg.dest,
      date,
      pax,
      budget: budget || pax * pkg.price,
      source,
      owner,
      note,
      status,
    });
  }

  return {
    fileName,
    rows,
    summary: { total: rows.length, valid, duplicates, invalid },
  };
}

function getUploadDir() {
  const dir = process.env.YATRALANE_UPLOAD_DIR || (process.env.VERCEL ? '/tmp/yatralane-uploads/excel' : path.resolve(process.cwd(), 'uploads/excel'));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function hydrateExcelImportRow(r) {
  return {
    id: r.id,
    fileHash: r.file_hash,
    fileName: r.file_name,
    worksheetCount: r.worksheet_count,
    sheetNames: (() => { try { return JSON.parse(r.sheet_names_json || '[]'); } catch { return []; } })(),
    mapping: (() => { try { return JSON.parse(r.mapping_json || '{}'); } catch { return {}; } })(),
    warnings: (() => { try { return JSON.parse(r.warnings_json || '[]'); } catch { return []; } })(),
    status: r.status,
    importedBy: r.imported_by,
    createdTripId: r.created_trip_id,
    createdQuoteId: r.created_quote_id,
    createdAt: r.created_at,
  };
}

export function registerExcelRoutes(router) {
  router.add(
    'POST',
    '/api/quotations/import-xlsx',
    async (req, res) => {
      const b = await readBody(req);
      const raw = String(b.dataUrl || b.base64 || '').trim();
      if (!raw) throw new HttpError(400, 'Please choose an .xlsx Excel file.');
      const cleanB64 = raw.includes(',') ? raw.split(',')[1] : raw;
      const buf = Buffer.from(cleanB64, 'base64');
      if (!buf.length) throw new HttpError(400, 'Uploaded Excel file is empty.');
      const parsed = parseXlsxWorkbook(buf);
      json(res, 200, {
        title: parsed.title,
        travelDate: parsed.travelDate,
        sheet: parsed.sheet,
        warnings: parsed.warnings,
      });
    },
    { perm: 'quotations' }
  );

  router.add(
    'GET',
    '/api/excel-imports',
    (_req, res) => {
      const db = getDb();
      const rows = db.prepare('SELECT * FROM excel_imports ORDER BY rowid DESC LIMIT 50').all();
      json(res, 200, { imports: rows.map(hydrateExcelImportRow) });
    },
    { perm: 'planner' }
  );

  router.add(
    'POST',
    '/api/excel-imports/preview',
    async (req, res, { user }) => {
      const b = await readBody(req);
      const raw = String(b.dataUrl || b.base64 || '').trim();
      if (!raw) throw new HttpError(400, 'Please choose an .xlsx Excel file.');
      const cleanB64 = raw.includes(',') ? raw.split(',')[1] : raw;
      const buf = Buffer.from(cleanB64, 'base64');
      if (!buf.length) throw new HttpError(400, 'Uploaded Excel file is empty.');

      const fileName = String(b.fileName || 'workbook.xlsx').replace(/[^a-zA-Z0-9._ -]/g, '_');
      const fileHash = crypto.createHash('sha256').update(buf).digest('hex');

      const db = getDb();
      const existingImported = db
        .prepare("SELECT * FROM excel_imports WHERE file_hash = ? AND status = 'Imported' ORDER BY rowid DESC LIMIT 1")
        .get(fileHash);
      if (existingImported && !b.allowDuplicate) {
        throw new HttpError(
          409,
          `This workbook (${fileName}) was already imported as ${existingImported.id} (${existingImported.created_trip_id || 'Trip'}). Pass allowDuplicate to re-import.`
        );
      }

      const parsed = parseXlsxWorkbook(buf);
      const out = withTransaction((tx) => {
        const id = nextTableId(tx, 'excel_imports', 'id', 'EXL-', 1);
        const safePath = path.join(getUploadDir(), `${id}-${fileName}`);
        fs.writeFileSync(safePath, buf);

        const mapping = {
          title: parsed.title,
          travelDate: parsed.travelDate,
          sheet: parsed.sheet,
        };
        tx.prepare(
          `INSERT INTO excel_imports (id, workspace_id, file_hash, file_name, file_path, worksheet_count, sheet_names_json, mapping_json, warnings_json, status, imported_by)
           VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, 'Previewed', ?)`
        ).run(
          id,
          fileHash,
          fileName,
          safePath,
          parsed.sheetNames.length || parsed.sheet.options.length,
          JSON.stringify(parsed.sheetNames || []),
          JSON.stringify(mapping),
          JSON.stringify(parsed.warnings || []),
          user?.n || 'Staff'
        );

        const insRow = tx.prepare(
          `INSERT INTO excel_import_rows (import_id, sheet_name, block_index, row_num, raw_json, mapped_json, status, warnings_text)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        );
        const previewRows = [];
        for (const opt of parsed.rawOptions || []) {
          for (const r of opt.rows || []) {
            const wText = r.tariff === 0 && r.transport === 0 && r.hotel ? 'Zero tariff on hotel row' : '';
            const status = wText ? 'warning' : 'valid';
            insRow.run(id, opt.sheetName || opt.label, opt.blockIndex || 0, Number(r.rowNum || 0), JSON.stringify(r), JSON.stringify(r), status, wText);
            previewRows.push({
              sheetName: opt.sheetName || opt.label,
              blockIndex: opt.blockIndex || 0,
              rowNum: Number(r.rowNum || 0),
              day: r.day,
              date: r.date,
              prog: r.prog,
              city: r.city,
              hotel: r.hotel,
              room: r.room,
              tariff: r.tariff,
              transport: r.transport,
              vehicle: r.vehicle,
              meal: r.meal,
              status,
              warningsText: wText,
            });
          }
        }
        return { id, previewRows };
      });

      const savedRow = db.prepare('SELECT * FROM excel_imports WHERE id = ?').get(out.id);
      json(res, 200, {
        importRecord: hydrateExcelImportRow(savedRow),
        title: parsed.title,
        travelDate: parsed.travelDate,
        sheet: parsed.sheet,
        warnings: parsed.warnings,
        rowsPreview: out.previewRows,
      });
    },
    { perm: 'planner' }
  );

  router.add(
    'POST',
    '/api/excel-imports/:id/confirm',
    async (req, res, { params, user }) => {
      const b = await readBody(req).catch(() => ({}));
      const out = withTransaction((db) => {
        const imp = db.prepare('SELECT * FROM excel_imports WHERE id = ?').get(params.id);
        if (!imp) throw new HttpError(404, 'Excel import staging record not found');
        if (imp.status === 'Imported' && !b.allowDuplicate) {
          throw new HttpError(409, `Import ${imp.id} has already been committed (${imp.created_trip_id}).`);
        }

        const mapping = (() => { try { return JSON.parse(imp.mapping_json || '{}'); } catch { return {}; } })();
        const sheet = mapping.sheet || {};
        const opts = Array.isArray(sheet.options) ? sheet.options : [];
        if (!opts.length) throw new HttpError(400, 'No options found in staged Excel mapping.');

        const custId = b.custId || null;
        const custRow = custId ? db.prepare('SELECT * FROM customers WHERE id = ?').get(custId) : null;
        if (custId && !custRow) {
          throw new HttpError(404, 'Selected customer not found');
        }
        let leadId = b.leadId || null;
        const baseOpt = opts[0];
        const baseRows = Array.isArray(baseOpt.rows) ? baseOpt.rows : [];
        const startDate = String(b.startDate || mapping.travelDate || addDays(TODAY, 21));
        const nights = Math.max(1, baseRows.length > 1 ? baseRows.length - 1 : 1);
        const endDate = addDays(startDate, nights);
        const destination = String(b.destination || baseRows.map((r) => r.city).filter(Boolean).slice(0, 3).join(' · ') || 'Custom Route').trim();
        const title = String(b.title || mapping.title || imp.file_name.replace(/\.xlsx?$/i, '')).trim();
        const pkgIdResolved = b.packageId || db.prepare('SELECT id FROM packages ORDER BY rowid ASC LIMIT 1').get()?.id || 'P1';

        let createdLeadObj = null;
        const leadPhone = String(b.phone || custRow?.phone || '').trim();
        if (b.createLead && !leadId) {
          const np = normalizePhone(leadPhone);
          if (np.length < 10) {
            throw new HttpError(400, 'Enter a 10-digit customer phone number to create a Lead from this Excel.');
          }
          const existingLead = db
            .prepare("SELECT * FROM leads WHERE status NOT IN ('Converted', 'Lost')")
            .all()
            .find((l) => normalizePhone(l.phone) === np);
          if (existingLead) {
            leadId = existingLead.id;
          } else {
            leadId = nextTableId(db, 'leads', 'id', 'L', 1);
            const lName = String(b.leadName || custRow?.name || title).trim();
            const lOwner = String(b.assignedTo || user?.n || 'Kiran');
            const lNote = `Created from Excel ${imp.file_name} (${imp.id})`;
            const lStatus = b.publishQuote ? 'Quotation Sent' : 'New';
            const lBudget = Math.round(computeOptionPricing(baseOpt).total || 0);
            db.prepare(
              `INSERT INTO leads (id, name, phone, email, pkg_id, travel_date, pax, budget, source, owner, status, follow_up, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              leadId,
              lName,
              leadPhone,
              String(custRow?.email || ''),
              pkgIdResolved,
              startDate,
              Math.max(1, Number(baseOpt.pax || 2)),
              lBudget,
              String(b.leadSource || 'Excel Import'),
              lOwner,
              lStatus,
              TODAY,
              TODAY
            );
            db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(leadId, 'Just now', lNote);
            createdLeadObj = {
              id: leadId,
              name: lName,
              phone: leadPhone,
              email: String(custRow?.email || ''),
              pkg: pkgIdResolved,
              date: startDate,
              pax: Math.max(1, Number(baseOpt.pax || 2)),
              budget: lBudget,
              source: String(b.leadSource || 'Excel Import'),
              owner: lOwner,
              status: lStatus,
              follow: TODAY,
              created: TODAY,
              notes: [{ d: 'Just now', t: lNote }],
            };
          }
        }
        const tripId = nextTableId(db, 'trips', 'id', 'TR-', 101);

        db.prepare(
          `INSERT INTO trips (id, workspace_id, cust_id, lead_id, template_pkg_id, title, dest, start_city, start_date, end_date, nights, adults, children, infants, rooms, trip_type, status, created_by, assigned_to, updated_by, internal_notes)
           VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 'Custom', 'Planning', ?, ?, ?, ?)`
        ).run(
          tripId,
          custId,
          leadId,
          b.packageId || null,
          title,
          destination,
          String(b.startCity || ''),
          startDate,
          endDate,
          nights,
          Math.max(1, Number(baseOpt.pax || 2)),
          Math.max(1, Number(baseOpt.rooms || 1)),
          user?.n || 'Staff',
          String(b.assignedTo || user?.n || 'Kiran'),
          user?.n || 'Staff',
          String(b.notes || `Imported from Excel ${imp.file_name} (${imp.id})`)
        );

        const insDay = db.prepare(
          `INSERT INTO trip_days (trip_id, sort_order, day_label, travel_date, programme, start_loc, end_loc, overnight, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        const dayIds = [];
        baseRows.forEach((r, idx) => {
          const dayNum = idx + 1;
          const info = insDay.run(
            tripId,
            idx,
            String(r.day || `Day ${dayNum}`),
            r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : addDays(startDate, idx),
            String(r.prog || `Day ${dayNum}`),
            String(idx > 0 ? (baseRows[idx - 1].city || '') : (b.startCity || '')),
            String(r.city || ''),
            String(r.city || ''),
            String([r.hotel, r.room, r.meal, r.vehicle].filter(Boolean).join(' · '))
          );
          dayIds.push(Number(info.lastInsertRowid));
        });

        const insOpt = db.prepare(
          `INSERT INTO quotation_options (id, workspace_id, trip_id, option_name, star_category, adults, children, infants, rooms, is_selected, pricing_mode, markup_type, markup_val, gst_pct, discount, single_supp, child_rate_pct, infant_fee, extra_room_charge, round_rule, manual_per_adult, base_cost, markup_amt, tax_amt, selling_total, per_adult, per_child, warnings_json)
           VALUES (?, 1, ?, ?, ?, ?, 0, 0, ?, ?, ?, 'pct', ?, ?, 0, 0, 75, 0, 0, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
        );
        const insCost = db.prepare(
          `INSERT INTO trip_cost_items (workspace_id, trip_id, option_id, trip_day_id, category, vendor_id, rate_card_id, item_name, city, spec, meal_plan, calc_mode, qty, units, unit_rate, driver_allowance, toll, parking, extra_charge, override_total, computed_total, notes)
           VALUES (1, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, 'lump_sum', 1, 1, ?, 0, 0, 0, 0, ?, ?, 'Preserved from Excel')`
        );

        opts.forEach((opt, optIdx) => {
          const optId = nextTableId(db, 'quotation_options', 'id', 'OPT-', 1001);
          const pricing = computeOptionPricing(opt);
          const optWarnings = [];
          if (opt.manualPerAdult && Math.abs(opt.manualPerAdult - pricing.rawPerAdult) > 5) {
            optWarnings.push(`Preserved Excel manual Per Adult ₹${opt.manualPerAdult} (exact formula ₹${pricing.rawPerAdult}).`);
          }
          insOpt.run(
            optId,
            tripId,
            String(opt.label || `Option ${optIdx + 1}`),
            String(opt.star || '3 Star'),
            pricing.pax,
            pricing.rooms,
            optIdx === 0 ? 1 : 0,
            pricing.gstMode === 'gross' ? 'gross_gst' : 'margin_gst',
            pricing.marginPct,
            pricing.gstPct,
            String(opt.roundRule || 'exact'),
            opt.manualPerAdult || null,
            pricing.netCost,
            pricing.marginAmount,
            pricing.gstAmount,
            pricing.total,
            pricing.offerPerAdult,
            JSON.stringify(optWarnings)
          );

          (opt.rows || []).forEach((r, rIdx) => {
            const did = dayIds[rIdx] || null;
            if (r.hotel || Number(r.tariff || 0) > 0) {
              const tVal = Math.max(0, Number(r.tariff || 0));
              insCost.run(
                tripId, optId, did, 'hotel',
                r.hotel || `Day ${rIdx + 1} Stay`,
                r.city || '', r.room || opt.star || '', r.meal || '',
                tVal, tVal, tVal
              );
            }
            if (r.vehicle || Number(r.transport || 0) > 0) {
              const trVal = Math.max(0, Number(r.transport || 0));
              insCost.run(
                tripId, optId, did, 'transport',
                r.vehicle || `Day ${rIdx + 1} Transport`,
                r.city || '', r.vehicle || opt.star || '', '',
                trVal, trVal, trVal
              );
            }
          });
        });

        let quoteId = null;
        let quoteObj = null;
        if (b.publishQuote) {
          const trip = hydrateTrip(db, tripId);
          const cust = custId ? db.prepare('SELECT name, phone FROM customers WHERE id = ?').get(custId) : null;
          const lead = leadId ? db.prepare('SELECT name, phone FROM leads WHERE id = ?').get(leadId) : null;
          const pkgId = trip.template_pkg_id || db.prepare('SELECT id FROM packages ORDER BY rowid ASC LIMIT 1').get()?.id || 'P1';
          const qSheet = tripToQuoteSheet(db, tripId);
          const firstOpt = qSheet.options[0];
          quoteId = nextTableId(db, 'quotations', 'id', 'Q-', 2050);
          const qName = cust?.name || lead?.name || title;
          const qPhone = cust?.phone || lead?.phone || '';
          db.prepare(
            `INSERT INTO quotations (id, name, phone, pkg_id, pax, travel_date, add_json, disc, gst, terms, total, status, version, created_at, done, lead_id, sheet_json, trip_id, locked)
             VALUES (?, ?, ?, ?, ?, ?, '{}', 0, ?, ?, ?, 'Draft', 1, ?, 0, ?, ?, ?, 0)`
          ).run(
            quoteId, qName, qPhone, pkgId, firstOpt.pax, trip.start_date,
            firstOpt.gstPct, '30% advance to confirm, balance 7 days before travel.',
            firstOpt.total, TODAY, leadId, JSON.stringify(qSheet), tripId
          );
          quoteObj = {
            id: quoteId, name: qName, phone: qPhone, pkg: pkgId, pax: firstOpt.pax,
            date: trip.start_date, add: {}, disc: 0, gst: firstOpt.gstPct,
            terms: '30% advance to confirm, balance 7 days before travel.',
            total: firstOpt.total, status: 'Draft', v: 1, d: TODAY, done: false,
            lead: leadId, sheet: qSheet, tripId, locked: false,
          };
        }

        db.prepare("UPDATE excel_imports SET status = 'Imported', created_trip_id = ?, created_quote_id = ? WHERE id = ?").run(
          tripId, quoteId, imp.id
        );
        logAudit(db, user?.n || 'Staff', `Imported Excel ${imp.id} into Trip ${tripId}`, imp.file_name);
        logActivity(db, `Excel ${imp.file_name} imported as ${tripId}`, 'upload');

        return {
          trip: hydrateTrip(db, tripId),
          quote: quoteObj,
          lead: createdLeadObj,
          linkedLeadId: leadId,
          importRecord: hydrateExcelImportRow(db.prepare('SELECT * FROM excel_imports WHERE id = ?').get(imp.id)),
        };
      });

      json(res, 201, { ok: true, ...out });
    },
    { perm: 'planner' }
  );

  router.add(
    'POST',
    '/api/leads/import-preview',
    async (req, res) => {
      const b = await readBody(req);
      const raw = String(b.dataUrl || b.base64 || '').trim();
      const csvText = String(b.csvText || '').trim();
      const fileName = String(b.fileName || 'leads.xlsx').trim();
      let buf;
      if (raw) {
        const cleanB64 = raw.includes(',') ? raw.split(',')[1] : raw;
        buf = Buffer.from(cleanB64, 'base64');
      } else if (csvText) {
        buf = Buffer.from(csvText, 'utf8');
      } else {
        throw new HttpError(400, 'Please choose an .xlsx or .csv file containing leads.');
      }
      if (!buf.length) throw new HttpError(400, 'Uploaded file is empty.');

      const db = getDb();
      const parsed = extractLeadImportRows(db, buf, fileName);
      json(res, 200, parsed);
    },
    { perm: 'leads' }
  );

  router.add(
    'POST',
    '/api/leads/import-confirm',
    async (req, res, { user }) => {
      const b = await readBody(req);
      const inputRows = Array.isArray(b.rows) ? b.rows : [];
      if (!inputRows.length) throw new HttpError(400, 'No lead rows to import.');
      const generateQuotes = !!b.generateQuotes && hasPermission(user, 'quotations');

      const out = withTransaction((db) => {
        const pkgs = db.prepare('SELECT id, price, name FROM packages ORDER BY rowid ASC').all();
        const pkgMap = new Map(pkgs.map((p) => [p.id, p]));
        const fallbackPkg = pkgs[0] || { id: 'P1', price: 15000, name: 'Standard Tour' };

        const existingPhones = new Set(
          db
            .prepare("SELECT phone FROM leads WHERE status NOT IN ('Converted', 'Lost')")
            .all()
            .map((r) => normalizePhone(r.phone))
            .filter((p) => p.length >= 10)
        );

        const createdLeads = [];
        const createdQuotes = [];
        let skipped = 0;

        for (const r of inputRows) {
          const name = String(r.name || '').trim();
          const phone = String(r.phone || '').trim();
          const np = normalizePhone(phone);
          if (!name || np.length < 10 || existingPhones.has(np)) {
            skipped++;
            continue;
          }
          existingPhones.add(np);

          const p = pkgMap.get(String(r.pkg || '')) || fallbackPkg;
          const pax = Math.max(1, Number(r.pax) || 2);
          const budget = Math.max(0, Number(r.budget) || p.price * pax);
          const date = String(r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : addDays(TODAY, 30));
          const source = String(r.source || 'Excel Import').trim();
          const owner = String(b.assignOwner || r.owner || user?.n || 'Kiran').trim();
          const email = String(r.email || '').trim();
          const note = String(r.note || `Imported from Excel (${p.name})`).trim();
          const status = generateQuotes ? 'Quotation Sent' : 'New';

          const lid = nextTableId(db, 'leads', 'id', 'L', 1);
          db.prepare(
            `INSERT INTO leads (id, name, phone, email, pkg_id, travel_date, pax, budget, source, owner, status, follow_up, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(lid, name, phone, email, p.id, date, pax, budget, source, owner, status, TODAY, TODAY);
          db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(lid, 'Just now', note);

          const leadObj = {
            id: lid,
            name,
            phone,
            email,
            pkg: p.id,
            date,
            pax,
            budget,
            source,
            owner,
            status,
            follow: TODAY,
            created: TODAY,
            notes: [{ d: 'Just now', t: note }],
          };

          if (generateQuotes) {
            const qid = nextTableId(db, 'quotations', 'id', 'Q-', 2050);
            const gst = 5;
            const total = Math.round(p.price * pax * (1 + gst / 100));
            const terms = '30% advance to confirm, balance 7 days before travel.';
            db.prepare(
              `INSERT INTO quotations (id, name, phone, pkg_id, pax, travel_date, add_json, disc, gst, terms, total, status, version, created_at, done, lead_id, locked)
               VALUES (?, ?, ?, ?, ?, ?, '{}', 0, ?, ?, ?, 'Draft', 1, ?, 0, ?, 0)`
            ).run(qid, name, phone, p.id, pax, date, gst, terms, total, TODAY, lid);
            db.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)').run(
              lid,
              'Just now',
              `Draft Quotation ${qid} auto-generated from Excel`
            );
            leadObj.notes.push({ d: 'Just now', t: `Draft Quotation ${qid} auto-generated from Excel` });
            createdQuotes.push({
              id: qid,
              name,
              phone,
              pkg: p.id,
              pax,
              date,
              add: {},
              disc: 0,
              gst,
              terms,
              total,
              status: 'Draft',
              v: 1,
              d: TODAY,
              done: false,
              lead: lid,
              locked: false,
              sheet: { mode: 'package', selectedOpt: 0, options: [] },
            });
          }

          createdLeads.push(leadObj);
        }

        if (createdLeads.length) {
          logAudit(
            db,
            user?.n || 'Staff',
            `Imported ${createdLeads.length} leads from Excel`,
            generateQuotes ? `With ${createdQuotes.length} draft quotes` : `${skipped} skipped`
          );
          logActivity(db, `Imported ${createdLeads.length} leads from Excel`, 'upload');
        }

        return { createdLeads, createdQuotes, skipped };
      });

      json(res, 201, out);
    },
    { perm: 'leads' }
  );

  router.add(
    'GET',
    '/api/excel-imports/:id/file',
    (_req, res, { params }) => {
      const db = getDb();
      const imp = db.prepare('SELECT file_name, file_path FROM excel_imports WHERE id = ?').get(params.id);
      if (!imp) throw new HttpError(404, 'Excel import record not found');
      if (!imp.file_path || !fs.existsSync(imp.file_path)) {
        throw new HttpError(404, 'Original Excel file attachment is not available on disk');
      }
      const buf = fs.readFileSync(imp.file_path);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${imp.file_name}"`,
        'Cache-Control': 'no-store',
      });
      res.end(buf);
    },
    { perm: 'planner' }
  );
}
