import type { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http/read-json-body";
import { discardLoginCode, issueEmailCode, normalizeEmail, SourceLimit } from "@/lib/server/auth";
import { MailRefusedError, sendLoginMail } from "@/lib/server/login-mail";
import { privateJson, rejectCrossSite, requestSource } from "@/lib/server/request-access";
import { serverConfig, sharedDatabase } from "@/lib/server/runtime";

const emailRequestSchema = z.object({ email: z.string().max(300) }).strict();
// Keeps one visitor from using up everybody's emails for the day.
const sourceLimit: SourceLimit = new SourceLimit(10, 1000, 24 * 60 * 60 * 1000);

/** Answers the same whether or not the address has an account. */
export async function POST(request: Request): Promise<NextResponse> {
  const config = serverConfig();
  if (config.mode === "demo" || !config.mail) {
    return privateJson({ error: "这里没有开通邮箱登录。" }, 404);
  }
  const crossSite: NextResponse | undefined = rejectCrossSite(request, config);
  if (crossSite) {
    return crossSite;
  }

  let email: string | undefined;
  try {
    email = normalizeEmail(emailRequestSchema.parse(await readJsonBody(request, 1000)).email);
  } catch {
    email = undefined;
  }
  if (!email) {
    return privateJson({ error: "邮箱格式不正确，请检查一下。" }, 400);
  }

  const source: string = requestSource(request);
  const database = sharedDatabase(config.databasePath);
  const code: string | undefined = sourceLimit.isBlocked(source)
    ? undefined
    : issueEmailCode(database, email);
  if (!code) {
    return privateJson({ error: "今天发送的登录邮件已达上限，请明天再试。" }, 429);
  }
  sourceLimit.record(source);
  try {
    await sendLoginMail(config.mail, email, code);
  } catch (error: unknown) {
    console.error("登录邮件没有发出：", error instanceof Error ? error.message : "unknown");
    if (error instanceof MailRefusedError) {
      discardLoginCode(database, code);
      return privateJson({ error: "登录邮件没有发出去，请稍后再试。" }, 503);
    }
    return privateJson({ error: "不确定登录邮件有没有发出去。请先看看邮箱，没收到再重试。" }, 503);
  }
  return privateJson({ ok: true });
}
