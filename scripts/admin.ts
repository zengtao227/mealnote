/**
 * Account administration, run on the server as the service user:
 *   MEALNOTE_DB_PATH=<file> node scripts/admin.ts <command>
 */
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import {
  createUser,
  deleteUser,
  finishRestore,
  issueLoginCode,
  listSessions,
  listUsers,
  revokeSession,
} from "../src/lib/server/auth.ts";
import { parseDatabasePath } from "../src/lib/server/config.ts";
import { openDatabase } from "../src/lib/server/database.ts";

const USAGE: string = `用法：
  create-user --name <昵称>
  list-users
  issue-code --user <用户 ID>        生成 10 分钟有效的一次性登录码
  list-sessions --user <用户 ID>
  revoke-session --session <会话 ID>  立即生效
  delete-user --user <用户 ID>       连同全部餐食一起删除，不能撤销
  finish-restore                     恢复备份后、启动服务前运行：检查数据库，并让所有人重新登录`;

function required(value: string | undefined): string {
  if (!value) {
    throw new Error(USAGE);
  }
  return value;
}

/** Before openDatabase, which would turn a missing or empty file into a new, valid database. */
function checkRestoredFile(path: string): void {
  if (!existsSync(path)) {
    throw new Error("数据库文件不存在，没有恢复成功。");
  }
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const { user_version } = database.prepare("PRAGMA user_version").get() as {
      user_version: number;
    };
    if (user_version === 0) {
      throw new Error("这是空数据库，没有恢复成功。");
    }
    const check = database.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
    if (check.integrity_check !== "ok") {
      throw new Error("数据库没有通过完整性检查。");
    }
  } finally {
    database.close();
  }
}

function run(): void {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      name: { type: "string" },
      user: { type: "string" },
      session: { type: "string" },
    },
  });
  const path: string | undefined = process.env.MEALNOTE_DB_PATH;
  if (!path) {
    throw new Error("请设置 MEALNOTE_DB_PATH。");
  }
  if (positionals[0] === "finish-restore") {
    checkRestoredFile(parseDatabasePath(path));
  }
  const database = openDatabase(parseDatabasePath(path));
  try {
    switch (positionals[0]) {
      case "create-user":
        console.log(createUser(database, required(values.name)).id);
        break;
      case "list-users":
        console.table(listUsers(database));
        break;
      case "issue-code": {
        const { code, expires_at } = issueLoginCode(database, required(values.user));
        console.log(`${code.slice(0, 4)}-${code.slice(4)}\n有效至 ${expires_at}`);
        break;
      }
      case "list-sessions":
        console.table(listSessions(database, required(values.user)));
        break;
      case "revoke-session":
        if (!revokeSession(database, required(values.session))) {
          throw new Error("没有这个会话，或已经吊销。");
        }
        console.log("已吊销");
        break;
      case "delete-user":
        if (!deleteUser(database, required(values.user))) {
          throw new Error("没有这个用户。");
        }
        console.log("已删除");
        break;
      case "finish-restore":
        console.table(finishRestore(database));
        console.log("旧会话和登录码已全部作废。请核对上面的账号和餐数，再启动服务。");
        break;
      default:
        throw new Error(USAGE);
    }
  } finally {
    database.close();
  }
}

try {
  run();
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
