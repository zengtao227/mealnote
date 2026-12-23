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
export const SESSION_LIFETIME_SECONDS: number = 90 * 24 * 60 * 60;

export interface User {
  id: string;
  display_name: string;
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

export function listUsers(database: DatabaseSync): User[] {
  return database
    .prepare("SELECT id, display_name FROM users ORDER BY created_at, id")
    .all() as unknown as User[];
}

export function issueLoginCode(
  database: DatabaseSync,
  userId: string,
  now: Date = new Date(),
): { code: string; expires_at: string } {
  const code: string = Array.from(
    { length: CODE_LENGTH },
    () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
  ).join("");
  const expiresAt: string = new Date(now.getTime() + CODE_LIFETIME_MS).toISOString();
  database
    .prepare("INSERT INTO login_codes (code_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(digest(code), userId, expiresAt);
  return { code, expires_at: expiresAt };
}

/** Returns undefined for every kind of bad code, so callers cannot reveal which kind it was. */
export function redeemLoginCode(
  database: DatabaseSync,
  rawCode: string,
  now: Date = new Date(),
): { token: string; user: User } | undefined {
  const codeHash: string = digest(rawCode.toUpperCase().replace(/[\s-]/g, ""));
  const timestamp: string = now.toISOString();
  return transaction(database, () => {
    // Claiming and checking are one statement: of two simultaneous attempts only one gets a row.
    const claimed = database
      .prepare(
        `UPDATE login_codes SET used_at = ?
         WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?
         RETURNING user_id`,
      )
      .get(timestamp, codeHash, timestamp) as { user_id: string } | undefined;
    if (!claimed) {
      return undefined;
    }
    const token: string = randomBytes(32).toString("base64url");
    const expiresAt: string = new Date(
      now.getTime() + SESSION_LIFETIME_SECONDS * 1000,
    ).toISOString();
    database
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), claimed.user_id, digest(token), timestamp, expiresAt);
    const user = database
      .prepare("SELECT id, display_name FROM users WHERE id = ?")
      .get(claimed.user_id) as unknown as User;
    return { token, user };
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
 * One source is stopped early, so it cannot lock everybody else out. The much higher total still
 * bounds guessing from many sources, and with it the memory used here.
 */
export class LoginFailureLimit {
  private readonly maxPerSource: number = 10;
  private readonly maxTotal: number = 300;
  private failures: { source: string; at: number }[] = [];

  isBlocked(source: string, now: number = Date.now()): boolean {
    this.failures = this.failures.filter(({ at }) => at > now - CODE_LIFETIME_MS);
    return (
      this.failures.length >= this.maxTotal ||
      this.failures.filter((failure) => failure.source === source).length >= this.maxPerSource
    );
  }

  recordFailure(source: string, now: number = Date.now()): void {
    this.failures.push({ source, at: now });
  }
}
