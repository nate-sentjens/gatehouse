import { describe, expect, it } from "vitest";
import { detectImageType } from "./images.js";

describe("detectImageType (R136)", () => {
  it("detects PNG and JPEG from their signatures", () => {
    expect(
      detectImageType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])),
    ).toBe("image/png");
    expect(detectImageType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
  });

  it("rejects text, GIF, SVG, empty and truncated signatures", () => {
    for (const s of ["hello", "GIF89a", "<svg/>", ""]) {
      expect(detectImageType(new TextEncoder().encode(s))).toBeNull();
    }
    expect(detectImageType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(detectImageType(Uint8Array.from([0xff, 0xd8]))).toBeNull();
  });
});
