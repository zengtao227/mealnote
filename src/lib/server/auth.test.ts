import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createUser,
  deleteUser,
  endSession,
  findSessionUser,
  issueEmailCode,
  issueLoginCode,
  listSessions,
  listUsers,
  normalizeEmail,
  redeemLoginCode,
  revokeSession,
  SESSION_LIFETIME_SECONDS,
  signInWithGoogle,
  SourceLimit,
  type User,
} from "@/lib/server/auth";
import { MIGRATIONS, openDatabase } from "@/lib/server/database";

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

describe("SourceLimit", () => {
  function fail(limit: SourceLimit, source: string, times: number): void {
    for (let count: number = 0; count < times; count += 1) {
      expect(limit.isBlocked(source, 0)).toBe(false);
      limit.record(source, 0);
    }
  }

  it("blocks one source after 10 failures, not the others, and recovers after ten minutes", () => {
    const limit = new SourceLimit(10, 300, 10 * MINUTE);
    fail(limit, "a", 10);
    expect(limit.isBlocked("a", 10 * MINUTE - 1)).toBe(true);
    expect(limit.isBlocked("b", 10 * MINUTE - 1)).toBe(false);
    expect(limit.isBlocked("a", 10 * MINUTE)).toBe(false);
  });

  it("still stops guessing spread over many sources", () => {
    const limit = new SourceLimit(10, 300, 10 * MINUTE);
    for (let source: number = 0; source < 30; source += 1) {
      fail(limit, String(source), 10);
    }
    expect(limit.isBlocked("new", 0)).toBe(true);
  });
});

describe("email accounts", () => {
  function signInByEmail(email: string, now: Date = NOW): User | undefined {
    return redeemLoginCode(database, issueEmailCode(database, email, now) ?? "", now)?.user;
  }

  it.each([
    [" Name@Example.COM ", "name@example.com"],
    ["a.b+meal@gmail.com", "ab@gmail.com"],
    ["A.B@googlemail.com", "ab@gmail.com"],
    ["a.b+meal@example.com", "a.b+meal@example.com"],
    ["+x@gmail.com", undefined],
    ["name@example", undefined],
    ["name@exa mple.com", undefined],
    ["n\u0430me@example.com", undefined],
    ["a@b.com,c@d.com", undefined],
    ["a@b.com\nBcc: c@d.com", undefined],
    ["<a@b.com>", undefined],
  ])("normalizes %j to %j", (typed, expected) => {
    expect(normalizeEmail(typed)).toBe(expected);
  });

  it("creates the account only when the code comes back, and then keeps it", () => {
    const code = issueEmailCode(database, "new@example.com", NOW);
    expect(listUsers(database)).toHaveLength(2);
    const user = redeemLoginCode(database, code ?? "", NOW)?.user;
    expect(user?.display_name).toBe("new");
    expect(signInByEmail("new@example.com")).toEqual(user);
    expect(signInByEmail("other@example.com")?.id).not.toBe(user?.id);
    expect(listUsers(database)).toHaveLength(4);
  });

  it("limits emails per address and per day, and starts again the next UTC day", () => {
    const sent = (email: string, now: Date = NOW) => issueEmailCode(database, email, now) !== undefined;
    expect(Array.from({ length: 6 }, () => sent("a@example.com"))).toEqual([
      true, true, true, true, true, false,
    ]);
    const others = Array.from({ length: 46 }, (_, index) => sent(`user${index}@example.com`));
    expect(others.filter(Boolean)).toHaveLength(45);
    expect(issueLoginCode(database, alice.id, NOW).code).toHaveLength(8);
    expect(sent("b@example.com", new Date("2026-12-23T23:59:59.999Z"))).toBe(false);
    expect(sent("a@example.com", new Date("2026-12-24T00:00:00.000Z"))).toBe(true);
  });

  it("opens the same account by Google and by code, whichever comes first", () => {
    const byCode = signInByEmail("same@gmail.com");
    const byGoogle = signInWithGoogle(database, { subject: "g1", email: "same@gmail.com" }, NOW);
    expect(byGoogle?.user).toEqual(byCode);
    expect(findSessionUser(database, byGoogle?.token, NOW)).toEqual(byCode);

    const first = signInWithGoogle(database, { subject: "g2", email: "two@gmail.com" }, NOW);
    expect(signInByEmail("two@gmail.com")).toEqual(first?.user);
  });

  it("follows Google's identifier when the address changes, and refuses unvouched addresses", () => {
    const first = signInWithGoogle(database, { subject: "g1", email: "old@gmail.com" }, NOW);
    for (const email of ["new@gmail.com", undefined]) {
      expect(signInWithGoogle(database, { subject: "g1", email }, NOW)?.user).toEqual(first?.user);
    }
    expect(signInWithGoogle(database, { subject: "g2", email: undefined }, NOW)).toBeUndefined();
    expect(listUsers(database)).toHaveLength(3);
  });

  it("deletes one account with everything it owns", () => {
    const token: string = signIn(alice);
    issueLoginCode(database, alice.id, NOW);
    const addMeal = database.prepare(
      "INSERT INTO meals VALUES (?, 'm', 'now', 'text', 'raw', '{\"nutrition\":{\"items\":[1]}}', 1, 'now', 'now')",
    );
    addMeal.run(alice.id);
    addMeal.run(bob.id);
    expect(deleteUser(database, alice.id)).toBe(true);
    expect(deleteUser(database, alice.id)).toBe(false);
    expect(findSessionUser(database, token, NOW)).toBeUndefined();
    expect(database.prepare("SELECT owner_id FROM meals").all()).toEqual([{ owner_id: bob.id }]);
    expect(listUsers(database).map((user) => user.id)).toEqual([bob.id]);
  });

  it("upgrades a running database without losing users, sessions or meals", () => {
    const old = openDatabase(":memory:", MIGRATIONS.slice(0, 2));
    old.exec("INSERT INTO users VALUES ('u', 'kept', 'now')");
    old.exec("INSERT INTO sessions VALUES ('s', 'u', 'hash', 'now', 'later', NULL)");
    old.exec("BEGIN");
    old.exec(MIGRATIONS[2]);
    old.exec("COMMIT");
    expect(listUsers(old)).toEqual([{ id: "u", display_name: "kept", email: null }]);
    expect(listSessions(old, "u")).toHaveLength(1);
    old.close();
  });
});
