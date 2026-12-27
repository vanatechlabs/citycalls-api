// Shared by every entity in the export registry (src/modules/import-export) —
// deliberately generic rather than hand-flattened per entity: nested arrays
// (Customer.addresses, Lead.notes, etc.) round-trip as compact JSON in a
// single cell rather than being exploded into per-field columns. Documented
// trade-off, matching this project's pattern of pragmatic scope decisions
// (docs/15-excel-import-export-specification.md doesn't specify a flattening
// convention for nested arrays) — a spreadsheet consumer gets every field,
// just not always in a fully "flat" shape for nested collections.
export function getPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc === null || acc === undefined || typeof acc !== 'object') return undefined;
    return (acc as Record<string, unknown>)[key];
  }, obj);
}

function flattenValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    if (value.every((v) => typeof v !== 'object' || v === null)) {
      return value.map((v) => flattenValue(v)).join('; ');
    }
    return JSON.stringify(value);
  }
  if (typeof value === 'object') {
    // Mongoose ObjectId and similar wrapper types stringify meaningfully via toString().
    const asString = (value as { toString?: () => string }).toString?.();
    if (asString && asString !== '[object Object]') return asString;
    return JSON.stringify(value);
  }
  return String(value);
}

export function toRows(docs: Record<string, unknown>[], columns: string[]): string[][] {
  return docs.map((doc) => columns.map((col) => flattenValue(getPath(doc, col))));
}

function escapeCsvCell(cell: string): string {
  if (/[",\n\r]/.test(cell)) {
    return `"${cell.replace(/"/g, '""')}"`;
  }
  return cell;
}

export function buildCsv(header: string[], rows: string[][]): string {
  const lines = [header, ...rows].map((row) => row.map(escapeCsvCell).join(','));
  return lines.join('\r\n');
}

// Import is CSV only, parsed by hand here: "parse a file some logged-in user
// uploaded" is the riskiest place to run a spreadsheet library. Excel files
// are only ever written (lib/xlsxBuilder.ts), from our own data.
function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells;
}

// Splits on real record boundaries (newlines outside a quoted field) rather
// than a naive buffer.split('\n'), since a quoted cell may itself contain
// embedded newlines (RFC 4180).
function splitCsvRecords(text: string): string[] {
  const records: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') inQuotes = !inQuotes;
    if ((char === '\n' || char === '\r') && !inQuotes) {
      if (current.length > 0) records.push(current);
      current = '';
      if (char === '\r' && text[i + 1] === '\n') i++;
    } else {
      current += char;
    }
  }
  if (current.length > 0) records.push(current);
  return records;
}

export function parseCsv(buffer: Buffer): { header: string[]; rows: string[][] } {
  const text = buffer.toString('utf-8');
  const records = splitCsvRecords(text);
  const [headerLine, ...rowLines] = records;
  const header = (headerLine ? parseCsvLine(headerLine) : []).map((h) => h.trim());
  const rows = rowLines.map((line) => parseCsvLine(line));
  return { header, rows };
}
