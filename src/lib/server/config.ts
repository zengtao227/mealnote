import { isAbsolute } from "node:path";

export type ServerConfig =
  | { mode: "demo" }
  | { mode: "cloud"; databasePath: string; origin: string };

type Environment = Readonly<Record<string, string | undefined>>;

function parseOrigin(value: string): string {
  const url: URL | null = URL.parse(value);
  const isLocal: boolean = url?.hostname === "localhost" || url?.hostname === "127.0.0.1";
  if (!url || url.origin !== value || !(url.protocol === "https:" || (url.protocol === "http:" && isLocal))) {
    throw new Error("MEALNOTE_ORIGIN 必须是完整的 https 站点地址，不带路径和结尾斜杠。");
  }
  return url.origin;
}

/** Also refuses ":memory:" and "file:" addresses, which would lose every account on restart. */
export function parseDatabasePath(value: string): string {
  if (!isAbsolute(value)) {
    throw new Error("MEALNOTE_DB_PATH 必须是数据库文件的绝对路径。");
  }
  return value;
}

/** Fails instead of falling back: a misconfigured deployment must not silently become a demo. */
export function readServerConfig(environment: Environment): ServerConfig {
  const mode: string = environment.MEALNOTE_MODE || "demo";
  const databasePath: string | undefined = environment.MEALNOTE_DB_PATH;
  const origin: string | undefined = environment.MEALNOTE_ORIGIN;

  if (mode === "demo") {
    if (databasePath || origin) {
      throw new Error("已设置数据库路径或站点地址，但 MEALNOTE_MODE 不是 cloud。");
    }
    return { mode };
  }
  if (mode !== "cloud") {
    throw new Error("MEALNOTE_MODE 只能是 demo 或 cloud。");
  }
  if (!databasePath || !origin) {
    throw new Error("cloud 模式必须同时设置 MEALNOTE_DB_PATH 和 MEALNOTE_ORIGIN。");
  }
  return { mode, databasePath: parseDatabasePath(databasePath), origin: parseOrigin(origin) };
}
