'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';

export default function RegisterPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError('');

    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      if (res.ok) {
        // Redirect to login after successful registration
        router.push('/login?registered=true');
      } else {
        const data = await res.json();
        setError(data.error || '登録に失敗しました');
      }
    } catch (err) {
      setError('サーバーエラーが発生しました');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-dark)', padding: '20px' }}>
      <div className="glass-panel" style={{ width: '100%', maxWidth: '400px', padding: '40px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: '32px' }}>
          <div style={{ 
            width: '64px', height: '64px', 
            background: 'linear-gradient(135deg, #60a5fa, #34d399)', 
            borderRadius: '16px', 
            display: 'flex', alignItems: 'center', justifyContent: 'center', 
            color: 'white', fontWeight: '900', fontSize: '1.8rem',
            boxShadow: '0 10px 25px rgba(52, 211, 153, 0.4)',
            marginBottom: '16px'
          }}>
            XD
          </div>
          <h1 style={{ fontSize: '2rem', fontWeight: '800', background: 'linear-gradient(to right, #60a5fa, #34d399)', WebkitBackgroundClip: 'text', color: 'transparent', letterSpacing: '1px', marginBottom: '8px' }}>X-Driver</h1>
          <p style={{ color: 'var(--text-muted)', textAlign: 'center', fontSize: '0.95rem' }}>X自動運用プラットフォーム</p>
        </div>
        
        {error && <div style={{ background: 'rgba(239,68,68,0.1)', color: '#f87171', padding: '12px', borderRadius: '12px', marginBottom: '24px', fontSize: '0.9rem', textAlign: 'center' }}>{error}</div>}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '20px', marginBottom: '24px' }}>
          <div>
            <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.9rem', color: '#e2e8f0' }}>メールアドレス</label>
            <div style={{ position: 'relative' }}>
              <div style={{ position: 'absolute', left: '16px', top: '50%', transform: 'translateY(-50%)', opacity: 0.5 }}>✉️</div>
              <input 
                type="email" 
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                style={{ 
                  width: '100%', padding: '16px 16px 16px 48px', 
                  background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)', 
                  borderRadius: '12px', color: 'white', fontSize: '1rem',
                  outline: 'none', transition: 'all 0.2s'
                }}
                placeholder="you@example.com"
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
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                style={{ 
                  width: '100%', padding: '16px 16px 16px 48px', 
                  background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)', 
                  borderRadius: '12px', color: 'white', fontSize: '1rem',
                  outline: 'none', transition: 'all 0.2s'
                }}
                placeholder="••••••••"
              />
            </div>
          </div>

          <button 
            type="submit"
            disabled={isLoading}
            style={{ 
              marginTop: '16px', width: '100%', padding: '16px', 
              background: 'linear-gradient(135deg, #60a5fa, #34d399)', 
              color: 'white', fontWeight: 'bold', fontSize: '1.1rem',
              borderRadius: '12px', border: 'none', cursor: 'pointer',
              boxShadow: '0 8px 25px rgba(52, 211, 153, 0.4)',
              transition: 'all 0.2s ease'
            }}
          >
            {isLoading ? '登録中...' : '登録する'}
          </button>
        </form>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '24px' }}>
          <hr style={{ flex: 1, borderTop: '1px solid rgba(255,255,255,0.05)' }} />
          <span style={{ color: 'rgba(255,255,255,0.3)', fontSize: '0.8rem' }}>または</span>
          <hr style={{ flex: 1, borderTop: '1px solid rgba(255,255,255,0.05)' }} />
        </div>

        <button 
          type="button"
          onClick={() => { /* signIn('google') assuming it's available or will just redirect to login for now */ router.push('/login'); }}
          style={{ width: '100%', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px', marginBottom: '32px', padding: '16px', borderRadius: '12px', fontSize: '1rem', cursor: 'pointer', transition: 'all 0.2s' }}
        >
          <img src="https://www.svgrepo.com/show/475656/google-color.svg" alt="Google" width="20" height="20" />
          Googleで登録
        </button>

        <div style={{ textAlign: 'center', fontSize: '0.95rem' }}>
          <Link href="/login" style={{ color: 'var(--text-muted)', textDecoration: 'underline', textUnderlineOffset: '4px' }}>すでにアカウントをお持ちの方（ログイン）</Link>
        </div>
      </div>
    </div>
  );
}
