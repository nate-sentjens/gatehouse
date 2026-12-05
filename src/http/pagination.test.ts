import { describe, expect, it } from "vitest";
import { AppError } from "./errors.js";
import { decodeCursor, encodeCursor, parsePageParams, toPage } from "./pagination.js";

const key = Buffer.from("unit-test-key");

function expect400(fn: () => unknown) {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).status).toBe(400);
    expect((err as AppError).code).toBe("validation_error");
    return;
  }
  throw new Error("expected a 400");
}

describe("pagination", () => {
  it("R14: limit defaults to 50 and clamps to 100", () => {
    expect(parsePageParams({}, "s", key)).toEqual({ limit: 50, afterSeq: 0 });
    expect(parsePageParams({ limit: "100" }, "s", key).limit).toBe(100);
    expect(parsePageParams({ limit: "500" }, "s", key).limit).toBe(100);
    expect(parsePageParams({ limit: "1" }, "s", key).limit).toBe(1);
  });

  it("R16: limit under 1 or not an integer is 400", () => {
    expect400(() => parsePageParams({ limit: "0" }, "s", key));
    expect400(() => parsePageParams({ limit: "-3" }, "s", key));
    expect400(() => parsePageParams({ limit: "abc" }, "s", key));
    expect400(() => parsePageParams({ limit: "1.5" }, "s", key));
  });

  it("R16: cursors round-trip within their scope only", () => {
    const c = encodeCursor(42, "org-events:a", key);
    expect(decodeCursor(c, "org-events:a", key)).toBe(42);
    expect400(() => decodeCursor(c, "org-events:b", key));
    expect400(() => decodeCursor(c, "org-events:a", Buffer.from("other-key")));
  });

  it("R16: a cursor the server didn't issue is 400", () => {
    expect400(() => parsePageParams({ cursor: "garbage" }, "s", key));
    expect400(() => parsePageParams({ cursor: "" }, "s", key));
    const forged = Buffer.from(JSON.stringify({ s: "s", q: 1 })).toString("base64url") + ".AAAA";
    expect400(() => parsePageParams({ cursor: forged }, "s", key));
  });

  it("R14: toPage trims the probe row and sets next_cursor", () => {
    const rows = [{ seq: 1 }, { seq: 2 }, { seq: 3 }];
    const page = toPage(rows, { limit: 2, afterSeq: 0 }, "s", key, (r) => r.seq);
    expect(page.items).toEqual([1, 2]);
    expect(page.next_cursor).not.toBeNull();
    expect(decodeCursor(page.next_cursor as string, "s", key)).toBe(2);
    const last = toPage([{ seq: 3 }], { limit: 2, afterSeq: 2 }, "s", key, (r) => r.seq);
    expect(last).toEqual({ items: [3], next_cursor: null });
  });
});
