import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createUser,
  endSession,
  findSessionUser,
  issueLoginCode,
  listSessions,
  LoginFailureLimit,
  redeemLoginCode,
  revokeSession,
  SESSION_LIFETIME_SECONDS,
  type User,
} from "@/lib/server/auth";
import { openDatabase } from "@/lib/server/database";

const NOW: Date = new Date("2026-12-23T12:00:00.000Z");
const MINUTE: number = 60 * 1000;

function later(milliseconds: number): Date {
  return new Date(NOW.getTime() + milliseconds);
}

let database: DatabaseSync;
let alice: User;
let bob: User;

function signIn(user: User): string {
  const login = redeemLoginCode(database, issueLoginCode(database, user.id, NOW).code, NOW);
  if (!login) {
    throw new Error("fixture login failed");
  }
  return login.token;
}

beforeEach(() => {
  database = openDatabase(":memory:");
  alice = createUser(database, "Alice", NOW);
  bob = createUser(database, "Bob", NOW);
});

afterEach(() => {
  database.close();
});

describe("login codes", () => {
  it("signs in the user the code was issued for", () => {
    const { code } = issueLoginCode(database, alice.id, NOW);
    expect(code).toMatch(/^[2-9A-HJKMNP-TV-Z]{8}$/);
    const login = redeemLoginCode(database, code, NOW);
    expect(login?.user).toEqual(alice);
    expect(findSessionUser(database, login?.token, NOW)).toEqual(alice);
  });

  it("accepts the code as people type it", () => {
    const { code } = issueLoginCode(database, alice.id, NOW);
    const typed: string = ` ${code.slice(0, 4).toLowerCase()} - ${code.slice(4)} `;
    expect(redeemLoginCode(database, typed, NOW)?.user).toEqual(alice);
  });

  it("works once", () => {
    const { code } = issueLoginCode(database, alice.id, NOW);
    expect(redeemLoginCode(database, code, NOW)).toBeDefined();
    expect(redeemLoginCode(database, code, NOW)).toBeUndefined();
    expect(listSessions(database, alice.id)).toHaveLength(1);
  });

  it("works until, but not at, ten minutes", () => {
    const first = issueLoginCode(database, alice.id, NOW);
    const second = issueLoginCode(database, alice.id, NOW);
    expect(first.expires_at).toBe(later(10 * MINUTE).toISOString());
    expect(redeemLoginCode(database, first.code, later(10 * MINUTE - 1))).toBeDefined();
    expect(redeemLoginCode(database, second.code, later(10 * MINUTE))).toBeUndefined();
  });

  it("does not use up the code when the session cannot be stored", () => {
    const { code } = issueLoginCode(database, alice.id, NOW);
    database.exec(
      "CREATE TRIGGER fail_session BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'disk trouble'); END",
    );
    expect(() => redeemLoginCode(database, code, NOW)).toThrow(/disk trouble/);
    database.exec("DROP TRIGGER fail_session");
    expect(redeemLoginCode(database, code, NOW)?.user).toEqual(alice);
  });

  it("issues no code for an unknown user", () => {
    expect(() => issueLoginCode(database, "nobody", NOW)).toThrow(/FOREIGN KEY constraint failed/);
  });
});

describe("sessions", () => {
  it("rejects missing, forged and malformed tokens", () => {
    signIn(alice);
    for (const token of [undefined, "", "x", "A".repeat(43), "' OR 1=1 --"]) {
      expect(findSessionUser(database, token, NOW)).toBeUndefined();
    }
  });

  it("expires after 90 days", () => {
    const token = signIn(alice);
    const lifetime: number = SESSION_LIFETIME_SECONDS * 1000;
    expect(findSessionUser(database, token, later(lifetime - 1))).toEqual(alice);
    expect(findSessionUser(database, token, later(lifetime))).toBeUndefined();
  });

  it("ends only the session that signs out", () => {
    const phone = signIn(alice);
    const laptop = signIn(alice);
    const other = signIn(bob);
    endSession(database, phone, NOW);
    expect(findSessionUser(database, phone, NOW)).toBeUndefined();
    expect(findSessionUser(database, laptop, NOW)).toEqual(alice);
    expect(findSessionUser(database, other, NOW)).toEqual(bob);
  });

  it("lets the administrator revoke one session with immediate effect", () => {
    const token = signIn(alice);
    const other = signIn(bob);
    const [session] = listSessions(database, alice.id);
    expect(revokeSession(database, session.id, NOW)).toBe(true);
    expect(revokeSession(database, session.id, NOW)).toBe(false);
    expect(findSessionUser(database, token, NOW)).toBeUndefined();
    expect(findSessionUser(database, other, NOW)).toEqual(bob);
  });

  it("stores neither codes nor tokens in readable form", () => {
    const { code } = issueLoginCode(database, alice.id, NOW);
    const token = redeemLoginCode(database, code, NOW)?.token ?? "";
    const stored: string = JSON.stringify([
      database.prepare("SELECT * FROM login_codes").all(),
      database.prepare("SELECT * FROM sessions").all(),
    ]);
    expect(token).toHaveLength(43);
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(token);
  });
});

describe("LoginFailureLimit", () => {
  function fail(limit: LoginFailureLimit, source: string, times: number): void {
    for (let count: number = 0; count < times; count += 1) {
      expect(limit.isBlocked(source, 0)).toBe(false);
      limit.recordFailure(source, 0);
    }
  }

  it("blocks one source after 10 failures, not the others, and recovers after ten minutes", () => {
    const limit = new LoginFailureLimit();
    fail(limit, "a", 10);
    expect(limit.isBlocked("a", 10 * MINUTE - 1)).toBe(true);
    expect(limit.isBlocked("b", 10 * MINUTE - 1)).toBe(false);
    expect(limit.isBlocked("a", 10 * MINUTE)).toBe(false);
  });

  it("still stops guessing spread over many sources", () => {
    const limit = new LoginFailureLimit();
    for (let source: number = 0; source < 30; source += 1) {
      fail(limit, String(source), 10);
    }
    expect(limit.isBlocked("new", 0)).toBe(true);
  });
});
