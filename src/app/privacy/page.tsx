import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { serverConfig } from "@/lib/server/runtime";

export const metadata: Metadata = { title: "隐私与使用说明｜MealNote" };

export default async function PrivacyPage(): Promise<ReactNode> {
  await connection();
  const config = serverConfig();
  const contact: string | undefined = config.mode === "cloud" ? config.contact : undefined;
  return (
    <main className="app-shell">
      <article className="workbench policy">
        <h1>隐私与使用说明</h1>
        <p>MealNote 是一个免费的个人饮食记录工具。更新日期：2026 年 12 月 24 日。</p>

        <h2 id="privacy">我们保存什么</h2>
        <ul>
          <li>你的邮箱，只用来登录和区分账号。用 Google 登录时，还会保存 Google 给你的账号编号。</li>
          <li>你保存的餐食：原话、食物、份量、时间和估算的营养值。</li>
          <li>登录状态，保存在浏览器的一个必要 cookie 里，90 天后到期。没有广告或统计 cookie。</li>
        </ul>

        <h2>谁能看到</h2>
        <ul>
          <li>别的用户看不到你的记录。网站管理员维护服务器和备份时，技术上能接触到这些数据。</li>
          <li>我们不出售数据，也不拿去做广告。</li>
          <li>发送登录码时，邮件服务商 Resend 会处理你的邮箱地址。</li>
          <li>语音输入由你的浏览器识别，有的浏览器会把声音发给它的厂商处理。我们只收到识别出的文字。</li>
          <li>选择用 Google 登录时，我们只向 Google 读取你的邮箱和账号编号，读不到邮件、联系人或密码。</li>
          <li>为防止滥用，登录时服务器会在内存里记下访问地址，用来计算最近 24 小时的次数；过期的在下次有人登录时清掉，不写入数据库。</li>
        </ul>

        <h2>保存多久，怎么删除</h2>
        <ul>
          <li>餐食可以随时在记录里自己删除。备份里的旧副本一般保留 90 天。</li>
          <li>
            想删除整个账号，请联系网站管理员{contact ? `：${contact}` : ""}。请用登录的邮箱联系，方便确认是你本人。
          </li>
        </ul>

        <h2 id="terms">使用说明</h2>
        <ul>
          <li>营养值是按食物和份量估算的范围，不是医疗或营养建议。有健康问题请咨询医生。</li>
          <li>服务免费提供，可能中断或停止，也不保证数据永不丢失。</li>
          <li>请只用自己的邮箱登录，不要滥用或攻击这个网站。</li>
        </ul>
        <p>
          <Link href="/">返回 MealNote</Link>
        </p>
      </article>
    </main>
  );
}
