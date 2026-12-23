import type { DatabaseSync } from "node:sqlite";
import { readServerConfig, type ServerConfig } from "@/lib/server/config";
import { openDatabase } from "@/lib/server/database";

let database: { path: string; connection: DatabaseSync } | undefined;

export function serverConfig(): ServerConfig {
  return readServerConfig(process.env);
}

/** One shared connection per process. It holds no user state; callers pass the user explicitly. */
export function sharedDatabase(path: string): DatabaseSync {
  if (database?.path !== path) {
    database = { path, connection: openDatabase(path) };
  }
  return database.connection;
}

/**
 * Next.js keeps running and answers 500 when a startup hook throws. Exiting makes a bad
 * configuration or a failed schema upgrade visible to whatever started the process.
 */
export function startOrExit(): void {
  try {
    const config: ServerConfig = serverConfig();
    if (config.mode === "cloud") {
      sharedDatabase(config.databasePath);
    }
  } catch (error: unknown) {
    console.error("启动失败：", error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
