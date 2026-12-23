import { ArrowRight, CircleUserRound } from "lucide-react";
import { useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";

export interface AccountUser {
  id: string;
  display_name: string;
}

interface AccountSignInProps {
  notice?: string;
  onSignedIn: (user: AccountUser) => void;
}

export function AccountSignIn({ notice, onSignedIn }: AccountSignInProps): ReactNode {
  const [code, setCode] = useState<string>("");
  const [error, setError] = useState<string | undefined>(notice);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!code.trim()) {
      setError("请输入登录码。");
      return;
    }
    setIsSubmitting(true);
    setError(undefined);
    try {
      const response: Response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const body = (await response.json()) as { user?: AccountUser; error?: string };
      if (!response.ok || !body.user) {
        setError(body.error ?? "登录失败，请重试。");
        return;
      }
      onSignedIn(body.user);
    } catch {
      setError("连接不上服务器，请检查网络后重试。");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <section className="workbench sign-in-panel" id="main-workbench" aria-labelledby="account-login-title">
      <div className="section-heading">
        <span className="section-icon" aria-hidden="true">
          <CircleUserRound size={22} />
        </span>
        <div>
          <p className="step-kicker">仅限受邀用户</p>
          <h2 id="account-login-title">用登录码进入</h2>
        </div>
      </div>
      <p className="helper-copy">登录码由管理员发给你，10 分钟内有效，只能用一次。</p>
      <form className="login-form" onSubmit={submit}>
        <label htmlFor="login-code">登录码</label>
        <div className="inline-form">
          <input
            id="login-code"
            value={code}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setCode(event.target.value)}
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
      {error ? <p className="inline-message error" role="alert">{error}</p> : null}
    </section>
  );
}
