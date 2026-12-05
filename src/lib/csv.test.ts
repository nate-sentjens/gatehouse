import { describe, expect, it } from "vitest";
import { csvCell, csvLine, parseCsv } from "./csv.js";

describe("parseCsv", () => {
  it("parses quoted fields, escaped quotes, CRLF and LF, and skips blank lines", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n\nlast,\n')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"'],
      ["last", ""],
    ]);
  });

  it("keeps a final line without a newline, and quoted newlines", () => {
    expect(parseCsv('h\n"multi\nline"')).toEqual([["h"], ["multi\nline"]]);
  });

  it("returns null for an unterminated quote", () => {
    expect(parseCsv('a\n"open')).toBeNull();
  });
});

describe("csvCell (R135)", () => {
  it("neutralises formula starts", () => {
    for (const s of ["=1+1", "+cmd", "-2+3", "@SUM(1)", "\tx", "\rx"]) {
      expect(csvCell(s).replace(/^"/, "")).toMatch(/^'/);
    }
  });

  it("quotes commas, quotes and newlines; leaves plain text alone", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell(null)).toBe("");
    expect(csvLine(["a", "b,c"])).toBe('a,"b,c"\r\n');
  });
});
