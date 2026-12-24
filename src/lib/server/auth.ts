import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
// Relative with extension: scripts/admin.ts runs this file directly in Node, without a bundler.
import { transaction } from "./database.ts";

/** The only module that runs SQL on `users`, `login_codes` and `sessions`. */

// No 0/O, 1/I/L or U, so a code can be read aloud and typed on a phone.
const CODE_ALPHABET: string = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH: number = 8;
const CODE_LIFETIME_MS: number = 10 * 60 * 1000;
const SESSION_TOKEN_PATTERN: RegExp = /^[A-Za-z0-9_-]{43}$/;
const DAILY_EMAIL_LIMIT: number = 50;
const DAILY_LIMIT_PER_EMAIL: number = 5;
const EMAIL_PATTERN: RegExp = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[a-z0-9-]{1,63}\.)+[a-z0-9-]{2,63}$/;
export const SESSION_LIFETIME_SECONDS: number = 90 * 24 * 60 * 60;

export interface User {
  id: string;
  display_name: string;
}

export interface Login {
  token: string;
  user: User;
}

export interface SessionSummary {
  id: string;
  user_id: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * One mailbox, one spelling: Gmail ignores dots and anything after "+". Returns undefined for
 * anything that is not a plain ASCII address, so look-alike letters never reach the database.
 */
export function normalizeEmail(value: string): string | undefined {
  const email: string = value.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return undefined;
  }
  const [name, domain] = email.split("@");
  if (domain !== "gmail.com" && domain !== "googlemail.com") {
    return email;
  }
  const mailbox: string = name.split("+")[0].replaceAll(".", "");
  return mailbox ? `${mailbox}@gmail.com` : undefined;
}

export function createUser(
  database: DatabaseSync,
  displayName: string,
  now: Date = new Date(),
): User {
  const user: User = { id: randomUUID(), display_name: displayName.trim() };
  if (user.display_name.length === 0 || user.display_name.length > 30) {
    throw new Error("昵称需要 1–30 个字。");
  }
  database
    .prepare("INSERT INTO users (id, display_name, created_at) VALUES (?, ?, ?)")
    .run(user.id, user.display_name, now.toISOString());
  return user;
}

function findOrCreateUserByEmail(database: DatabaseSync, email: string, now: Date): User {
  const existing = database
    .prepare("SELECT id, display_name FROM users WHERE email = ?")
    .get(email) as User | undefined;
  if (existing) {
    return existing;
  }
  const user: User = createUser(database, email.split("@")[0].slice(0, 30), now);
  database.prepare("UPDATE users SET email = ? WHERE id = ?").run(email, user.id);
  return user;
}

export function listUsers(database: DatabaseSync): (User & { email: string | null })[] {
  return database
    .prepare("SELECT id, display_name, email FROM users ORDER BY created_at, id")
    .all() as unknown as (User & { email: string | null })[];
}

/** Removes the account and everything it owns. Backups keep a copy until they expire. */
export function deleteUser(
  database: DatabaseSync,
  userId: string,
  now: Date = new Date(),
): boolean {
  return transaction(database, () => {
    // Emailed codes belong to an address, not to a user. The emptied rows still count for today.
    database
      .prepare(
        `UPDATE login_codes SET email = '', used_at = coalesce(used_at, ?)
         WHERE email = (SELECT email FROM users WHERE id = ?)`,
      )
      .run(now.toISOString(), userId);
    for (const table of ["meals", "sessions", "login_codes"]) {
      const owner: string = table === "meals" ? "owner_id" : "user_id";
      database.prepare(`DELETE FROM ${table} WHERE ${owner} = ?`).run(userId);
    }
    return Number(database.prepare("DELETE FROM users WHERE id = ?").run(userId).changes) === 1;
  });
}

function storeNewCode(
  database: DatabaseSync,
  owner: { userId: string } | { email: string },
  now: Date,
): { code: string; expires_at: string } {
  const code: string = Array.from(
    { length: CODE_LENGTH },
    () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
  ).join("");
  const expiresAt: string = new Date(now.getTime() + CODE_LIFETIME_MS).toISOString();
  database
    .prepare(
      `INSERT INTO login_codes (code_hash, user_id, email, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      digest(code),
      "userId" in owner ? owner.userId : null,
      "email" in owner ? owner.email : null,
      now.toISOString(),
      expiresAt,
    );
  return { code, expires_at: expiresAt };
}

export function issueLoginCode(
  database: DatabaseSync,
  userId: string,
  now: Date = new Date(),
): { code: string; expires_at: string } {
  return storeNewCode(database, { userId }, now);
}

/**
 * Reserves one of today's emails together with its code, or returns undefined when the limit is
 * reached. Counted in the database, so a restart does not reset it. Days are UTC, like the mail
 * provider's quota. No account exists until the code comes back.
 */
export function issueEmailCode(
  database: DatabaseSync,
  email: string,
  now: Date = new Date(),
): string | undefined {
  const timestamp: string = now.toISOString();
  const dayStart: string = `${timestamp.slice(0, 10)}T00:00:00.000Z`;
  return transaction(database, () => {
    database
      .prepare("DELETE FROM login_codes WHERE created_at < ? AND expires_at <= ?")
      .run(dayStart, timestamp);
    const sent = database
      .prepare(
        `SELECT count(*) AS total, count(*) FILTER (WHERE email = ?) AS same_email
         FROM login_codes WHERE email IS NOT NULL AND created_at >= ?`,
      )
      .get(email, dayStart) as { total: number; same_email: number };
    return sent.total >= DAILY_EMAIL_LIMIT || sent.same_email >= DAILY_LIMIT_PER_EMAIL
      ? undefined
      : storeNewCode(database, { email }, now).code;
  });
}

/** Only for a code whose email was certainly not sent: this also gives back its place in the limit. */
export function discardLoginCode(database: DatabaseSync, code: string): void {
  database.prepare("DELETE FROM login_codes WHERE code_hash = ?").run(digest(code));
}

function startSession(database: DatabaseSync, user: User, now: Date): Login {
  const token: string = randomBytes(32).toString("base64url");
  const expiresAt: string = new Date(now.getTime() + SESSION_LIFETIME_SECONDS * 1000).toISOString();
  database
    .prepare(
      `INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(randomUUID(), user.id, digest(token), now.toISOString(), expiresAt);
  return { token, user };
}

/** Returns undefined for every kind of bad code, so callers cannot reveal which kind it was. */
export function redeemLoginCode(
  database: DatabaseSync,
  rawCode: string,
  now: Date = new Date(),
): Login | undefined {
  const codeHash: string = digest(rawCode.toUpperCase().replace(/[\s-]/g, ""));
  const timestamp: string = now.toISOString();
  return transaction(database, () => {
    // Claiming and checking are one statement: of two simultaneous attempts only one gets a row.
    const claimed = database
      .prepare(
        `UPDATE login_codes SET used_at = ?
         WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?
         RETURNING user_id, email`,
      )
      .get(timestamp, codeHash, timestamp) as
      | { user_id: string; email: null }
      | { user_id: null; email: string }
      | undefined;
    if (!claimed) {
      return undefined;
    }
    const user: User =
      claimed.email === null
        ? (database
            .prepare("SELECT id, display_name FROM users WHERE id = ?")
            .get(claimed.user_id) as unknown as User)
        : findOrCreateUserByEmail(database, claimed.email, now);
    return startSession(database, user, now);
  });
}

/**
 * `email` belongs to this Google account now. Whoever had it before keeps their own account and
 * signs in with their own Google account; otherwise a login code would let the new holder in.
 * An account that never used Google is not touched: two accounts are never merged here.
 */
function moveEmailToGoogleAccount(database: DatabaseSync, subject: string, email: string): void {
  database
    .prepare("UPDATE users SET email = NULL WHERE email = ? AND google_sub <> ?")
    .run(email, subject);
  const taken: boolean =
    database
      .prepare("SELECT 1 FROM users WHERE email = ? AND google_sub IS NULL")
      .get(email) !== undefined;
  database
    .prepare("UPDATE users SET email = ? WHERE google_sub = ?")
    .run(taken ? null : email, subject);
}

/**
 * Google's own identifier comes first, because an address can change. `email` is only passed when
 * Google vouches for it; it joins the account that a login code for the same mailbox opens.
 */
export function signInWithGoogle(
  database: DatabaseSync,
  identity: { subject: string; email: string | undefined },
  now: Date = new Date(),
): Login | undefined {
  return transaction(database, () => {
    if (identity.email) {
      moveEmailToGoogleAccount(database, identity.subject, identity.email);
    }
    const known = database
      .prepare("SELECT id, display_name FROM users WHERE google_sub = ?")
      .get(identity.subject) as User | undefined;
    if (known) {
      return startSession(database, known, now);
    }
    if (!identity.email) {
      return undefined;
    }
    const user: User = findOrCreateUserByEmail(database, identity.email, now);
    database
      .prepare("UPDATE users SET google_sub = ? WHERE id = ?")
      .run(identity.subject, user.id);
    return startSession(database, user, now);
  });
}

export function findSessionUser(
  database: DatabaseSync,
  token: string | undefined,
  now: Date = new Date(),
): User | undefined {
  if (!token || !SESSION_TOKEN_PATTERN.test(token)) {
    return undefined;
  }
  return database
    .prepare(
      `SELECT users.id, users.display_name FROM sessions
       JOIN users ON users.id = sessions.user_id
       WHERE sessions.token_hash = ? AND sessions.revoked_at IS NULL AND sessions.expires_at > ?`,
    )
    .get(digest(token), now.toISOString()) as User | undefined;
}

/** Logout: ends only the session that holds this token. */
export function endSession(
  database: DatabaseSync,
  token: string | undefined,
  now: Date = new Date(),
): void {
  if (token) {
    database
      .prepare("UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL")
      .run(now.toISOString(), digest(token));
  }
}

export function listSessions(database: DatabaseSync, userId: string): SessionSummary[] {
  return database
    .prepare(
      `SELECT id, user_id, created_at, expires_at, revoked_at FROM sessions
       WHERE user_id = ? ORDER BY created_at, id`,
    )
    .all(userId) as unknown as SessionSummary[];
}

export function revokeSession(
  database: DatabaseSync,
  sessionId: string,
  now: Date = new Date(),
): boolean {
  const result = database
    .prepare("UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
    .run(now.toISOString(), sessionId);
  return Number(result.changes) === 1;
}

/**
 * A backup also brings back sessions that were ended after it was made, so everybody signs in
 * again. Returns what was restored, for comparison.
 */
export function finishRestore(
  database: DatabaseSync,
  now: Date = new Date(),
): (User & { email: string | null; meals: number })[] {
  const timestamp: string = now.toISOString();
  return transaction(database, () => {
    database.prepare("UPDATE sessions SET revoked_at = ? WHERE revoked_at IS NULL").run(timestamp);
    database.prepare("UPDATE login_codes SET used_at = ? WHERE used_at IS NULL").run(timestamp);
    return database
      .prepare(
        `SELECT id, display_name, email,
           (SELECT count(*) FROM meals WHERE owner_id = users.id) AS meals
         FROM users ORDER BY id`,
      )
      .all() as unknown as (User & { email: string | null; meals: number })[];
  });
}

/**
 * One source is stopped early, so it cannot lock everybody else out. The much higher total still
 * bounds guessing from many sources, and with it the memory used here.
 */
export class SourceLimit {
  private events: { source: string; at: number }[] = [];
  private readonly maxPerSource: number;
  private readonly maxTotal: number;
  private readonly windowMs: number;

  constructor(maxPerSource: number, maxTotal: number, windowMs: number) {
    this.maxPerSource = maxPerSource;
    this.maxTotal = maxTotal;
    this.windowMs = windowMs;
  }

  isBlocked(source: string, now: number = Date.now()): boolean {
    this.events = this.events.filter(({ at }) => at > now - this.windowMs);
    return (
      this.events.length >= this.maxTotal ||
      this.events.filter((event) => event.source === source).length >= this.maxPerSource
    );
  }

  record(source: string, now: number = Date.now()): void {
    this.events.push({ source, at: now });
  }
}
