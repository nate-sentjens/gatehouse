// Minimal fetch wrapper for black-box contract tests. Base URL from APP_URL.
import { expect } from "vitest";

export const APP_URL = process.env.APP_URL ?? "http://localhost:8080";

export interface Res<T = any> {
  status: number;
  headers: Headers;
  body: T;
}

export async function api<T = any>(
  method: string,
  path: string,
  opts: { body?: unknown; token?: string; headers?: Record<string, string> } = {},
): Promise<Res<T>> {
  const headers: Record<string, string> = { accept: "application/json", ...opts.headers };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const r = await fetch(APP_URL + path, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await r.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body stays as text */
  }
  return { status: r.status, headers: r.headers, body };
}

export const get = (p: string, token?: string) => api("GET", p, { token });
export const post = (p: string, body?: unknown, token?: string) => api("POST", p, { body, token });
export const put = (p: string, body?: unknown, token?: string) => api("PUT", p, { body, token });
export const patch = (p: string, body?: unknown, token?: string) => api("PATCH", p, { body, token });
export const del = (p: string, token?: string) => api("DELETE", p, { token });

/** Unique suffix so tests never collide on unique fields. */
export const uniq = (prefix = "t") => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

/**
 * Assert an error response. Fill ERROR_SHAPE in from SPEC.md's error contract
 * on the day (e.g. body.error.code). Keep this the single place that knows it.
 */
export function expectError(res: Res, status: number, code?: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  const text = JSON.stringify(res.body ?? "");
  expect(text).not.toMatch(/at .+\(.+:\d+:\d+\)|stack|SQL|syntax error/i);
  // SPEC.md §2.2 (R10): {"error": {"code": "<code>", "message": "<string>"}}
  expect(res.body, text).toBeTypeOf("object");
  expect(res.body?.error, text).toBeTypeOf("object");
  expect(res.body.error.code, text).toBeTypeOf("string");
  expect(res.body.error.message, text).toBeTypeOf("string");
  if (code !== undefined) expect(res.body.error.code, text).toBe(code);
}
