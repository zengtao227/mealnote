import { describe, expect, it } from "vitest";
import { readServerConfig } from "@/lib/server/config";

const CLOUD = {
  MEALNOTE_MODE: "cloud",
  MEALNOTE_DB_PATH: "/data/test.db",
  MEALNOTE_ORIGIN: "https://meal.example",
};

describe("readServerConfig", () => {
  it.each([{}, { MEALNOTE_MODE: "" }, { MEALNOTE_MODE: "demo", MEALNOTE_DB_PATH: "" }])(
    "runs the demo without any setup: %j",
    (environment) => {
      expect(readServerConfig(environment)).toEqual({ mode: "demo" });
    },
  );

  it("accepts a complete cloud setup", () => {
    expect(readServerConfig(CLOUD)).toEqual({
      mode: "cloud",
      databasePath: "/data/test.db",
      origin: "https://meal.example",
    });
  });

  it("reads the optional ways to sign in", () => {
    const config = readServerConfig({
      ...CLOUD,
      MEALNOTE_RESEND_API_KEY: "key",
      MEALNOTE_MAIL_FROM: "login@meal.example",
      MEALNOTE_GOOGLE_CLIENT_ID: "id",
      MEALNOTE_GOOGLE_CLIENT_SECRET: "secret",
    });
    expect(config).toMatchObject({
      mail: { apiKey: "key", from: "login@meal.example" },
      google: { clientId: "id", clientSecret: "secret" },
    });
  });

  it.each([
    ["half a mail setup", { ...CLOUD, MEALNOTE_RESEND_API_KEY: "key" }, /MAIL_FROM 必须同时设置/],
    ["half a Google setup", { ...CLOUD, MEALNOTE_GOOGLE_CLIENT_SECRET: "s" }, /必须同时设置/],
    ["unknown mode", { ...CLOUD, MEALNOTE_MODE: "production" }, /只能是 demo 或 cloud/],
    ["missing database", { ...CLOUD, MEALNOTE_DB_PATH: undefined }, /必须同时设置/],
    ["an in-memory database", { ...CLOUD, MEALNOTE_DB_PATH: ":memory:" }, /绝对路径/],
    ["an in-memory URI", { ...CLOUD, MEALNOTE_DB_PATH: "file::memory:?cache=shared" }, /绝对路径/],
    ["a blank database path", { ...CLOUD, MEALNOTE_DB_PATH: "   " }, /绝对路径/],
    ["a relative database path", { ...CLOUD, MEALNOTE_DB_PATH: "data/test.db" }, /绝对路径/],
    ["missing origin", { ...CLOUD, MEALNOTE_ORIGIN: undefined }, /必须同时设置/],
    ["forgotten mode with a database", { MEALNOTE_DB_PATH: "/data/test.db" }, /不是 cloud/],
    ["forgotten mode with an origin", { MEALNOTE_ORIGIN: "https://meal.example" }, /不是 cloud/],
    ["origin with a trailing slash", { ...CLOUD, MEALNOTE_ORIGIN: "https://meal.example/" }, /https/],
    ["plain http origin", { ...CLOUD, MEALNOTE_ORIGIN: "http://meal.example" }, /https/],
    ["origin that is not a URL", { ...CLOUD, MEALNOTE_ORIGIN: "meal.example" }, /https/],
    ["literal null origin", { ...CLOUD, MEALNOTE_ORIGIN: "null" }, /https/],
  ])("refuses to start with %s", (_label, environment, message) => {
    expect(() => readServerConfig(environment)).toThrow(message);
  });
});
