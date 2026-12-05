import { hash, verify } from "@node-rs/argon2";

/**
 * R33: passwords are stored only as a slow salted hash (argon2id, the
 * library's defaults: 19 MiB, t=2, p=1, random 16-byte salt).
 */
export function hashPassword(password: string): Promise<string> {
  return hash(password);
}

export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  try {
    return await verify(stored, password);
  } catch {
    return false;
  }
}

/**
 * A real hash of a random string, computed once. Login verifies against it
 * when the email is unknown so both failure paths cost the same (R35).
 */
let dummy: Promise<string> | undefined;
export function dummyHash(): Promise<string> {
  dummy ??= hash(`dummy-${Math.random()}-${Date.now()}`);
  return dummy;
}
