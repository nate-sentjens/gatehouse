// F14: event cover images (R136–R139). Written from SPEC.md only.
import { describe, expect, it } from "vitest";
import { expectError, get } from "./lib/client";
import { expectStatus, getRaw, JPEG_MIN, newEvent, orgWithRoles, PNG_1PX, publishedEvent, upload } from "./fixtures";

const coverPath = (orgId: string, eventId: string) => `/api/orgs/${orgId}/events/${eventId}/cover`;

describe("F14 cover images", () => {
  it("R139: cover_url is null before any upload", async () => {
    const { event } = await publishedEvent();
    expect(event.cover_url).toBeNull();
    const pub = await get(`/api/events/${event.id}`);
    expect(pub.body.event.cover_url).toBeNull();
  });

  it("R136/R138/R139: PNG upload → 200 {cover_url}; GET serves the same bytes as image/png", async () => {
    const { staff, org, event } = await publishedEvent();
    const res = await upload("PUT", coverPath(org.id, event.id), staff.token, {
      bytes: PNG_1PX,
      filename: "cover.png",
      type: "image/png",
    });
    expectStatus(res, 200);
    expect(res.body.cover_url).toBeTypeOf("string");
    const pub = await get(`/api/events/${event.id}`);
    expect(pub.body.event.cover_url).toBe(res.body.cover_url);

    const img = await getRaw(`/api/events/${event.id}/cover`);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toMatch(/^image\/png/);
    expect(Buffer.from(img.bytes).equals(Buffer.from(PNG_1PX))).toBe(true);
  });

  it("R136: type is detected from contents — PNG bytes named .txt with text/plain are accepted", async () => {
    const { owner, org, event } = await publishedEvent();
    const res = await upload("PUT", coverPath(org.id, event.id), owner.token, {
      bytes: PNG_1PX,
      filename: "notes.txt",
      type: "text/plain",
    });
    expectStatus(res, 200);
    const img = await getRaw(`/api/events/${event.id}/cover`);
    expect(img.headers.get("content-type")).toMatch(/^image\/png/);
  });

  it("R136: non-image bytes named .png with image/png → 400 unsupported_media_type", async () => {
    const { owner, org, event } = await publishedEvent();
    for (const bytes of ["just some text, not an image", "GIF89a\x01\x00\x01\x00", "<svg xmlns='http://www.w3.org/2000/svg'/>"]) {
      expectError(
        await upload("PUT", coverPath(org.id, event.id), owner.token, { bytes, filename: "x.png", type: "image/png" }),
        400,
        "unsupported_media_type",
      );
    }
    const pub = await get(`/api/events/${event.id}`);
    expect(pub.body.event.cover_url).toBeNull();
  });

  it("R137: a file over 5,242,880 bytes → 413 payload_too_large", async () => {
    const { owner, org, event } = await publishedEvent();
    const big = new Uint8Array(5_242_881);
    big.set(PNG_1PX.subarray(0, 16));
    const res = await upload("PUT", coverPath(org.id, event.id), owner.token, {
      bytes: big,
      filename: "big.png",
      type: "image/png",
    });
    expectError(res, 413, "payload_too_large");
    const pub = await get(`/api/events/${event.id}`);
    expect(pub.body.event.cover_url).toBeNull();
  });

  it("R138: a new upload replaces the old one (JPEG served as image/jpeg)", async () => {
    const { owner, org, event } = await publishedEvent();
    expectStatus(
      await upload("PUT", coverPath(org.id, event.id), owner.token, { bytes: PNG_1PX, filename: "a.png", type: "image/png" }),
      200,
    );
    expectStatus(
      await upload("PUT", coverPath(org.id, event.id), owner.token, { bytes: JPEG_MIN, filename: "b.jpg", type: "image/jpeg" }),
      200,
    );
    const img = await getRaw(`/api/events/${event.id}/cover`);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toMatch(/^image\/jpeg/);
    expect(Buffer.from(img.bytes).equals(Buffer.from(JPEG_MIN))).toBe(true);
  });

  it("R138: cover GET → 404 for draft events and events without a cover", async () => {
    const { owner, org } = await orgWithRoles();
    const draft = await newEvent(org.id, owner.token);
    expectStatus(
      await upload("PUT", coverPath(org.id, draft.id), owner.token, { bytes: PNG_1PX, filename: "c.png", type: "image/png" }),
      200,
    );
    expect((await getRaw(`/api/events/${draft.id}/cover`)).status).toBe(404);
    const { event } = await publishedEvent();
    expect((await getRaw(`/api/events/${event.id}/cover`)).status).toBe(404);
  });

  it("R136/R21: no token → 401; outsider → 404", async () => {
    const { outsider, org, event } = await publishedEvent();
    const file = { bytes: PNG_1PX, filename: "c.png", type: "image/png" };
    expectError(await upload("PUT", coverPath(org.id, event.id), undefined, file), 401, "unauthenticated");
    expectError(await upload("PUT", coverPath(org.id, event.id), outsider.token, file), 404, "not_found");
  });
});
