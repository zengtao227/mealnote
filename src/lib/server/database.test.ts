import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, transaction } from "@/lib/server/database";

let directory: string;
let path: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "mealnote-db-"));
  path = join(directory, "test.db");
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

const FIRST_STEP: string = "CREATE TABLE first (value TEXT NOT NULL) STRICT";

function tableNames(migrations: readonly string[]): string[] {
  const database = openDatabase(path, migrations);
  const rows = database
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[];
  database.close();
  return rows.map((row) => row.name);
}

describe("openDatabase", () => {
  it("keeps data across restarts and applies only the missing steps", () => {
    const database = openDatabase(path, [FIRST_STEP]);
    database.exec("INSERT INTO first VALUES ('kept')");
    database.close();

    const upgraded = openDatabase(path, [FIRST_STEP, "ALTER TABLE first ADD COLUMN note TEXT"]);
    expect(upgraded.prepare("SELECT value, note FROM first").all()).toEqual([
      { value: "kept", note: null },
    ]);
    upgraded.close();
  });

  it("rolls the whole failing step back and refuses to start", () => {
    openDatabase(path, [FIRST_STEP]).close();
    const failingStep: string = "CREATE TABLE half_done (value TEXT); INSERT INTO missing VALUES (1)";

    expect(() => openDatabase(path, [FIRST_STEP, failingStep])).toThrow(/no such table: missing/);
    expect(tableNames([FIRST_STEP])).toEqual(["first"]);
  });

  it("refuses a database written by a newer program", () => {
    openDatabase(path, [FIRST_STEP, "CREATE TABLE second (value TEXT)"]).close();
    expect(() => openDatabase(path, [FIRST_STEP])).toThrow(/数据库结构比当前程序新/);
  });

  it("enforces foreign keys on every connection", () => {
    openDatabase(path).close();
    const database = openDatabase(path);
    expect(database.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    expect(database.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    database.close();
  });

  it.each(['{"nutrition":{"items":[]}}', '{"nutrition":{}}', "{}"])(
    "rejects a meal row without items at the database level: %s",
    (snapshot: string) => {
      const database = openDatabase(path);
      database.exec("INSERT INTO users VALUES ('u', 'u', 'now')");
      expect(() =>
        database
          .prepare("INSERT INTO meals VALUES ('u', 'm', 'now', 'text', '', ?, 1, 'now', 'now')")
          .run(snapshot),
      ).toThrow(/CHECK constraint failed/);
      database.close();
    },
  );
});

describe("transaction", () => {
  it("rolls back everything and rethrows the original error", () => {
    const database = openDatabase(path, [FIRST_STEP]);
    expect(() =>
      transaction(database, () => {
        database.exec("INSERT INTO first VALUES ('lost')");
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(database.prepare("SELECT count(*) AS n FROM first").get()).toEqual({ n: 0 });
    database.close();
  });
});
