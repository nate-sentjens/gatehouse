import type { FastifyRequest } from "fastify";
import { AppError, errors } from "./errors.js";

/**
 * Read the one `file` part of a multipart upload into memory (covers R136,
 * CSV import R129). Busboy's parse errors ("Boundary not found", malformed
 * part headers) come back as plain Errors without a status, which would be
 * a 500 (R157); they become 400 `validation_error`. The plugin's size error
 * stays 413.
 */
export async function readFilePart(req: FastifyRequest, what: string): Promise<Buffer> {
  const missing = () =>
    errors.validation(`Send the ${what} as multipart/form-data in a \`file\` field`, [
      { path: "file", message: "required" },
    ]);
  if (!req.isMultipart()) throw missing();
  try {
    const part = await req.file();
    if (!part || part.fieldname !== "file") throw missing();
    return await part.toBuffer();
  } catch (err) {
    if (err instanceof AppError) throw err;
    const e = err as { code?: string; statusCode?: number };
    if (e.code === "FST_REQ_FILE_TOO_LARGE" || e.statusCode === 413) {
      throw errors.payloadTooLarge();
    }
    throw errors.validation("Malformed multipart body");
  }
}
