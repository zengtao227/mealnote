import { isAbsolute } from "node:path";

export type ServerConfig =
  | { mode: "demo" }
  | {
      mode: "cloud";
      databasePath: string;
      origin: string;
      /** Each way to sign in is offered only when it is set up. */
      mail?: MailConfig;
      google?: GoogleConfig;
      contact?: string;
    };

export interface MailConfig {
  apiKey: string;
  from: string;
}

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
}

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

/** Undefined when neither is set; half a setup is a mistake. */
function readPair(
  environment: Environment,
  first: string,
  second: string,
): [string, string] | undefined {
  const values: (string | undefined)[] = [environment[first], environment[second]];
  if (values[0] && values[1]) {
    return [values[0], values[1]];
  }
  if (values[0] || values[1]) {
    throw new Error(`${first} 和 ${second} 必须同时设置。`);
  }
  return undefined;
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
  const mail = readPair(environment, "MEALNOTE_RESEND_API_KEY", "MEALNOTE_MAIL_FROM");
  const google = readPair(environment, "MEALNOTE_GOOGLE_CLIENT_ID", "MEALNOTE_GOOGLE_CLIENT_SECRET");
  return {
    mode,
    databasePath: parseDatabasePath(databasePath),
    origin: parseOrigin(origin),
    mail: mail && { apiKey: mail[0], from: mail[1] },
    google: google && { clientId: google[0], clientSecret: google[1] },
    contact: environment.MEALNOTE_CONTACT || undefined,
  };
}
