// Writes a small .xlsx file in the browser: sheets of text and numbers, with a header row that stays
// in place and can be filtered. Text is always written as text, so an OPT # keeps its zeros and
// nothing in a document can become a formula.

/** The looks a cell can have. The order is the style number in styles.xml. */
const STYLES = ['text', 'header', 'money', 'strong', 'strongMoney', 'changed', 'changedMoney', 'muted', 'mutedMoney']
export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PACKAGE_RELATIONS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const MAX_CELL_TEXT = 32_767

const font = (inner = '') => `<font>${inner}<sz val="11"/><name val="Calibri"/></font>`
const fill = (color) => `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/><bgColor indexed="64"/></patternFill></fill>`
// numFmt 164 is the money format; text wraps and everything starts at the top of its row.
const format = (fontId, fillId, money) =>
  `<xf numFmtId="${money ? 164 : 0}" fontId="${fontId}" fillId="${fillId}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top"${money ? '' : ' wrapText="1"'}/></xf>`

const STYLES_XML = `${HEAD}<styleSheet xmlns="${MAIN}">`
  + '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00;[Red]\\-#,##0.00"/></numFmts>'
  + `<fonts count="4">${font()}${font('<b/>')}<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><sz val="11"/><color rgb="FF7F7F7F"/><name val="Calibri"/></font></fonts>`
  + `<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fill('FF1F3A5F')}${fill('FFE8EDF3')}${fill('FFFFF2CC')}</fills>`
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + `<cellXfs count="${STYLES.length}">${[
    format(0, 0), format(2, 2), format(0, 0, true), format(1, 3), format(1, 3, true),
    format(0, 4), format(0, 4, true), format(3, 0), format(3, 0, true),
  ].join('')}</cellXfs>`
  + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'

function escapeXml(value) {
  return String(value)
    // Characters XML does not allow make Excel refuse the whole file.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function columnLetter(index) {
  let name = ''
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name
  }
  return name
}

/** A cell is a text, a number, null, or { value, style }. */
function cellXml(cell, ref, fallback) {
  const { value, style = fallback } = cell !== null && typeof cell === 'object' ? cell : { value: cell }
  const look = Math.max(0, STYLES.indexOf(style))
  if (value === null || value === undefined || value === '') return look === 0 ? '' : `<c r="${ref}" s="${look}"/>`
  if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}" s="${look}"><v>${value}</v></c>`
  return `<c r="${ref}" s="${look}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value).slice(0, MAX_CELL_TEXT))}</t></is></c>`
}

function sheetXml({ columns, rows, frozenColumns = 0 }) {
  const all = [columns.map((column) => ({ value: column.label, style: 'header' })), ...rows]
  const last = `${columnLetter(columns.length - 1)}${all.length}`
  const corner = `${columnLetter(frozenColumns)}2`
  return `${HEAD}<worksheet xmlns="${MAIN}"><dimension ref="A1:${last}"/>`
    + '<sheetViews><sheetView workbookViewId="0">'
    + `<pane${frozenColumns ? ` xSplit="${frozenColumns}"` : ''} ySplit="1" topLeftCell="${corner}" activePane="${frozenColumns ? 'bottomRight' : 'bottomLeft'}" state="frozen"/>`
    + '</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>'
    + `<cols>${columns.map((column, index) => `<col min="${index + 1}" max="${index + 1}" width="${column.width ?? 14}" customWidth="1"/>`).join('')}</cols>`
    + `<sheetData>${all.map((cells, row) => `<row r="${row + 1}">${cells.map((cell, at) => cellXml(cell, `${columnLetter(at)}${row + 1}`, 'text')).join('')}</row>`).join('')}</sheetData>`
    + `<autoFilter ref="A1:${last}"/></worksheet>`
}

/** Excel does not take these characters in a sheet name, nor more than 31. */
const sheetName = (name) => String(name).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31)

// --- Zip -----------------------------------------------------------------------------------------

const CRC = new Uint32Array(256).map((_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

function record(size, fields) {
  const bytes = new Uint8Array(size)
  const view = new DataView(bytes.buffer)
  for (const [at, value, length] of fields) {
    if (length === 4) view.setUint32(at, value, true)
    else view.setUint16(at, value, true)
  }
  return bytes
}

async function zip(files) {
  const encoder = new TextEncoder()
  const parts = []
  const directory = []
  let offset = 0
  const DATE = 0x21 // 1980-01-01, the first date a zip can have
  for (const [name, text] of files) {
    const path = encoder.encode(name)
    const raw = encoder.encode(text)
    const data = await deflate(raw)
    const crc = crc32(raw)
    const local = record(30, [
      [0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 8, 2], [12, DATE, 2],
      [14, crc, 4], [18, data.length, 4], [22, raw.length, 4], [26, path.length, 2],
    ])
    directory.push(record(46, [
      [0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 8, 2], [14, DATE, 2],
      [16, crc, 4], [20, data.length, 4], [24, raw.length, 4], [28, path.length, 2], [42, offset, 4],
    ]), path)
    parts.push(local, path, data)
    offset += local.length + path.length + data.length
  }
  const size = directory.reduce((total, part) => total + part.length, 0)
  const end = record(22, [
    [0, 0x06054b50, 4], [8, files.length, 2], [10, files.length, 2], [12, size, 4], [16, offset, 4],
  ])
  return new Blob([...parts, ...directory, end], { type: XLSX_TYPE })
}

/**
 * The file, as a Blob. sheets: [{ name, columns: [{ label, width }], rows: [[cell]], frozenColumns }].
 */
export function writeXlsx(sheets) {
  const names = sheets.map((sheet) => sheetName(sheet.name))
  const filters = sheets.map((sheet, index) =>
    `<definedName name="_xlnm._FilterDatabase" localSheetId="${index}" hidden="1">'${escapeXml(names[index].replace(/'/g, "''"))}'!$A$1:$${columnLetter(sheet.columns.length - 1)}$${sheet.rows.length + 1}</definedName>`)
  return zip([
    ['[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `${HEAD}<Relationships xmlns="${PACKAGE_RELATIONS}"><Relationship Id="rId1" Type="${RELATIONS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${RELATIONS}"><sheets>${names.map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets><definedNames>${filters.join('')}</definedNames></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${HEAD}<Relationships xmlns="${PACKAGE_RELATIONS}">${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="${RELATIONS}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${RELATIONS}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', STYLES_XML],
    ...sheets.map((sheet, index) => [`xl/worksheets/sheet${index + 1}.xml`, sheetXml(sheet)]),
  ])
}
