import zlib from 'node:zlib';
import { addDays, HttpError, json, readBody, TODAY } from '../helpers.js';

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
    const cRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cm;
    while ((cm = cRe.exec(rm[2]))) {
      const attrs = cm[1];
      const inner = cm[2];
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
  return s;
}

function extractBlocksFromRows(sheetName, gridRows) {
  const blocks = [];
  let title = '';
  let defaultMeta = { star: /4\s*star/i.test(sheetName) ? '4 Star' : /5\s*star/i.test(sheetName) ? '5 Star' : '3 Star', pax: 2, rooms: 1 };

  for (let i = 0; i < gridRows.length; i++) {
    const row = gridRows[i];
    const lineTxt = row.cells.filter(Boolean).join(' · ');
    if (i <= 2 && lineTxt && !/^(day|date|programme)/i.test(row.cells[0] || '')) {
      if (!title && lineTxt.length > 4) title = lineTxt;
    }
    const starM = /(\d\s*star)/i.exec(lineTxt);
    if (starM) defaultMeta.star = starM[1].replace(/\s+/g, ' ').replace(/s/i, 'S');
    const paxM = /(\d+)\s*(?:pax|adults?)/i.exec(lineTxt);
    if (paxM) defaultMeta.pax = Number(paxM[1]);
    const rmM = /(\d+)\s*rooms?/i.exec(lineTxt);
    if (rmM) defaultMeta.rooms = Number(rmM[1]);

    const c0 = (row.cells[0] || '').toLowerCase();
    const c2 = (row.cells[2] || '').toLowerCase();
    if (c0 === 'day' && (c2.includes('program') || (row.cells[4] || '').toLowerCase().includes('hotel'))) {
      const blockRows = [];
      let marginPct = 15;
      let gstPct = 18;
      let pax = defaultMeta.pax;
      let rooms = defaultMeta.rooms;
      let star = defaultMeta.star;
      let manualPerAdult = null;
      let j = i + 1;

      while (j < gridRows.length) {
        const cur = gridRows[j].cells;
        const first = (cur[0] || '').trim();
        const joined = cur.filter(Boolean).join(' ');
        if (/^day$/i.test(first)) break;
        if (/\d+\s*(pax|adults?|rooms?)/i.test(joined) && blockRows.length > 0 && !/margin|gst|net|total|per/i.test(joined)) {
          break;
        }
        if (/^day[\s-]*\d+/i.test(first)) {
          blockRows.push({
            day: first.replace(/\s+/g, ' '),
            date: normalizeDateCell(cur[1]),
            prog: cur[2] || '',
            city: cur[3] || '',
            hotel: cur[4] || '',
            room: cur[5] || '',
            tariff: Number(String(cur[6] || '0').replace(/[^\d.]/g, '')) || 0,
            transport: Number(String(cur[7] || '0').replace(/[^\d.]/g, '')) || 0,
            vehicle: cur[8] || '',
            meal: cur[9] || '',
          });
        } else {
          const fTxt = cur.join(' ').toLowerCase();
          if (fTxt.includes('margin')) {
            const mp = Number(cur[6] || cur[5] || 0);
            if (mp > 0 && mp <= 100) marginPct = mp;
          } else if (fTxt.includes('gst')) {
            const gp = Number(cur[6] || cur[5] || 0);
            if (gp > 0 && gp <= 100) gstPct = gp;
          } else if (fTxt.includes('per adult') || fTxt.includes('per person')) {
            const px = Number(cur[6] || cur[5] || 0);
            if (px > 0) pax = px;
            const ov = Number(String(cur[8] || '').replace(/[^\d.]/g, ''));
            if (ov > 0) manualPerAdult = ov;
          }
        }
        j++;
      }

      if (blockRows.length) {
        const veh = blockRows.find((r) => r.vehicle)?.vehicle || 'Custom';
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
        };
        blocks.push({ ...opt, ...computeOptionPricing(opt) });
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
      const suffix = blocks.length > 1 ? ` #${bIdx + 1}` : '';
      allOptions.push({ ...b, label: `${sName}${suffix} · ${b.rows.find((r) => r.vehicle)?.vehicle || b.star}` });
    });
  });

  if (!allOptions.length) {
    throw new HttpError(400, 'Could not find a costing table (Day | Date | Programme | Overnight | Hotel) in this workbook.');
  }

  const firstIsoDate = allOptions[0]?.rows?.find((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date))?.date || addDays(TODAY, 21);

  return {
    title: quoteTitle || 'Imported Excel Quotation',
    travelDate: firstIsoDate,
    sheet: sanitizeSheetForClient({ mode: 'sheet', selectedOpt: 0, options: allOptions }),
    warnings,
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
      json(res, 200, parsed);
    },
    { perm: 'quotations' }
  );
}
