import { ShieldCheck, Utensils } from "lucide-react";
import Link from "next/link";
import { connection } from "next/server";
import { MealWorkbench } from "@/components/meal-workbench";
import { serverConfig } from "@/lib/server/runtime";

const SIGN_IN_NOTICES: Readonly<Record<string, string>> = {
  "google-failed": "没有完成 Google 登录。可以再试一次，或改用邮箱登录码。",
  "use-code": "这个 Google 账号的邮箱需要再确认一次，请用邮箱登录码登录。",
};

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ signin?: string | string[] }>;
}) {
  // The mode belongs to the running server, not to the machine that built the page.
  await connection();
  const config = serverConfig();
  const { mode } = config;
  const { signin } = await searchParams;
  return (
    <main className="app-shell">
      <header className="brand-bar">
        <a className="brand" href="#main-workbench" aria-label="MealNote首页">
          <span className="brand-mark" aria-hidden="true">
            <Utensils size={24} strokeWidth={1.8} />
          </span>
          <span>
            <strong>MealNote</strong>
            <small>记一餐，不记负担</small>
          </span>
        </a>
        <span className="privacy-note">
          <ShieldCheck size={17} aria-hidden="true" />
          {mode === "demo" ? "本地演示" : "用户之间互相隔离"}
        </span>
      </header>

      <section className="intro" aria-labelledby="page-title">
        <p className="eyebrow">为中餐而做的饮食记录</p>
        <h1 id="page-title">一句话，记下这一餐。</h1>
        <p>
          说“半碗米饭、三分之一盘番茄炒蛋”，先确认食物和份量，再由独立营养引擎计算合理范围。
        </p>
      </section>

      <MealWorkbench
        mode={mode}
        signInMethods={{
          email: config.mode === "cloud" && config.mail !== undefined,
          google: config.mode === "cloud" && config.google !== undefined,
        }}
        signInNotice={typeof signin === "string" ? SIGN_IN_NOTICES[signin] : undefined}
      />

      <footer className="site-footer">
        <p>V1 骨架 · AI 负责理解，Nutrition Engine 负责计算</p>
        {mode === "cloud" ? (
          <p>
            <Link href="/privacy">隐私与使用说明</Link>
          </p>
        ) : null}
      </footer>
    </main>
  );
}
