import type { MailConfig } from "@/lib/server/config";

/** The provider said no, so nothing was sent. After any other failure the email may still arrive. */
export class MailRefusedError extends Error {}

/** Throws unless the provider accepted the message. Neither address nor code is logged. */
export async function sendLoginMail(mail: MailConfig, email: string, code: string): Promise<void> {
  const response: Response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${mail.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: `MealNote <${mail.from}>`,
      to: [email],
      subject: "MealNote 登录码",
      text: `你的登录码是：${code.slice(0, 4)}-${code.slice(4)}

10 分钟内有效，只能用一次。请不要告诉别人。
如果不是你在登录 MealNote，忽略这封邮件就行。`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const message: string = `mail provider answered ${response.status}`;
    throw response.status < 500 ? new MailRefusedError(message) : new Error(message);
  }
}
