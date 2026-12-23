import { DatabaseSync } from "node:sqlite";

/** Append only: a released step is never edited, because deployed databases have already run it. */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY NOT NULL,
    display_name TEXT NOT NULL CHECK (length(display_name) > 0),
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE meals (
    owner_id TEXT NOT NULL REFERENCES users (id),
    id TEXT NOT NULL,
    eaten_at TEXT NOT NULL,
    input_source TEXT NOT NULL,
    raw_input TEXT NOT NULL,
    nutrition_snapshot TEXT NOT NULL CHECK (
      coalesce(json_array_length(nutrition_snapshot, '$.nutrition.items'), 0) > 0
    ),
    revision INTEGER NOT NULL CHECK (revision > 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (owner_id, id)
  ) STRICT;

  CREATE INDEX meals_owner_eaten_at ON meals (owner_id, eaten_at);
  `,
  `
  CREATE TABLE login_codes (
    code_hash TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users (id),
    expires_at TEXT NOT NULL,
    used_at TEXT
  ) STRICT;

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users (id),
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT
  ) STRICT;
  `,
  // Codes live ten minutes, so the old table is replaced instead of converted.
  `
  ALTER TABLE users ADD COLUMN email TEXT;
  ALTER TABLE users ADD COLUMN google_sub TEXT;
  CREATE UNIQUE INDEX users_by_email ON users (email);
  CREATE UNIQUE INDEX users_by_google_sub ON users (google_sub);

  DROP TABLE login_codes;
  CREATE TABLE login_codes (
    code_hash TEXT PRIMARY KEY NOT NULL,
    user_id TEXT REFERENCES users (id),
    email TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    CHECK ((user_id IS NULL) <> (email IS NULL))
  ) STRICT;
  `,
];

export function transaction<T>(database: DatabaseSync, run: () => T): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result: T = run();
    database.exec("COMMIT");
    return result;
  } catch (error: unknown) {
    if (database.isTransaction) {
      database.exec("ROLLBACK");
    }
    throw error;
  }
}

function schemaVersion(database: DatabaseSync): number {
  const row = database.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

function migrate(database: DatabaseSync, migrations: readonly string[]): void {
  migrations.forEach((migration: string, index: number) => {
    transaction(database, () => {
      // Read inside the write lock: another process, possibly newer, may have just upgraded.
      const version: number = schemaVersion(database);
      if (version > migrations.length) {
        throw new Error("数据库结构比当前程序新，已停止启动。请部署新版程序。");
      }
      if (version > index) {
        return;
      }
      database.exec(migration);
      database.exec(`PRAGMA user_version = ${index + 1}`);
    });
  });
}

export function openDatabase(
  path: string,
  migrations: readonly string[] = MIGRATIONS,
): DatabaseSync {
  const database: DatabaseSync = new DatabaseSync(path, {
    enableForeignKeyConstraints: true,
    timeout: 5000,
  });
  try {
    database.exec("PRAGMA journal_mode = WAL");
    migrate(database, migrations);
    return database;
  } catch (error: unknown) {
    database.close();
    throw error;
  }
}
