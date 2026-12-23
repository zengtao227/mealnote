import { ArrowRight, CircleUserRound } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import type { AccountUser } from "@/lib/storage/meal-store";

export interface SignInMethods {
  email: boolean;
  google: boolean;
}

interface AccountSignInProps {
  methods: SignInMethods;
  notice?: string;
  onSignedIn: (user: AccountUser) => void;
}

interface SignInAnswer {
  user?: AccountUser;
  error?: string;
}

export function AccountSignIn({ methods, notice, onSignedIn }: AccountSignInProps): ReactNode {
  const [step, setStep] = useState<"email" | "code">(methods.email ? "email" : "code");
  const [email, setEmail] = useState<string>("");
  const [sentTo, setSentTo] = useState<string | undefined>();
  const [code, setCode] = useState<string>("");
  const [error, setError] = useState<string | undefined>(notice);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  function showStep(next: "email" | "code"): void {
    setStep(next);
    setError(undefined);
  }

  async function send(path: string, body: object): Promise<SignInAnswer | undefined> {
    setIsSubmitting(true);
    setError(undefined);
    try {
      const response: Response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = (await response.json()) as SignInAnswer;
      if (response.ok) {
        return answer;
      }
      setError(answer.error ?? "登录失败，请重试。");
    } catch {
      setError("连接不上服务器，请检查网络后重试。");
    } finally {
      setIsSubmitting(false);
    }
    return undefined;
  }

  async function requestCode(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!email.trim()) {
      setError("请输入邮箱。");
      return;
    }
    if (await send("/api/auth/email", { email })) {
      setSentTo(email.trim());
      setCode("");
      showStep("code");
    }
  }

  async function submitCode(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!code.trim()) {
      setError("请输入登录码。");
      return;
    }
    const answer: SignInAnswer | undefined = await send("/api/auth/login", { code });
    if (answer?.user) {
      onSignedIn(answer.user);
    }
  }

  return (
    <section className="workbench sign-in-panel" id="main-workbench" aria-labelledby="account-login-title">
      <div className="section-heading">
        <span className="section-icon" aria-hidden="true">
          <CircleUserRound size={22} />
        </span>
        <div>
          <p className="step-kicker">免费使用，不用设密码</p>
          <h2 id="account-login-title">{step === "email" ? "用邮箱登录" : "输入登录码"}</h2>
        </div>
      </div>

      {step === "email" ? (
        <>
          <p className="helper-copy">第一次登录会自动建账号。别的用户看不到你的记录。</p>
          {methods.google ? (
            <>
              {/* A plain link: a prefetched one would start sign-ins nobody asked for. */}
              <a className="secondary-button google-button" href="/api/auth/google">
                用 Google 登录
              </a>
              <p className="sign-in-divider">或者用任意邮箱</p>
            </>
          ) : null}
          <form className="login-form" onSubmit={requestCode} noValidate>
            <label htmlFor="login-email">邮箱</label>
            <div className="inline-form">
              <input
                id="login-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="例如：name@example.com"
                autoComplete="email"
                maxLength={254}
              />
              <button className="primary-button" type="submit" disabled={isSubmitting}>
                {isSubmitting ? "正在发送…" : "发送登录码"}
                <ArrowRight size={18} aria-hidden="true" />
              </button>
            </div>
          </form>
        </>
      ) : (
        <>
          <p className="helper-copy">
            {sentTo ? `登录码已发到 ${sentTo}。没看到就找一下垃圾邮件。` : null}
            登录码 10 分钟内有效，只能用一次。
          </p>
          <form className="login-form" onSubmit={submitCode}>
            <label htmlFor="login-code">登录码</label>
            <div className="inline-form">
              <input
                id="login-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="例如：ABCD-2345"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={40}
              />
              <button className="primary-button" type="submit" disabled={isSubmitting}>
                {isSubmitting ? "正在登录…" : "登录"}
                <ArrowRight size={18} aria-hidden="true" />
              </button>
            </div>
          </form>
          {!methods.email && methods.google ? (
            <a className="secondary-button google-button" href="/api/auth/google">
              用 Google 登录
            </a>
          ) : null}
        </>
      )}
      {error ? <p className="inline-message error" role="alert">{error}</p> : null}
      {methods.email ? (
        <button
          className="text-button"
          type="button"
          onClick={() => showStep(step === "email" ? "code" : "email")}
        >
          {step === "email" ? "已经收到登录码" : "换个邮箱，或重新发送"}
        </button>
      ) : null}
    </section>
  );
}
