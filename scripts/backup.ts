/**
 * Writes a consistent copy of the live database to standard output; the service keeps running:
 *   MEALNOTE_DB_PATH=<file> node scripts/backup.ts > copy.db
 */
import { createReadStream, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { parseDatabasePath } from "../src/lib/server/config.ts";

const path: string = parseDatabasePath(process.env.MEALNOTE_DB_PATH ?? "");
if (!existsSync(path)) {
  throw new Error("数据库文件不存在，没有备份。");
}

const directory: string = mkdtempSync(join(tmpdir(), "mealnote-backup-"));
try {
  const copyPath: string = join(directory, "copy.db");
  const live: DatabaseSync = new DatabaseSync(path);
  await backup(live, copyPath);
  live.close();

  const copy: DatabaseSync = new DatabaseSync(copyPath);
  const check = copy.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
  // One self-contained file, without a separate write-ahead log.
  copy.exec("PRAGMA journal_mode = DELETE");
  copy.close();
  if (check.integrity_check !== "ok") {
    throw new Error("备份副本没有通过完整性检查。");
  }
  await pipeline(createReadStream(copyPath), process.stdout);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
