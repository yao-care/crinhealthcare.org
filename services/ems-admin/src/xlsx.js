// 最小 xlsx 讀寫：只用 Node 內建 zlib，不引入第三方套件。
//
// 為什麼不用 exceljs/SheetJS：
//   1. 本服務握有 repo 推送金鑰，相依套件愈少愈好（供應鏈面積）。
//   2. 匯出是要交給能源署／台電的報告書，格式必須與原範本「逐格相同」——
//      公式、資料驗證、合併儲存格、列印範圍、樣式都要原封不動。
//      函式庫是「重新產生」活頁簿，一定會掉東西；這裡改成「對原範本做外科手術」：
//      只換掉指定儲存格的值，其餘位元組原樣搬過去，從根本上不可能掉格式。
import { inflateRawSync, deflateRawSync } from 'node:zlib';

// ── CRC32（zip 需要，Node 沒有內建）──
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// ── ZIP 讀取 ──
// 從尾端找 EOCD，走中央目錄取得每個檔案；解壓時以「本地檔頭自己的」名稱/額外欄位長度為準
// （中央目錄與本地檔頭的 extra 長度常常不同，用錯會偏移幾個位元組讀出亂碼）。
export function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 65558; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip（找不到 EOCD）');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);

  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('中央目錄項目簽章錯誤');
    const method = buf.readUInt16LE(off + 10);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');

    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const compSize = buf.readUInt32LE(off + 20);
    const raw = buf.subarray(dataStart, dataStart + compSize);
    files.set(name, method === 0 ? Buffer.from(raw) : inflateRawSync(raw));

    off += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

// ── ZIP 寫出 ──
export function zip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const deflated = deflateRawSync(content, { level: 9 });
    // 壓不小就存原樣（小檔常見）
    const useStore = deflated.length >= content.length;
    const data = useStore ? content : deflated;
    const method = useStore ? 0 : 8;
    const crc = crc32(content);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);            // version needed
    local.writeUInt16LE(0x0800, 6);        // 檔名為 UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, data);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(content.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.size, 8);
  eocd.writeUInt16LE(files.size, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

// ── XML 小工具 ──
const ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
// Excel 的儲存格換行在 XML 裡是 CRLF；統一正規化成 \n，下游（表單、JSON、比對）才不會
// 因為看不見的 \r 而出現「值明明一樣卻判定為已修改」。
const unesc = (s) => s.replace(/&(amp|lt|gt|quot|apos);/g, (m) => ENT[m]).replace(/\r\n/g, '\n');
export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

// A1 → { col, row }（col 為 1-based）
export function parseRef(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!m) throw new Error(`不合法的儲存格位址：${ref}`);
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col, row: Number(m[2]) };
}

export function toRef(col, row) {
  let s = '';
  for (let c = col; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s;
  return s + row;
}

// ── 樣式：儲存格 s="N" → cellXfs[N] → fillId → 填滿色 ──
// 這份問卷把「填寫／下拉／自動帶出」編碼在底色上（每張表 A4/A5/A6 是圖例），
// 所以欄位型別要靠這個判定。回傳的色鍵只求「同色得同鍵」，不求還原真實 RGB。
function readStyles(files) {
  const xml = files.get('xl/styles.xml')?.toString('utf8');
  if (!xml) return { fillOfXf: [] };

  const fills = [];
  const fillsBlock = /<fills\b[^>]*>([\s\S]*?)<\/fills>/.exec(xml)?.[1] ?? '';
  for (const f of fillsBlock.matchAll(/<fill>([\s\S]*?)<\/fill>/g)) {
    const pat = /<patternFill\b([^>]*)(?:\/>|>([\s\S]*?)<\/patternFill>)/.exec(f[1]);
    if (!pat || !/patternType="solid"/.test(pat[1])) { fills.push(null); continue; }
    const fg = /<fgColor\b([^>]*)\/>/.exec(pat[2] ?? '')?.[1] ?? '';
    const rgb = /rgb="([^"]+)"/.exec(fg)?.[1];
    const theme = /theme="(\d+)"/.exec(fg)?.[1];
    const tint = /tint="([^"]+)"/.exec(fg)?.[1];
    fills.push(rgb ? `rgb:${rgb}` : theme ? `theme:${theme}/${Number(tint ?? 0).toFixed(3)}` : null);
  }

  const fillOfXf = [];
  const xfBlock = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? '';
  for (const xf of xfBlock.matchAll(/<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g)) {
    const id = Number(/fillId="(\d+)"/.exec(xf[1])?.[1] ?? 0);
    fillOfXf.push(fills[id] ?? null);
  }
  return { fillOfXf };
}

// ── 活頁簿讀取 ──
// 回傳 { sheets: Map<工作表名, { path, cells, formulas, fills }> }
// 值一律以字串回傳（電號、統編這種前導零不能被數字化吃掉）。
export function readWorkbook(buf) {
  const files = unzip(buf);
  const { fillOfXf } = readStyles(files);
  const wbXml = files.get('xl/workbook.xml')?.toString('utf8') ?? '';
  const relsXml = files.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';

  const rels = new Map();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*\/>/g)) {
    const id = /Id="([^"]+)"/.exec(m[0])?.[1];
    const target = /Target="([^"]+)"/.exec(m[0])?.[1];
    if (id && target) rels.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target}`);
  }

  // sharedStrings：<si> 內可能有多個 <t>（含格式的字串會被切段），要全部串起來
  const ss = [];
  const ssXml = files.get('xl/sharedStrings.xml')?.toString('utf8');
  if (ssXml) {
    for (const si of ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      let s = '';
      for (const t of si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) s += unesc(t[1]);
      ss.push(s);
    }
  }

  const sheets = new Map();
  for (const m of wbXml.matchAll(/<sheet\b[^>]*\/>/g)) {
    const name = unesc(/name="([^"]*)"/.exec(m[0])?.[1] ?? '');
    const rid = /r:id="([^"]+)"/.exec(m[0])?.[1];
    const path = rels.get(rid);
    if (!path || !files.has(path)) continue;

    const xml = files.get(path).toString('utf8');
    const cells = new Map();
    const formulas = new Set();
    const fills = new Map();
    for (const c of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1], body = c[2] ?? '';
      const ref = /r="([A-Z]+\d+)"/.exec(attrs)?.[1];
      if (!ref) continue;
      // 記下公式格：這些是「自動帶出」欄位，匯入不得寫入、表單不得當輸入框
      if (/<f[\s>/]/.test(body)) formulas.add(ref);
      const s = /s="(\d+)"/.exec(attrs)?.[1];
      if (s !== undefined && fillOfXf[Number(s)]) fills.set(ref, fillOfXf[Number(s)]);
      const type = /t="([^"]+)"/.exec(attrs)?.[1];
      if (type === 'inlineStr') {
        let s = '';
        for (const t of body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) s += unesc(t[1]);
        if (s !== '') cells.set(ref, s);
        continue;
      }
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      if (v === undefined) continue;
      cells.set(ref, type === 's' ? (ss[Number(v)] ?? '') : unesc(v));
    }
    sheets.set(name, { path, cells, formulas, fills });
  }
  return { files, sheets };
}

// ── 把值寫回「原範本」的指定儲存格 ──
// patches: Map<工作表名, Map<A1, 值>>。值為 number → 寫成數值格；string → 寫成 inlineStr；'' → 清空。
//
// ⚠️ 數值一定要寫成數值格，不能圖方便全寫 inlineStr：
//    表P 的合計欄是 =SUM(I8:L8)／=MAX(D8:G8)，文字在 SUM 裡會被當 0，
//    整份交差報表的月合計、年合計會全部變空（踩過一次，靠 SUM 迴歸測試擋住）。
// 用 inlineStr 而非 sharedStrings 是刻意的：不必動 sharedStrings 的索引與 count，
// 那個動了極容易讓 Excel 判定檔案毀損。
// 有公式的格（<f>）一律跳過——那些是「自動帶出」欄位，值該由 Excel 自己算。
export function patchWorkbook(buf, patches) {
  const { files, sheets } = readWorkbook(buf);
  const out = new Map(files);
  const skippedFormula = [];

  for (const [sheetName, cellMap] of patches) {
    const sheet = sheets.get(sheetName);
    if (!sheet) throw new Error(`範本裡沒有工作表：${sheetName}`);
    let xml = out.get(sheet.path).toString('utf8');

    for (const [ref, given] of cellMap) {
      // { v, like }：like＝新增的格子沿用哪一格的樣式（原本就存在的格子保留自己的樣式）
      const like = given && typeof given === 'object' ? given.like : null; const value = given && typeof given === 'object' ? given.v : given;
      const { row } = parseRef(ref);
      const cellRe = new RegExp(`<c\\b([^>]*?r="${ref}"[^>]*?)(?:/>|>([\\s\\S]*?)</c>)`);
      const hit = cellRe.exec(xml);

      if (hit && /<f[\s>]/.test(hit[2] ?? '')) { skippedFormula.push(`${sheetName}!${ref}`); continue; }

      const style = !hit && like ? /\bs="(\d+)"/.exec(new RegExp(`<c\\b[^>]*?r="${like}"[^>]*>`).exec(xml)?.[0] ?? '')?.[1] : null;
      const attrs = (hit?.[1] ?? ` r="${ref}"${style ? ` s="${style}"` : ''}`).replace(/\s*t="[^"]*"/, '');
      const cell =
        value === '' || value === null || value === undefined
          ? `<c${attrs}/>`
          : typeof value === 'number'
            ? `<c${attrs}><v>${value}</v></c>`
            : `<c${attrs} t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;

      if (hit) { xml = xml.slice(0, hit.index) + cell + xml.slice(hit.index + hit[0].length); continue; }

      // 該格原本不存在 → 插進所屬列（列不存在就整列補上，並維持列號遞增）
      const rowRe = new RegExp(`<row\\b([^>]*?r="${row}"[^>]*?)(?:/>|>([\\s\\S]*?)</row>)`);
      const rowHit = rowRe.exec(xml);
      if (rowHit) {
        const inner = (rowHit[2] ?? '') + cell;
        const sorted = [...inner.matchAll(/<c\b[^>]*?r="([A-Z]+\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)]
          .sort((a, b) => parseRef(a[1]).col - parseRef(b[1]).col)
          .map((x) => x[0]).join('');
        const rebuilt = `<row${rowHit[1]}>${sorted}</row>`;
        xml = xml.slice(0, rowHit.index) + rebuilt + xml.slice(rowHit.index + rowHit[0].length);
      } else {
        const newRow = `<row r="${row}">${cell}</row>`;
        const rows = [...xml.matchAll(/<row\b[^>]*?r="(\d+)"/g)];
        const after = rows.find((r) => Number(r[1]) > row);
        if (after) xml = xml.slice(0, after.index) + newRow + xml.slice(after.index);
        else xml = xml.replace('</sheetData>', `${newRow}</sheetData>`);
      }
    }
    out.set(sheet.path, Buffer.from(xml, 'utf8'));
  }
  return { buffer: zip(out), skippedFormula };
}

// ── 從零產生活頁簿（申報表產出用；沒有原範本可套時）──
// sheets: [{ name, rows: [[cell, …], …], cols?: [寬度], merges?: ['A1:H1'] }]
//   cell：null／undefined／'' → 空格；number → 數值格；string → inlineStr；
//         { v, s } → 指定樣式 s：'title'（粗體大字）／'head'（表頭：粗體、底色、框線、換行）／'note'（換行）／'cell'（框線）
//                    ／'num'（框線＋千分位）／'bold'（框線＋粗體）／'boldnum'（框線＋粗體＋千分位）
//         { f, s } → 公式格（不含等號；開檔時由 Excel 重算）
// 選用：sh.images [{ col, row（0 起算）, data: PNG／JPEG Buffer, ext: 'png'|'jpeg', w, h（像素）}] 圖片浮在格子上；sh.heights { 列號(1 起算): 點 }
// 樣式只做這幾種：產出是對照稿與佐證彙整，不追求還原原表外觀。
const STYLE_IDX = { cell: 1, head: 2, title: 3, note: 4, num: 5, bold: 6, boldnum: 7 };
const STYLES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  + '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.####"/></numFmts>'
  + '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts>'
  + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
  + '<fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/><bgColor indexed="64"/></patternFill></fill></fills>'
  + '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>'
  + '<border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="8">'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"><alignment vertical="top" wrapText="1"/></xf>'
  + '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>'
  + '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
  + '<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"><alignment vertical="top"/></xf>'
  + '<xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
  + '<xf numFmtId="164" fontId="1" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"><alignment vertical="top"/></xf>'
  + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

// 工作表名稱：Excel 限 31 字、不得含 : \ / ? * [ ]，且不可重複
function sheetName(name, used) {
  let n = String(name).replace(/[:\\/?*[\]]/g, '_').slice(0, 31) || 'Sheet';
  let i = 2;
  while (used.has(n)) n = `${String(name).slice(0, 28)}_${i++}`;
  used.add(n);
  return n;
}

function cellXml(ref, cell) {
  const isObj = cell !== null && typeof cell === 'object';
  const v = isObj ? cell.v : cell;
  const s = isObj && STYLE_IDX[cell.s] ? ` s="${STYLE_IDX[cell.s]}"` : '';
  if (isObj && cell.f) return `<c r="${ref}"${s}><f>${esc(String(cell.f).replace(/^=/, ''))}</f></c>`;
  if (v === null || v === undefined || v === '') return s ? `<c r="${ref}"${s}/>` : '';
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${s}><v>${v}</v></c>`;
  if (typeof v === 'boolean') return `<c r="${ref}"${s} t="inlineStr"><is><t>${v ? '是' : '否'}</t></is></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
}

export function buildWorkbook(sheets) {
  const files = new Map();
  const used = new Set();
  const names = sheets.map((sh) => sheetName(sh.name, used));
  let hasFormula = false; let media = 0; const drawings = []; const exts = new Set();
  sheets.forEach((sh, i) => {
    const rowsXml = (sh.rows || []).map((row, r) => {
      const cells = (row || []).map((c, ci) => { if (c && typeof c === 'object' && c.f) hasFormula = true; return cellXml(toRef(ci + 1, r + 1), c); }).join('');
      const ht = sh.heights?.[r + 1];
      return cells || ht ? `<row r="${r + 1}"${ht ? ` ht="${ht}" customHeight="1"` : ''}>${cells}</row>` : '';
    }).join('');
    const cols = sh.cols?.length
      ? `<cols>${sh.cols.map((w, ci) => `<col min="${ci + 1}" max="${ci + 1}" width="${Number(w) || 12}" customWidth="1"/>`).join('')}</cols>` : '';
    const merges = sh.merges?.length ? `<mergeCells count="${sh.merges.length}">${sh.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '';
    let drawing = '';
    if (sh.images?.length) {
      const d = drawings.length + 1; drawings.push(d);
      const EMU = 9525; // 1 像素
      const anchors = sh.images.map((im, k) => {
        const n = ++media; const ext = im.ext === 'jpeg' ? 'jpeg' : 'png'; exts.add(ext); files.set(`xl/media/image${n}.${ext}`, im.data); im._file = `image${n}.${ext}`;
        return `<xdr:oneCellAnchor><xdr:from><xdr:col>${im.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${im.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>`
          + `<xdr:ext cx="${Math.round(im.w * EMU)}" cy="${Math.round(im.h * EMU)}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${k + 2}" name="${esc(im.name || `佐證 ${k + 1}`)}" descr="${esc(im.descr || im.name || '佐證')}"/>`
          + '<xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>'
          + `<xdr:blipFill><a:blip r:embed="rId${k + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>`
          + `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round(im.w * EMU)}" cy="${Math.round(im.h * EMU)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln w="9525"><a:solidFill><a:srgbClr val="999999"/></a:solidFill></a:ln></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`;
      });
      files.set(`xl/drawings/drawing${d}.xml`, Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        + anchors.join('') + '</xdr:wsDr>', 'utf8'));
      files.set(`xl/drawings/_rels/drawing${d}.xml.rels`, Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + sh.images.map((im, k) => `<Relationship Id="rId${k + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${im._file}"/>`).join('')
        + '</Relationships>', 'utf8'));
      files.set(`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${d}.xml"/></Relationships>`, 'utf8'));
      drawing = '<drawing r:id="rId1"/>';
    }
    // 列印：print＝{ landscape, titleRows（每頁重複的表頭列數）, freeze（凍結列數）}；一律縮成一頁寬
    const pr = sh.print || null;
    const sheetPr = pr ? '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' : '';
    const views = pr?.freeze ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${pr.freeze}" topLeftCell="A${pr.freeze + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : '';
    const page = pr ? '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.6" header="0.3" footer="0.3"/>'
      + `<pageSetup paperSize="9" orientation="${pr.landscape ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/>`
      + '<headerFooter><oddFooter>&amp;C第 &amp;P 頁，共 &amp;N 頁</oddFooter></headerFooter>' : '';
    files.set(`xl/worksheets/sheet${i + 1}.xml`, Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${sheetPr}${views}${cols}<sheetData>${rowsXml}</sheetData>${merges}${page}${drawing}</worksheet>`, 'utf8'));
  });
  files.set('xl/workbook.xml', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
    + names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')
    + '</sheets>'
    + (sheets.some((sh) => sh.print?.titleRows) ? `<definedNames>${sheets.map((sh, i) => (sh.print?.titleRows
      ? `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${esc(names[i].replace(/'/g, "''"))}'!$1:$${sh.print.titleRows}</definedName>` : '')).join('')}</definedNames>` : '')
    + `${hasFormula ? '<calcPr calcId="191029" fullCalcOnLoad="1"/>' : ''}</workbook>`, 'utf8'));
  files.set('xl/_rels/workbook.xml.rels', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
    + `<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
    + '</Relationships>', 'utf8'));
  files.set('xl/styles.xml', Buffer.from(STYLES_XML, 'utf8'));
  files.set('_rels/.rels', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>', 'utf8'));
  files.set('[Content_Types].xml', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + [...exts].map((e) => `<Default Extension="${e}" ContentType="image/${e}"/>`).join('')
    + drawings.map((d) => `<Override PartName="/xl/drawings/drawing${d}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`).join('')
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + '</Types>', 'utf8'));
  // [Content_Types].xml 習慣放第一個（部分讀取器只認這個順序）
  const ordered = new Map([['[Content_Types].xml', files.get('[Content_Types].xml')], ...[...files].filter(([k]) => k !== '[Content_Types].xml')]);
  return { buffer: zip(ordered), names };
}

// ── 合併兩本活頁簿：把 b 裡 a 沒有的工作表（連同格式、共用字串、圖片、列印範圍）接到 a 後面 ──
// 院方把一份收集表拆成 A、B 檔（檔案太大），匯出時要合回一本。
export function mergeWorkbooks(aBuf, bBuf) {
  const A = unzip(aBuf); const B = unzip(bBuf);
  const txt = (F, p) => F.get(p)?.toString('utf8') ?? '';
  const attr = (s, n) => new RegExp(`\\b${n}="([^"]*)"`).exec(s)?.[1];
  const relsOf = (xml) => [...xml.matchAll(/<Relationship\b[^>]*\/>/g)].map((m) => ({ raw: m[0], id: attr(m[0], 'Id'), type: attr(m[0], 'Type'), target: attr(m[0], 'Target') }));
  const resolve = (base, t) => { if (t.startsWith('/')) return t.slice(1); const parts = base.split('/').slice(0, -1); for (const seg of t.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg); } return parts.join('/'); };
  const relsPath = (p) => { const i = p.lastIndexOf('/'); return `${p.slice(0, i)}/_rels/${p.slice(i + 1)}.rels`; };
  // 前綴每次合併都要不同：已經合併過一次的檔再接第三本時，用同一個 b_ 會蓋掉先前接進來的工作表
  let px = 'b_'; for (let k = 2; [...A.keys()].some((p) => p.split('/').pop().startsWith(px)); k++) px = `b${k}_`;
  const renamed = (p) => { const i = p.lastIndexOf('/'); return `${p.slice(0, i)}/${px}${p.slice(i + 1)}`; };

  // 1. 樣式：字型／填滿／框線整批接在後面，數字格式重編 id，cellXfs 改寫參照後接上
  let aSt = txt(A, 'xl/styles.xml'); const bSt = txt(B, 'xl/styles.xml');
  const section = (xml, tag) => new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`).exec(xml);
  const items = (inner, tag) => (inner ? [...inner.matchAll(new RegExp(`<${tag}\\b[^>]*/>|<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>`, 'g'))].map((m) => m[0]) : []);
  const appendTo = (xml, tag, child, add) => {
    const sec = section(xml, tag);
    if (!sec) return xml;
    const n = items(sec[1], child).length + add.length;
    return xml.replace(sec[0], sec[0].replace(new RegExp(`</${tag}>$`), `${add.join('')}</${tag}>`).replace(/\bcount="\d+"/, `count="${n}"`));
  };
  const off = {};
  for (const [tag, child] of [['fonts', 'font'], ['fills', 'fill'], ['borders', 'border']]) {
    off[child] = items(section(aSt, tag)?.[1], child).length;
    aSt = appendTo(aSt, tag, child, items(section(bSt, tag)?.[1], child));
  }
  const aFmts = items(section(aSt, 'numFmts')?.[1], 'numFmt').map((x) => ({ id: Number(attr(x, 'numFmtId')), code: attr(x, 'formatCode') }));
  let nextFmt = Math.max(163, ...aFmts.map((f) => f.id)) + 1;
  const fmtMap = new Map(); const newFmts = [];
  for (const x of items(section(bSt, 'numFmts')?.[1], 'numFmt')) {
    const id = Number(attr(x, 'numFmtId')); const code = attr(x, 'formatCode');
    const same = aFmts.find((f) => f.code === code);
    if (same) fmtMap.set(id, same.id);
    else { fmtMap.set(id, nextFmt); newFmts.push(x.replace(/numFmtId="\d+"/, `numFmtId="${nextFmt}"`)); aFmts.push({ id: nextFmt, code }); nextFmt++; }
  }
  if (newFmts.length) aSt = section(aSt, 'numFmts') ? appendTo(aSt, 'numFmts', 'numFmt', newFmts) : aSt.replace(/(<styleSheet\b[^>]*>)/, `$1<numFmts count="${newFmts.length}">${newFmts.join('')}</numFmts>`);
  const xfOff = items(section(aSt, 'cellXfs')?.[1], 'xf').length;
  const bXfs = items(section(bSt, 'cellXfs')?.[1], 'xf').map((x) => x.replace(/^<xf\b[^>]*>|^<xf\b[^>]*\/>/, (head) => head
    .replace(/\bnumFmtId="(\d+)"/, (_, n) => `numFmtId="${fmtMap.get(Number(n)) ?? n}"`)
    .replace(/\bfontId="(\d+)"/, (_, n) => `fontId="${Number(n) + off.font}"`)
    .replace(/\bfillId="(\d+)"/, (_, n) => `fillId="${Number(n) + off.fill}"`)
    .replace(/\bborderId="(\d+)"/, (_, n) => `borderId="${Number(n) + off.border}"`)
    .replace(/\bxfId="\d+"/, 'xfId="0"')));
  aSt = appendTo(aSt, 'cellXfs', 'xf', bXfs);
  A.set('xl/styles.xml', Buffer.from(aSt, 'utf8'));

  // 2. 共用字串：b 的字串接在 a 後面，b 工作表裡的索引加位移
  let aSs = txt(A, 'xl/sharedStrings.xml'); const bSi = [...txt(B, 'xl/sharedStrings.xml').matchAll(/<si\b[^>]*>[\s\S]*?<\/si>|<si\/>/g)].map((m) => m[0]);
  const ssOff = [...aSs.matchAll(/<si\b[^>]*>[\s\S]*?<\/si>|<si\/>/g)].length;
  if (bSi.length) {
    aSs = aSs.replace('</sst>', `${bSi.join('')}</sst>`).replace(/\buniqueCount="\d+"/, `uniqueCount="${ssOff + bSi.length}"`);
    A.set('xl/sharedStrings.xml', Buffer.from(aSs, 'utf8'));
  }

  // 3. 工作表與其附屬檔（繪圖、圖片）搬過來，檔名前加 b_ 免得撞名
  let aWb = txt(A, 'xl/workbook.xml'); let aRels = txt(A, 'xl/_rels/workbook.xml.rels'); let aCt = txt(A, '[Content_Types].xml');
  const bWb = txt(B, 'xl/workbook.xml'); const bCt = txt(B, '[Content_Types].xml');
  const bWbRels = relsOf(txt(B, 'xl/_rels/workbook.xml.rels'));
  const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const aNames = new Set([...aWb.matchAll(/<sheet\b[^>]*\/>/g)].map((m) => unesc(attr(m[0], 'name'))));
  let aCount = aNames.size;
  let sheetId = Math.max(0, ...[...aWb.matchAll(/<sheet\b[^>]*\/>/g)].map((m) => Number(attr(m[0], 'sheetId')))) + 1;
  const ctOf = (path) => new RegExp(`<Override\\b[^>]*PartName="/${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*/>`).exec(bCt)?.[0];
  const copied = new Set();
  const copyPart = (path) => {
    const to = renamed(path);
    if (copied.has(path)) return to;
    copied.add(path);
    let data = B.get(path); if (!data) return to;
    const ov = ctOf(path);
    if (ov) aCt = aCt.replace('</Types>', `${ov.replace(/PartName="[^"]*"/, `PartName="/${to}"`)}</Types>`);
    const rp = relsPath(path);
    if (B.has(rp)) {
      let rx = txt(B, rp);
      for (const r of relsOf(rx)) {
        if (/TargetMode="External"/.test(r.raw) || !r.target) continue;
        const dep = resolve(path, r.target);
        const depTo = copyPart(dep);
        const rel = r.target.startsWith('/') ? `/${depTo}` : r.target.replace(/[^/]+$/, depTo.split('/').pop());
        rx = rx.replace(r.raw, r.raw.replace(/Target="[^"]*"/, `Target="${rel}"`));
      }
      A.set(relsPath(to), Buffer.from(rx, 'utf8'));
    }
    if (/^xl\/worksheets\/[^/]+\.xml$/.test(path)) {
      let x = data.toString('utf8');
      x = x.replace(/(<c\b[^>]*?\bs=")(\d+)"/g, (_, h, n) => `${h}${Number(n) + xfOff}"`)
        .replace(/(<row\b[^>]*?\bs=")(\d+)"/g, (_, h, n) => `${h}${Number(n) + xfOff}"`)
        .replace(/(<col\b[^>]*?\bstyle=")(\d+)"/g, (_, h, n) => `${h}${Number(n) + xfOff}"`)
        .replace(/(<c\b[^>]*\bt="s"[^>]*>)<v>(\d+)<\/v>/g, (_, h, n) => `${h}<v>${Number(n) + ssOff}</v>`)
        .replace(/\btabSelected="1"/g, 'tabSelected="0"');
      data = Buffer.from(x, 'utf8');
    }
    A.set(to, data);
    return to;
  };
  const bSheets = [...bWb.matchAll(/<sheet\b[^>]*\/>/g)].map((m) => m[0]);
  const idxMap = new Map(); let ridN = 1;
  bSheets.forEach((s, i) => {
    const name = unesc(attr(s, 'name'));
    if (aNames.has(name)) return;
    const rel = bWbRels.find((r) => r.id === attr(s, 'r:id')); if (!rel) return;
    const to = copyPart(resolve('xl/workbook.xml', rel.target));
    while (aRels.includes(`Id="rIdB${ridN}"`)) ridN++;
    const rid = `rIdB${ridN++}`;
    aRels = aRels.replace('</Relationships>', `<Relationship Id="${rid}" Type="${rel.type}" Target="${to.replace(/^xl\//, '')}"/></Relationships>`);
    aWb = aWb.replace('</sheets>', `<sheet name="${attr(s, 'name')}" sheetId="${sheetId++}" r:id="${rid}"/></sheets>`);
    idxMap.set(i, aCount++); aNames.add(name);
  });
  // 副檔名預設型態（jpeg、png…）
  for (const m of bCt.matchAll(/<Default\b[^>]*\/>/g)) { const ext = attr(m[0], 'Extension'); if (ext && !new RegExp(`Extension="${ext}"`, 'i').test(aCt)) aCt = aCt.replace(/(<Types\b[^>]*>)/, `$1${m[0]}`); }
  // 列印範圍等有 localSheetId 的名稱跟著搬
  const names = [...bWb.matchAll(/<definedName\b[^>]*localSheetId="(\d+)"[^>]*>[\s\S]*?<\/definedName>/g)].filter((m) => idxMap.has(Number(m[1])))
    .map((m) => m[0].replace(/localSheetId="\d+"/, `localSheetId="${idxMap.get(Number(m[1]))}"`));
  if (names.length) aWb = /<definedNames>/.test(aWb) ? aWb.replace('</definedNames>', `${names.join('')}</definedNames>`) : aWb.replace('</sheets>', `</sheets><definedNames>${names.join('')}</definedNames>`);
  // 計算鏈拿掉，開檔整本重算
  if (A.has('xl/calcChain.xml')) {
    A.delete('xl/calcChain.xml');
    aRels = aRels.replace(/<Relationship\b[^>]*calcChain[^>]*\/>/, '');
    aCt = aCt.replace(/<Override\b[^>]*calcChain[^>]*\/>/, '');
  }
  aWb = /<calcPr\b/.test(aWb) ? aWb.replace(/<calcPr\b(?![^>]*fullCalcOnLoad)/, '<calcPr fullCalcOnLoad="1"') : aWb.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
  A.set('xl/workbook.xml', Buffer.from(aWb, 'utf8'));
  A.set('xl/_rels/workbook.xml.rels', Buffer.from(aRels, 'utf8'));
  A.set('[Content_Types].xml', Buffer.from(aCt, 'utf8'));
  return zip(A);
}

// ── 修剪活頁簿：只留指定的工作表（keep 為 null 全留），images=false 時拿掉內嵌圖片 ──
// 用在收集表匯出：總表要跟原檔欄位一樣但不帶佐證圖片；保管者只拿自己負責項目的頁籤。
export function pruneWorkbook(buf, { keep = null, images = true } = {}) {
  const F = unzip(buf);
  const txt = (p) => F.get(p)?.toString('utf8') ?? '';
  const attr = (s, n) => new RegExp(`\\b${n}="([^"]*)"`).exec(s)?.[1];
  const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const relsPath = (p) => { const i = p.lastIndexOf('/'); return `${p.slice(0, i)}/_rels/${p.slice(i + 1)}.rels`; };
  const resolve = (base, t) => { if (t.startsWith('/')) return t.slice(1); const parts = base.split('/').slice(0, -1); for (const seg of t.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg); } return parts.join('/'); };
  let wb = txt('xl/workbook.xml'); let rels = txt('xl/_rels/workbook.xml.rels'); let ct = txt('[Content_Types].xml');
  const relOf = (id) => [...rels.matchAll(/<Relationship\b[^>]*\/>/g)].map((m) => m[0]).find((r) => attr(r, 'Id') === id);
  const dropPart = (p) => { F.delete(p); F.delete(relsPath(p)); ct = ct.replace(new RegExp(`<Override\\b[^>]*PartName="/${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*/>`), ''); };
  const sheets = [...wb.matchAll(/<sheet\b[^>]*\/>/g)].map((m) => m[0]);
  const idx = new Map(); let n = 0;
  const kept = [];
  sheets.forEach((s, i) => {
    const name = unesc(attr(s, 'name'));
    const rel = relOf(attr(s, 'r:id'));
    const path = rel && resolve('xl/workbook.xml', attr(rel, 'Target'));
    if (keep && !keep.has(name)) {
      wb = wb.replace(s, ''); if (rel) { rels = rels.replace(rel, ''); dropPart(path); }
      return;
    }
    idx.set(i, n++); kept.push(path);
  });
  if (!kept.length) throw new Error('沒有可匯出的工作表');
  // 列印範圍等：被拿掉的工作表那幾個名稱一起拿掉，其餘重排 localSheetId
  wb = wb.replace(/<definedName\b[^>]*>[\s\S]*?<\/definedName>/g, (d) => {
    const l = attr(d, 'localSheetId');
    if (l != null) return idx.has(Number(l)) ? d.replace(/localSheetId="\d+"/, `localSheetId="${idx.get(Number(l))}"`) : '';
    return d;
  }).replace(/<definedNames>\s*<\/definedNames>/, '');
  wb = wb.replace(/\bactiveTab="\d+"/, 'activeTab="0"').replace(/\bfirstSheet="\d+"/, 'firstSheet="0"');
  kept.forEach((p, i) => {
    if (!p || !F.has(p)) return;
    let x = F.get(p).toString('utf8').replace(/\btabSelected="1"/g, '');
    if (i === 0) x = x.replace(/<sheetView\b/, '<sheetView tabSelected="1"');
    if (!images) {
      const rp = relsPath(p);
      if (F.has(rp)) {
        let rx = F.get(rp).toString('utf8');
        for (const m of [...rx.matchAll(/<Relationship\b[^>]*\/>/g)]) {
          if (!/\/drawing$/.test(attr(m[0], 'Type') || '')) continue;
          const id = attr(m[0], 'Id');
          x = x.replace(new RegExp(`<drawing\\b[^>]*r:id="${id}"[^>]*/>`), '');
          rx = rx.replace(m[0], '');
        }
        if (!/<Relationship\b/.test(rx)) F.delete(rp); else F.set(rp, Buffer.from(rx, 'utf8'));
      }
    }
    F.set(p, Buffer.from(x, 'utf8'));
  });
  // 沒有工作表再用到的繪圖與圖片清掉
  const used = new Set();
  const walk = (p) => { const rp = relsPath(p); if (!F.has(rp)) return; for (const m of F.get(rp).toString('utf8').matchAll(/<Relationship\b[^>]*\/>/g)) { if (/TargetMode="External"/.test(m[0])) continue; const t = resolve(p, attr(m[0], 'Target')); if (!used.has(t)) { used.add(t); walk(t); } } };
  for (const p of kept) if (p) walk(p);
  for (const p of [...F.keys()]) if (/^xl\/(drawings|media)\/[^/]+$/.test(p) && !used.has(p)) dropPart(p);
  if (F.has('xl/calcChain.xml')) { dropPart('xl/calcChain.xml'); rels = rels.replace(/<Relationship\b[^>]*calcChain[^>]*\/>/, ''); }
  // 文件屬性裡的工作表清單會跟實際對不上，拿掉（Excel 開檔會自己重建）
  if (F.has('docProps/app.xml')) F.set('docProps/app.xml', Buffer.from(txt('docProps/app.xml').replace(/<HeadingPairs>[\s\S]*?<\/HeadingPairs>/, '').replace(/<TitlesOfParts>[\s\S]*?<\/TitlesOfParts>/, ''), 'utf8'));
  F.set('xl/workbook.xml', Buffer.from(wb, 'utf8'));
  F.set('xl/_rels/workbook.xml.rels', Buffer.from(rels, 'utf8'));
  F.set('[Content_Types].xml', Buffer.from(ct, 'utf8'));
  return zip(F);
}
