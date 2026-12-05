/**
 * F13 CSV helpers (R129–R135). RFC 4180: comma-separated, `"` quoting with
 * `""` escapes, CRLF or LF line ends. Parsing never throws on content; it
 * returns null only when a quoted field is never closed.
 */
export function parseCsv(text: string): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let sawAny = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    sawAny = true;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      sawAny = false;
    } else cell += c;
  }
  if (quoted) return null;
  if (sawAny) {
    row.push(cell);
    rows.push(row);
  }
  // Blank lines (a single empty cell) are not rows.
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

/**
 * R135 (SPEC §4 "CSV export escaping"): a cell starting with `=`, `+`, `-`,
 * `@`, tab or CR is prefixed with `'` so spreadsheets treat it as text; then
 * RFC 4180 quoting when the cell holds a comma, quote, CR or LF.
 */
export function csvCell(value: string | null | undefined): string {
  let v = value ?? "";
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function csvLine(cells: (string | null | undefined)[]): string {
  return cells.map(csvCell).join(",") + "\r\n";
}
