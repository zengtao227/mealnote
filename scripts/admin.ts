/**
 * Account administration, run on the server as the service user:
 *   MEALNOTE_DB_PATH=<file> node scripts/admin.ts <command>
 */
import { parseArgs } from "node:util";
import {
  createUser,
  deleteUser,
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
  delete-user --user <用户 ID>       连同全部餐食一起删除，不能撤销`;

function required(value: string | undefined): string {
  if (!value) {
    throw new Error(USAGE);
  }
  return value;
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
