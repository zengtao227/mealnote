import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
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

  it("refuses a newer database that commits while this program waits for the lock", async () => {
    openDatabase(path, [FIRST_STEP]).close();
    const newer: DatabaseSync = new DatabaseSync(path);
    newer.exec("BEGIN IMMEDIATE; PRAGMA user_version = 2");

    // openDatabase blocks its thread while waiting, so the older program needs its own process.
    const moduleUrl: string = pathToFileURL("src/lib/server/database.ts").href;
    const older = spawn(process.execPath, [
      "--input-type=module",
      "--eval",
      `const { openDatabase } = await import(${JSON.stringify(moduleUrl)});
       console.log("opening");
       openDatabase(${JSON.stringify(path)}, [${JSON.stringify(FIRST_STEP)}]);
       console.log("started");`,
    ]);
    let output: string = "";
    older.stderr.on("data", (chunk: Buffer) => (output += chunk));
    const opening: Promise<void> = new Promise((resolve) =>
      older.stdout.on("data", (chunk: Buffer) => {
        output += chunk;
        resolve();
      }),
    );
    const exitCode: Promise<number | null> = new Promise((resolve) => older.on("close", resolve));
    await opening;
    await delay(300);
    newer.exec("COMMIT");
    newer.close();

    expect(await exitCode).toBe(1);
    expect(output).toContain("数据库结构比当前程序新");
    expect(output).not.toContain("started");
  });

  it("keeps the first schema and its users when adding the login tables fails", () => {
    const database = openDatabase(path);
    database.exec(`
      DROP TABLE login_codes;
      DROP TABLE sessions;
      CREATE TABLE sessions (blocker TEXT);
      INSERT INTO users (id, display_name, created_at) VALUES ('u', 'kept', 'now');
      PRAGMA user_version = 1;
    `);
    database.close();

    expect(() => openDatabase(path)).toThrow(/table sessions already exists/);
    const after: DatabaseSync = new DatabaseSync(path);
    expect(after.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
    expect(after.prepare("SELECT display_name FROM users").all()).toEqual([
      { display_name: "kept" },
    ]);
    expect(
      after.prepare("SELECT name FROM sqlite_schema WHERE name = 'login_codes'").all(),
    ).toEqual([]);
    after.close();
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
      database.exec("INSERT INTO users (id, display_name, created_at) VALUES ('u', 'u', 'now')");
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
