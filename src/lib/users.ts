import { isoMillis } from "./time.js";

export interface UserRow {
  id: string;
  email: string;
  name: string;
  created_at: Date;
}

/** Public `user` shape (SPEC §2.4): never a password hash or token (R38). */
export interface UserView {
  id: string;
  email: string;
  name: string;
  created_at: string;
}

export function userView(row: UserRow): UserView {
  return { id: row.id, email: row.email, name: row.name, created_at: isoMillis(row.created_at) };
}
