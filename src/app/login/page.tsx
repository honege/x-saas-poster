"use client";

import { signIn, signOut, useSession, getCsrfToken } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, Suspense } from "react";
import Link from "next/link";

function LoginForm() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const registered = searchParams.get("registered");
  const errorParam = searchParams.get("error");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [sessionInvalidated, setSessionInvalidated] = useState(false);

  // 無効セッション判定（URLパラメータまたはSessionコールバックからの検知）
  const isInvalidSession =
    errorParam === "SessionExpired" ||
    errorParam === "invalid_session" ||
    Boolean((session as any)?.invalidUser);

  // 1. 無効セッション検知時: NextAuthセッションを破棄し、ログイン画面に留まる
  useEffect(() => {
    if (isInvalidSession && !sessionInvalidated) {
      setSessionInvalidated(true);
      setError("セッションの有効期限が切れたか、ユーザー情報が見つかりませんでした。再度ログインしてください。");
      signOut({ redirect: false }).catch((err) => {
        console.warn("[Login] signOut failed:", err);
      });
    }
  }, [isInvalidSession, sessionInvalidated]);

  // 2. 正常認証時のダッシュボード遷移: 無効セッション検知時は絶対に自動遷移しない
  useEffect(() => {
    if (isInvalidSession || sessionInvalidated || errorParam === "SessionExpired") {
      return;
    }

    if (status === "authenticated") {
      router.replace("/dashboard");
    }
  }, [status, router, isInvalidSession, sessionInvalidated, errorParam]);

  // 3. Prefetch dashboard route & warm CSRF token while user types credentials
  useEffect(() => {
    router.prefetch("/dashboard");
    getCsrfToken().catch(() => {});
  }, [router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) return;
    setIsLoading(true);
    setError("");

    const normalizedEmail = email.trim().toLowerCase();

    try {
      const res = await Promise.race([
        signIn("credentials", {
          email: normalizedEmail,
          password,
          redirect: false,
        }),
        new Promise<undefined>((_, reject) =>
          setTimeout(() => reject(new Error("LOGIN_TIMEOUT")), 15000)
        ),
      ]);

      if (!res || res.error) {
        setError("メールアドレスまたはパスワードが間違っています。");
        setIsLoading(false);
        return;
      }

      router.replace("/dashboard");
    } catch (err: any) {
      setError(
        err?.message === "LOGIN_TIMEOUT"
          ? "ログイン処理がタイムアウトしました。通信状況を確認して再度お試しください。"
          : "通信エラーが発生しました。再度お試しください。"
      );
      setIsLoading(false);
    }
  };

  if (status === "loading") {
    return <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>Loading...</div>;
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-dark)', padding: '20px' }}>
      <div className="glass-panel" style={{ width: '100%', maxWidth: '400px', padding: '40px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: '32px' }}>
          <div style={{ 
            width: '56px', height: '56px', 
            background: 'linear-gradient(135deg, #60a5fa, #34d399)', 
            borderRadius: '16px', 
            display: 'flex', alignItems: 'center', justifyContent: 'center', 
            color: 'white', fontWeight: '800', fontSize: '1.5rem',
            boxShadow: '0 10px 25px rgba(52, 211, 153, 0.35)',
            marginBottom: '14px'
          }}>
            XD
          </div>
          <h1 className="text-gradient" style={{ fontSize: '1.85rem', fontWeight: '800', letterSpacing: '0.5px', marginBottom: '6px' }}>X-Driver</h1>
          <p style={{ color: 'var(--text-muted)', textAlign: 'center', fontSize: '0.88rem' }}>X自動運用プラットフォーム</p>
        </div>

        {registered && (
          <div style={{ background: 'rgba(52, 211, 153, 0.1)', color: '#34d399', padding: '12px', borderRadius: '12px', marginBottom: '24px', fontSize: '0.9rem', textAlign: 'center' }}>
            登録が完了しました。ログインしてください。
          </div>
        )}

        {error && (
          <div style={{ background: 'rgba(248, 113, 113, 0.1)', color: '#f87171', padding: '12px', borderRadius: '12px', marginBottom: '24px', fontSize: '0.9rem', textAlign: 'center' }}>
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '20px', marginBottom: '24px' }}>
          <div>
            <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.9rem', color: '#e2e8f0' }}>メールアドレス</label>
            <div style={{ position: 'relative' }}>
              <div style={{ position: 'absolute', left: '16px', top: '50%', transform: 'translateY(-50%)', opacity: 0.5 }}>✉️</div>
              <input 
                type="email" 
                required 
                className="input-field" 
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                style={{ 
                  width: '100%', padding: '16px 16px 16px 48px', 
                  background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)', 
                  borderRadius: '12px', color: 'white', fontSize: '1rem',
                  outline: 'none', transition: 'all 0.2s'
                }}
              />
            </div>
          </div>
          <div>
            <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.9rem', color: '#e2e8f0' }}>パスワード</label>
            <div style={{ position: 'relative' }}>
              <div style={{ position: 'absolute', left: '16px', top: '50%', transform: 'translateY(-50%)', opacity: 0.5 }}>🔒</div>
              <input 
                type="password" 
                required 
                className="input-field" 
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                style={{ 
                  width: '100%', padding: '16px 16px 16px 48px', 
                  background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)', 
                  borderRadius: '12px', color: 'white', fontSize: '1rem',
                  outline: 'none', transition: 'all 0.2s'
                }}
              />
            </div>
          </div>
          
          <button type="submit" disabled={isLoading} style={{ 
            marginTop: '12px', width: '100%', padding: '14px', 
            background: 'linear-gradient(135deg, #60a5fa, #34d399)', 
            color: 'white', fontWeight: '700', fontSize: '1rem',
            borderRadius: '12px', border: 'none', cursor: 'pointer',
            boxShadow: '0 8px 25px rgba(52, 211, 153, 0.35)',
            transition: 'all 0.2s ease'
          }}>
            {isLoading ? 'ログイン中...' : 'ログイン'}
          </button>
        </form>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '24px' }}>
          <hr style={{ flex: 1, borderTop: '1px solid rgba(255,255,255,0.05)' }} />
          <span style={{ color: 'rgba(255,255,255,0.3)', fontSize: '0.8rem' }}>または</span>
          <hr style={{ flex: 1, borderTop: '1px solid rgba(255,255,255,0.05)' }} />
        </div>

        <button 
          type="button"
          onClick={() => signIn('google')}
          style={{ width: '100%', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px', marginBottom: '32px', padding: '16px', borderRadius: '12px', fontSize: '1rem', cursor: 'pointer', transition: 'all 0.2s' }}
        >
          <img src="https://www.svgrepo.com/show/475656/google-color.svg" alt="Google" width="20" height="20" />
          Googleでログイン
        </button>

        <div style={{ textAlign: 'center', fontSize: '0.95rem' }}>
          <Link href="/register" style={{ color: 'var(--text-muted)', textDecoration: 'underline', textUnderlineOffset: '4px' }}>無料でアカウント作成</Link>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>Loading...</div>}>
      <LoginForm />
    </Suspense>
  );
}
