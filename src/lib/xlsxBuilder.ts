import ExcelJS from 'exceljs';

// One look for every Excel file the API hands out: a navy title band, a line
// with what's inside, a green header row that stays on screen while
// scrolling, striped rows, coloured status cells, filters and print setup.
// The admin panel builds its own files the same way (admin-panel
// src/lib/excel.ts) — keep the two in step.
const NAVY = 'FF233D4D';
const GREEN = 'FF3E8914';
const TINT = 'FFEAF4E2';
const STRIPE = 'FFF6FAF2';
const LINE = 'FFD5DEE3';
const INK = 'FF1F2937';
const FONT = 'Calibri';

export type XlsxCell = string | number | Date | null | undefined;

export interface XlsxColumn {
  header: string;
  /** Characters; left out = fitted to the content. */
  width?: number;
  align?: 'left' | 'center' | 'right';
  /** Long text: wraps onto more lines instead of running off. */
  wrap?: boolean;
  /** Pills: cell text → [background, text] as RRGGBB. */
  colors?: Record<string, [string, string]>;
}

export interface XlsxOptions {
  title: string;
  /** Second line, e.g. the filters used. */
  subtitle?: string;
  sheetName?: string;
}

const IST_OFFSET_MS = 330 * 60 * 1000;

/** Excel dates have no timezone: shift so the cell reads as India time. */
export function indiaExcelDate(value?: Date | string | null): Date | null {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : new Date(time + IST_OFFSET_MS);
}

const MIN_WIDTH = 9;
const MAX_WIDTH = 46;
const ROW_HEIGHT = 19;

function cellLength(value: XlsxCell) {
  if (value === null || value === undefined) return 0;
  if (value instanceof Date) return 20;
  return Math.max(...String(value).split('\n').map((line) => line.length));
}

// A cell can hold 32,767 characters at most.
const fit = (value: XlsxCell) => (typeof value === 'string' && value.length > 32_000 ? `${value.slice(0, 32_000)}…` : value ?? null);

export async function buildXlsx(columns: (string | XlsxColumn)[], rows: XlsxCell[][], options: XlsxOptions): Promise<Buffer> {
  const cols = columns.map((column) => (typeof column === 'string' ? { header: column } : column) as XlsxColumn);
  const count = Math.max(cols.length, 1);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'CityCalls';
  workbook.created = new Date();
  const HEADER_ROW = 3;
  const sheet = workbook.addWorksheet((options.sheetName ?? options.title).replace(/[\\/*?:[\]]/g, ' ').slice(0, 31), {
    properties: { tabColor: { argb: GREEN }, defaultRowHeight: ROW_HEIGHT },
    views: [{ state: 'frozen', ySplit: HEADER_ROW, showGridLines: false }],
    pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `${HEADER_ROW}:${HEADER_ROW}`, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.5, header: 0.2, footer: 0.2 } },
    headerFooter: { oddFooter: '&LCityCalls&RPage &P of &N' },
  });

  const widths = cols.map((column, i) => {
    const longest = rows.reduce((max, row) => Math.max(max, cellLength(row[i])), 0);
    return column.width ?? Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, column.header.length + 5, longest + 3));
  });
  widths.forEach((width, i) => { sheet.getColumn(i + 1).width = width; });

  // Title + info. The bands run the full width; the text sits in the first
  // cell unmerged, so sorting and column resizing keep working.
  const title = sheet.getRow(1);
  title.height = 30;
  title.getCell(1).value = `CityCalls  |  ${options.title}`;
  const info = sheet.getRow(2);
  info.height = 20;
  const generated = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }).format(new Date());
  info.getCell(1).value = [`${rows.length} record${rows.length === 1 ? '' : 's'}`, options.subtitle, `Exported ${generated}`].filter(Boolean).join('   •   ');
  for (let i = 1; i <= count; i++) {
    title.getCell(i).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    title.getCell(i).font = { name: FONT, size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
    title.getCell(i).alignment = { vertical: 'middle' };
    info.getCell(i).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TINT } };
    info.getCell(i).font = { name: FONT, size: 10, italic: true, color: { argb: NAVY } };
    info.getCell(i).alignment = { vertical: 'middle' };
  }

  const line = { style: 'thin' as const, color: { argb: LINE } };
  const header = sheet.getRow(HEADER_ROW);
  header.height = 25;
  cols.forEach((column, i) => {
    const cell = header.getCell(i + 1);
    cell.value = column.header;
    cell.font = { name: FONT, size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN } };
    cell.alignment = { vertical: 'middle', horizontal: column.align ?? 'left', wrapText: false };
    cell.border = { top: line, left: line, right: line, bottom: { style: 'medium', color: { argb: NAVY } } };
  });

  rows.forEach((values, r) => {
    const row = sheet.getRow(HEADER_ROW + 1 + r);
    let lines = 1;
    cols.forEach((column, i) => {
      const cell = row.getCell(i + 1);
      const value = fit(values[i]);
      cell.value = value;
      if (value instanceof Date) cell.numFmt = 'dd mmm yyyy, hh:mm AM/PM';
      const pill = typeof value === 'string' ? column.colors?.[value] : undefined;
      cell.font = { name: FONT, size: 10.5, bold: Boolean(pill), color: { argb: pill ? `FF${pill[1]}` : INK } };
      if (pill || r % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: pill ? `FF${pill[0]}` : STRIPE } };
      cell.alignment = { vertical: 'middle', horizontal: column.align ?? (typeof value === 'number' ? 'right' : 'left'), wrapText: Boolean(column.wrap) };
      cell.border = { top: line, left: line, right: line, bottom: line };
      if (column.wrap && typeof value === 'string') {
        lines = Math.max(lines, value.split('\n').reduce((sum, part) => sum + Math.max(1, Math.ceil(part.length / (widths[i] - 2))), 0));
      }
    });
    row.height = lines === 1 ? ROW_HEIGHT : Math.min(150, lines * 14.5 + 6);
  });

  if (cols.length) sheet.autoFilter = { from: { row: HEADER_ROW, column: 1 }, to: { row: HEADER_ROW + Math.max(rows.length, 1), column: cols.length } };
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
