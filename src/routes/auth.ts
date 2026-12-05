import type { FastifyInstance } from "fastify";
import { pgConstraint, pgErrorCode, type Pool, type Queryable, withTx } from "../db/pool.js";
import { caller } from "../http/auth.js";
import { errors } from "../http/errors.js";
import { parseBody } from "../http/validation.js";
import { dummyHash, hashPassword, verifyPassword } from "../lib/passwords.js";
import { generateToken, hashToken, TOKEN_TTL_SECONDS } from "../lib/tokens.js";
import { type UserRow, userView } from "../lib/users.js";
import { loginBody, registerBody } from "../schemas/index.js";

/** R37: more than this many failures per email in the window → 429. */
export const LOGIN_MAX_FAILURES = 10;
export const LOGIN_WINDOW_SECONDS = 60;

/** R35: one message for unknown email and wrong password alike. */
const LOGIN_FAILED = "Invalid email or password";

const USER_COLUMNS = "id, email, name, created_at";

/** F2: R29–R38 */
export async function authRoutes(app: FastifyInstance): Promise<void> {
  const pool = app.ctx.pool;

  // R29, R33, R34
  app.post("/auth/register", { config: { auth: "none" } }, async (req, reply) => {
    const body = parseBody(registerBody, req.body);
    const passwordHash = await hashPassword(body.password);
    try {
      const result = await withTx(pool, async (tx) => {
        const { rows } = await tx.query<UserRow>(
          `INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3)
           RETURNING ${USER_COLUMNS}`,
          [body.email, body.name, passwordHash],
        );
        const user = rows[0]!;
        const token = await issueToken(tx, user.id);
        return { user: userView(user), token };
      });
      return reply.status(201).send(result);
    } catch (err) {
      // R34: the unique index on lower(email) decides concurrent registrations.
      if (pgErrorCode(err) === "23505" && pgConstraint(err) === "users_email_lower_key") {
        throw errors.conflict("email_taken", "An account with this email already exists");
      }
      throw err;
    }
  });

  // R30, R35, R37
  app.post("/auth/login", { config: { auth: "none" } }, async (req) => {
    const body = parseBody(loginBody, req.body);
    // Cheap early exit: a locked-out email skips the slow hash (D3).
    if (await isLockedOut(pool, body.email)) {
      throw errors.rateLimited(LOCKED_OUT);
    }

    // R35: emails compare with Postgres lower() on both sides, like the unique index.
    const { rows } = await pool.query<UserRow & { password_hash: string }>(
      `SELECT ${USER_COLUMNS}, password_hash FROM users WHERE lower(email) = lower($1)`,
      [body.email],
    );
    const found = rows[0];
    const ok =
      (await verifyPassword(found?.password_hash ?? (await dummyHash()), body.password)) &&
      found !== undefined;

    // Authoritative check, after the hash: only real failures are counted.
    if (!(await settleLoginAttempt(pool, body.email, ok))) throw errors.rateLimited(LOCKED_OUT);
    if (!found || !ok) throw errors.unauthenticated(LOGIN_FAILED);

    const token = await issueToken(pool, found.id);
    return { user: userView(found), token };
  });

  // R31: revoke only the presented token.
  app.post("/auth/logout", { config: { auth: "required" } }, async (req, reply) => {
    const { tokenHash } = caller(req);
    await pool.query(
      "UPDATE sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL",
      [tokenHash],
    );
    return reply.status(204).send();
  });

  // R32
  app.get("/me", { config: { auth: "required" } }, async (req) => {
    const { userId } = caller(req);
    const { rows } = await pool.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [
      userId,
    ]);
    const user = rows[0];
    if (!user) throw errors.unauthenticated();
    return { user: userView(user) };
  });
}

/** R36: opaque random token, stored only as its SHA-256, valid for 24 h. */
async function issueToken(db: Queryable, userId: string): Promise<string> {
  const token = generateToken();
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(secs => $3))`,
    [hashToken(token), userId, TOKEN_TTL_SECONDS],
  );
  return token;
}

const LOCKED_OUT = "Too many failed logins; try again later";

/** R37: true when `email` already has the maximum failures in the window (no lock). */
async function isLockedOut(pool: Pool, email: string): Promise<boolean> {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM login_failures
      WHERE email_lower = lower($1) AND created_at > now() - make_interval(secs => $2)`,
    [email, LOGIN_WINDOW_SECONDS],
  );
  return rows[0]!.n >= LOGIN_MAX_FAILURES;
}

/**
 * R37 (D3): under a per-email advisory lock, count failures in the sliding
 * window. At the limit the attempt is refused (false) and not counted, even
 * with the right password. Otherwise a wrong password is recorded and true is
 * returned. The lock makes count-and-insert atomic, so concurrent bad logins
 * can't all slip under the limit; the slow hash has already run outside it,
 * and pending correct logins never count as failures.
 */
async function settleLoginAttempt(pool: Pool, email: string, ok: boolean): Promise<boolean> {
  return withTx(pool, async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('login:' || lower($1), 0))", [
      email,
    ]);
    await tx.query(
      `DELETE FROM login_failures
        WHERE email_lower = lower($1) AND created_at <= now() - make_interval(secs => $2)`,
      [email, LOGIN_WINDOW_SECONDS],
    );
    const { rows } = await tx.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM login_failures WHERE email_lower = lower($1)",
      [email],
    );
    if (rows[0]!.n >= LOGIN_MAX_FAILURES) return false;
    if (!ok) await tx.query("INSERT INTO login_failures (email_lower) VALUES (lower($1))", [email]);
    return true;
  });
}
