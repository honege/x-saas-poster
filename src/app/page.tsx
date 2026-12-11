import Link from 'next/link';

export default function Home() {
  return (
    <main className="container">
      {/* JSON-LD Structured Data for SEO */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "SoftwareApplication",
            "name": "X-Driver",
            "operatingSystem": "All",
            "applicationCategory": "BusinessApplication",
            "offers": {
              "@type": "AggregateOffer",
              "priceCurrency": "JPY",
              "lowPrice": "0",
              "highPrice": "3980",
              "offerCount": "5"
            },
            "description": "X(旧Twitter)の自動投稿・自動運転システム。複数アカウント一括管理や自動追撃リプライ、引用投稿機能などを提供します。"
          })
        }}
      />

      {/* 1. Hero Section */}
      <section className="hero-section">

        <h1 className="hero-title" style={{ padding: '0 16px' }}>
          X収益化を完全自動化する<br />
          最強の<span className="hero-highlight">自動運転システム</span>
        </h1>
        
        {/* 1. Proof of "最強" */}
        <ul className="proof-grid">
          <li className="glass-panel" style={{ padding: '8px 12px', borderRadius: '30px', fontSize: '1rem', fontWeight: 'bold', color: '#fff', border: '1px solid rgba(255,255,255,0.2)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '64px' }}>
            <span style={{ whiteSpace: 'nowrap' }}>✓ 30アカ一括管理</span>
            <span style={{ fontSize: '0.65rem', color: 'var(--accent)', marginTop: '2px', fontWeight: 'normal', whiteSpace: 'nowrap' }}>※マスタープラン時</span>
          </li>
          <li className="glass-panel" style={{ padding: '8px 12px', borderRadius: '30px', fontSize: '1rem', fontWeight: 'bold', color: '#fff', border: '1px solid rgba(255,255,255,0.2)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '64px' }}>
            <span style={{ whiteSpace: 'nowrap' }}>✓ 1000件CSVストック</span>
            <span style={{ fontSize: '0.65rem', color: 'var(--accent)', marginTop: '2px', fontWeight: 'normal', whiteSpace: 'nowrap' }}>※マスタープラン時</span>
          </li>
          <li className="glass-panel" style={{ padding: '8px 12px', borderRadius: '30px', fontSize: '1rem', fontWeight: 'bold', color: '#fff', border: '1px solid rgba(255,255,255,0.2)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '64px' }}>
            <span style={{ whiteSpace: 'nowrap' }}>✓ バズ自動検知</span>
          </li>
          <li className="glass-panel" style={{ padding: '8px 12px', borderRadius: '30px', fontSize: '1rem', fontWeight: 'bold', color: '#fff', border: '1px solid rgba(255,255,255,0.2)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '64px' }}>
            <span style={{ whiteSpace: 'nowrap' }}>✓ 24時間フル稼働</span>
          </li>
        </ul>

        <div className="hero-buttons">
          <Link href="/login" className="btn btn-primary" style={{ padding: '16px 40px', fontSize: '1.2rem', boxShadow: '0 0 20px rgba(16,185,129,0.4)' }}>
            今すぐ無料で始める
          </Link>
          <a href="#features" className="btn" style={{ padding: '16px 32px', fontSize: '1.2rem', background: 'rgba(255,255,255,0.1)' }}>
            機能を見る
          </a>
        </div>

        <div className="video-placeholder" style={{ width: '100%', maxWidth: '900px', aspectRatio: '16/9', background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(10px)', borderRadius: '24px', border: '1px solid var(--border-light)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', boxShadow: '0 20px 40px rgba(0,0,0,0.4)' }}>
          <div style={{ fontSize: '4rem', marginBottom: '16px', opacity: '0.8' }}>▶️</div>
          <p className="video-placeholder-text" style={{ color: 'var(--text-main)', fontWeight: 'bold', lineHeight: '1.6', textAlign: 'center' }}>
            15秒で<br/>
            <span style={{ color: 'var(--accent)', display: 'inline-block' }}>初期設定 ↓ 投稿 ↓ 収益まで</span><br/>
            全部見れます
          </p>
        </div>
      </section>

      {/* 5. Target Audience (誰向け？) */}
      <section id="target" className="landing-section" style={{ background: 'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(16,185,129,0.05) 100%)' }}>

        <h2 className="section-title">こんな方におすすめです</h2>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '20px', maxWidth: '1000px', margin: '0 auto' }}>
          <div className="glass-panel" style={{ padding: '24px', textAlign: 'center', borderLeft: '4px solid var(--primary)' }}>
            <div style={{ fontSize: '2rem', marginBottom: '12px' }}>🔗</div>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 'bold' }}>アフィリエイト</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginTop: '8px', wordBreak: 'keep-all' }}>リンク誘導を極限まで効率化したい</p>
          </div>
          <div className="glass-panel" style={{ padding: '24px', textAlign: 'center', borderLeft: '4px solid #FE2C55' }}>
            <div style={{ fontSize: '2rem', marginBottom: '12px' }}>📱</div>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 'bold' }}>TikTok・他SNS誘導</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginTop: '8px', wordBreak: 'keep-all' }}>Xから別媒体へアクセスを流したい</p>
          </div>
          <div className="glass-panel" style={{ padding: '24px', textAlign: 'center', borderLeft: '4px solid #8b5cf6' }}>
            <div style={{ fontSize: '2rem', marginBottom: '12px' }}>🤖</div>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 'bold' }}>AI運用</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginTop: '8px', wordBreak: 'keep-all' }}>コンテンツ生成も投稿も自動化したい</p>
          </div>
          <div className="glass-panel" style={{ padding: '24px', textAlign: 'center', borderLeft: '4px solid #f59e0b' }}>
            <div style={{ fontSize: '2rem', marginBottom: '12px' }}>👥</div>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 'bold' }}>複数アカウント運用</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginTop: '8px', wordBreak: 'keep-all' }}>数十個のアカウントを手動で回すのが限界</p>
          </div>
          <div className="glass-panel" style={{ padding: '24px', textAlign: 'center', borderLeft: '4px solid #3b82f6' }}>
            <div style={{ fontSize: '2rem', marginBottom: '12px' }}>💼</div>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 'bold' }}>副業プレイヤー</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginTop: '8px', wordBreak: 'keep-all' }}>本業中に全自動で稼働させておきたい</p>
          </div>
          <div className="glass-panel" style={{ padding: '24px', textAlign: 'center', borderLeft: '4px solid #10b981' }}>
            <div style={{ fontSize: '2rem', marginBottom: '12px' }}>💰</div>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 'bold' }}>X収益化プロ</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginTop: '8px', wordBreak: 'keep-all' }}>インプレッションを極大化させたい</p>
          </div>
        </div>
      </section>

      {/* Features */}
      <section id="features" className="landing-section">
        <h2 className="section-title">選ばれる5つの理由</h2>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '30px' }}>
          
          <div className="glass-panel text-center" style={{ borderColor: 'rgba(16,185,129,0.3)', background: 'rgba(16,185,129,0.03)', flex: '1 1 320px', maxWidth: '380px' }}>
            <div style={{ fontSize: '2rem', marginBottom: '16px' }}>📱</div>
            <h3 style={{ fontSize: '1.5rem', marginBottom: '8px', color: 'var(--text-main)', fontWeight: 'bold' }}>
              <span style={{ display: 'inline-block' }}>30アカウント</span><wbr/><span style={{ display: 'inline-block' }}>同時管理</span>
            </h3>
            <p style={{ fontSize: '0.8rem', color: 'var(--accent)', marginBottom: '16px' }}>※マスタープラン限定</p>
            <ul style={{ color: 'var(--text-muted)', lineHeight: '2', listStyle: 'none', paddingLeft: '0', fontSize: '1rem', textAlign: 'left', display: 'inline-block' }}>
              <li><span style={{ color: 'var(--accent)', marginRight: '8px' }}>✓</span>ログイン切替 一切不要</li>
              <li><span style={{ color: 'var(--accent)', marginRight: '8px' }}>✓</span>クラウドで24時間完全稼働</li>
              <li><span style={{ color: 'var(--accent)', marginRight: '8px' }}>✓</span>スマホ1台で完結のUI</li>
              <li><span style={{ color: 'var(--accent)', marginRight: '8px' }}>✓</span>大規模な複数アカウント運用をサポート</li>
            </ul>
          </div>

          <div className="glass-panel text-center" style={{ flex: '1 1 320px', maxWidth: '380px' }}>
            <div style={{ fontSize: '2rem', marginBottom: '16px' }}>🔄</div>
            <h3 style={{ fontSize: '1.5rem', marginBottom: '16px', color: 'var(--text-main)', fontWeight: 'bold' }}>
              <span style={{ display: 'inline-block' }}>自動引用投稿</span>
            </h3>
            <p style={{ color: 'var(--text-muted)', lineHeight: '1.6', textAlign: 'left' }}>
              指定したターゲットアカウントの過去の投稿から、エンゲージメント（いいね数など）の高いものを自動抽出し、自然なランダム間隔で引用リポストを実行します。
            </p>
          </div>

          <div className="glass-panel text-center" style={{ flex: '1 1 320px', maxWidth: '380px' }}>
            <div style={{ fontSize: '2rem', marginBottom: '16px' }}>⚡</div>
            <h3 style={{ fontSize: '1.5rem', marginBottom: '8px', color: 'var(--text-main)', fontWeight: 'bold' }}>
              <span style={{ display: 'inline-block' }}>1000件を30秒で</span><wbr/><span style={{ display: 'inline-block' }}>（CSV）</span>
            </h3>
            <p style={{ fontSize: '0.8rem', color: 'var(--accent)', marginBottom: '16px' }}>※マスタープラン限定</p>
            <p style={{ color: 'var(--text-muted)', lineHeight: '1.6', textAlign: 'left' }}>
              大量の投稿データを手作業で入力する手間を省きます。Excel等で作成したCSVファイルから、数百件規模の投稿ストックをワンクリックで一括インポート可能な業務効率化機能を備えています。
            </p>
          </div>

          <div className="glass-panel text-center" style={{ flex: '1 1 320px', maxWidth: '380px' }}>
            <div style={{ fontSize: '2rem', marginBottom: '16px' }}>📝</div>
            <h3 style={{ fontSize: '1.3rem', fontWeight: 'bold', marginBottom: '16px', color: 'var(--text-main)' }}>
              <span style={{ display: 'inline-block' }}>単発ランダム</span><wbr/><span style={{ display: 'inline-block' }}>自動投稿</span>
            </h3>
            <p style={{ color: 'var(--text-muted)', lineHeight: '1.6', fontSize: '0.95rem', textAlign: 'left' }}>
              引用リポスト機能とは独立して、事前に登録したテキストを設定したランダム間隔で自動配信する機能を搭載。アカウントの稼働状況を自然かつアクティブに維持します。
            </p>
          </div>

          <div className="glass-panel text-center" style={{ flex: '1 1 320px', maxWidth: '380px' }}>
            <div style={{ fontSize: '2rem', marginBottom: '16px' }}>🛡️</div>
            <h3 style={{ fontSize: '1.3rem', fontWeight: 'bold', marginBottom: '16px', color: 'var(--text-main)' }}>
              <span style={{ display: 'inline-block' }}>API制限オーバー</span><wbr/><span style={{ display: 'inline-block' }}>防止機能</span>
            </h3>
            <p style={{ color: 'var(--text-muted)', lineHeight: '1.6', fontSize: '0.95rem', textAlign: 'left' }}>
              Xの無料API利用上限（月間1500件）の超過を防ぐため、1日あたりの最大実行回数を自動制御するセーフティ機能を搭載。意図せぬAPI制限リスクを抑えます。
            </p>
            <p style={{ color: '#ef4444', fontSize: '0.8rem', marginTop: '12px', lineHeight: '1.4', textAlign: 'left' }}>
              ※注意：本機能はAPI制限を防ぐためのものであり、アカウントの凍結を完全に防ぐものではありません。過度なアフィリエイトリンクの連続投稿や、Xの利用規約に違反するスパム的な運用を行った場合、ペナルティ（凍結やシャドウバン）を受ける可能性があります。
            </p>
          </div>

        </div>
      </section>

      {/* LINE Lead Generation Section */}
      <section id="line-cta" className="landing-section" style={{
        background: 'linear-gradient(135deg, rgba(6,199,85,0.02) 0%, rgba(6,199,85,0.08) 100%)',
        borderRadius: '24px',
        border: '1px solid rgba(6,199,85,0.15)',
        padding: '40px 24px',
        margin: '40px auto',
        maxWidth: '900px',
        boxShadow: '0 10px 30px rgba(6,199,85,0.05)',
        backdropFilter: 'blur(10px)'
      }}>
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
          gap: '32px',
          alignItems: 'center'
        }}>
          {/* Left Side: Copy */}
          <div style={{ textAlign: 'left' }}>
            <h2 style={{
              fontSize: '2rem',
              fontWeight: 'bold',
              lineHeight: '1.4',
              color: '#fff',
              marginBottom: '16px'
            }}>
              <span style={{ display: 'inline-block' }}>ツールキング</span>
              <span style={{ display: 'inline-block' }}><span style={{ color: '#06C755' }}>公式LINE</span>先行登録</span>
            </h2>
            <div style={{
              color: 'var(--text-muted)',
              fontSize: '1rem',
              lineHeight: '1.6',
              marginBottom: '24px'
            }}>
              <p style={{ marginBottom: '8px' }}>
                <span style={{ display: 'inline-block' }}>正式リリース時に</span>
                <span style={{ display: 'inline-block' }}>最優先でご案内します。</span>
              </p>
              <p>
                <span style={{ display: 'inline-block' }}>さらに、公式LINE登録者限定で</span>
                <span style={{ display: 'inline-block' }}><span style={{ color: '#fbbf24', fontWeight: 'bold' }}>永久割引クーポン</span>を</span>
                <span style={{ display: 'inline-block' }}>配布予定！</span>
              </p>
            </div>

            <div style={{
              background: 'rgba(0,0,0,0.4)',
              border: '1px solid rgba(6,199,85,0.2)',
              borderRadius: '16px',
              padding: '20px',
              marginBottom: '24px',
              maxWidth: '380px'
            }}>
              <p style={{ fontWeight: 'bold', color: '#fff', marginBottom: '12px', borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '8px', fontSize: '0.95rem', textAlign: 'center' }}>
                公式LINE登録で受け取れる限定特典
              </p>
              <ul style={{
                listStyle: 'none',
                paddingLeft: '0',
                margin: '0',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px'
              }}>
                <li style={{ display: 'flex', alignItems: 'center', fontSize: '0.95rem', color: '#e2e8f0', fontWeight: 'bold' }}>
                  <span style={{ color: '#06C755', marginRight: '8px', fontWeight: 'bold' }}>✓</span> β版優先案内
                </li>
                <li style={{ display: 'flex', alignItems: 'center', fontSize: '0.95rem', color: '#e2e8f0', fontWeight: 'bold' }}>
                  <span style={{ color: '#06C755', marginRight: '8px', fontWeight: 'bold' }}>✓</span> リリース通知
                </li>
                <li style={{ display: 'flex', alignItems: 'center', fontSize: '0.95rem', color: '#e2e8f0', fontWeight: 'bold' }}>
                  <span style={{ color: '#06C755', marginRight: '8px', fontWeight: 'bold' }}>✓</span> 限定クーポン
                </li>
              </ul>
            </div>
          </div>

          {/* Right Side: QR & Button */}
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(255,255,255,0.02)',
            border: '1px solid rgba(255,255,255,0.05)',
            padding: '24px',
            borderRadius: '20px',
            boxShadow: 'inset 0 0 20px rgba(255,255,255,0.01)'
          }}>
            <div style={{
              position: 'relative',
              width: '160px',
              height: '160px',
              background: '#fff',
              padding: '8px',
              borderRadius: '16px',
              boxShadow: '0 0 20px rgba(6,199,85,0.2)',
              marginBottom: '20px'
            }}>
              <img
                src="/line-qr.png"
                alt="X-Driver Official LINE QR Code"
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  borderRadius: '8px'
                }}
              />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px', width: '100%' }}>
              <div style={{ color: '#fbbf24', fontWeight: 'bold', fontSize: '0.85rem', letterSpacing: '0.1em', textAlign: 'center' }}>
                ★★★★★ β版参加受付中
              </div>
              <a
                href="https://line.me/R/ti/p/@your-id"
                target="_blank"
                rel="noopener noreferrer"
                className="btn"
                style={{
                  background: '#06C755',
                  color: '#fff',
                  fontWeight: 'bold',
                  padding: '14px 28px',
                  borderRadius: '30px',
                  boxShadow: '0 4px 15px rgba(6,199,85,0.3)',
                  textDecoration: 'none',
                  textAlign: 'center',
                  transition: 'transform 0.2s, box-shadow 0.2s',
                  width: '100%',
                  maxWidth: '260px'
                }}
              >
                公式LINEを友だち追加
              </a>
              <p style={{ color: 'var(--text-muted)', fontSize: '0.8rem', marginTop: '4px' }}>
                クリックして友だち追加
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Pricing at Bottom */}
      <section id="pricing" className="landing-section">
        <div style={{ textAlign: 'center', marginBottom: '50px' }} className="pricing-header">
          <h2 className="section-title" style={{ marginBottom: '16px' }}>さあ、自動化を始めましょう</h2>
          <p style={{ color: 'var(--text-muted)', fontSize: '1.1rem' }}>あなたに合わせた最適なプラン</p>
        </div>

        <div style={{ 
          display: 'grid', 
          gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', 
          gap: '16px',
          alignItems: 'stretch'
        }}>
          
          {/* Trial Plan */}
          <div className="glass-panel" style={{ display: 'flex', flexDirection: 'column', padding: '24px 20px', border: '1px solid rgba(255,255,255,0.1)' }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 'bold', marginBottom: '16px', color: '#d1d5db' }}>トライアル</h3>
            <div style={{ fontSize: '2rem', fontWeight: 'bold', marginBottom: '16px' }}>0円</div>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginBottom: '24px' }}>最大1アカウントまで</p>
            <Link href="/pricing" className="btn" style={{ background: '#374151', color: 'white', marginTop: 'auto', textAlign: 'center', width: '100%', padding: '12px' }}>詳細・登録</Link>
          </div>

          {/* Lite Plan */}
          <div className="glass-panel" style={{ display: 'flex', flexDirection: 'column', padding: '24px 20px', border: '1px solid rgba(255,255,255,0.1)' }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 'bold', marginBottom: '16px', color: '#60a5fa' }}>ライト</h3>
            <div style={{ fontSize: '2rem', fontWeight: 'bold', marginBottom: '16px' }}>¥980<span style={{ fontSize: '1rem', color: 'var(--text-muted)' }}>/月</span></div>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginBottom: '24px' }}>最大3アカウントまで</p>
            <Link href="/pricing" className="btn" style={{ background: '#2563eb', color: 'white', marginTop: 'auto', textAlign: 'center', width: '100%', padding: '12px' }}>詳細・登録</Link>
          </div>

          {/* Standard Plan */}
          <div className="glass-panel" style={{ display: 'flex', flexDirection: 'column', padding: '24px 20px', border: '1px solid rgba(139, 92, 246, 0.3)', background: 'rgba(139, 92, 246, 0.05)', position: 'relative' }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 'bold', marginBottom: '16px', color: '#a78bfa' }}>スタンダード</h3>
            <div style={{ fontSize: '2rem', fontWeight: 'bold', marginBottom: '16px' }}>¥1,980<span style={{ fontSize: '1rem', color: 'var(--text-muted)' }}>/月</span></div>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginBottom: '24px' }}>最大10アカウントまで</p>
            <Link href="/pricing" className="btn" style={{ background: '#7c3aed', color: 'white', marginTop: 'auto', textAlign: 'center', width: '100%', padding: '12px', boxShadow: '0 0 15px rgba(124, 58, 237, 0.5)' }}>詳細・登録</Link>
          </div>

          {/* Premium Plan */}
          <div className="glass-panel" style={{ display: 'flex', flexDirection: 'column', padding: '24px 20px', border: '1px solid rgba(255,255,255,0.1)' }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 'bold', marginBottom: '16px', color: '#34d399' }}>プレミアム</h3>
            <div style={{ fontSize: '2rem', fontWeight: 'bold', marginBottom: '16px' }}>¥2,980<span style={{ fontSize: '1rem', color: 'var(--text-muted)' }}>/月</span></div>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginBottom: '24px' }}>最大20アカウントまで</p>
            <Link href="/pricing" className="btn" style={{ background: '#059669', color: 'white', marginTop: 'auto', textAlign: 'center', width: '100%', padding: '12px' }}>詳細・登録</Link>
          </div>

          {/* Master Plan */}
          <div className="glass-panel" style={{ display: 'flex', flexDirection: 'column', padding: '24px 20px', border: '1px solid rgba(255,255,255,0.1)' }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 'bold', marginBottom: '16px', color: '#fbbf24' }}>マスター</h3>
            <div style={{ fontSize: '2rem', fontWeight: 'bold', marginBottom: '16px' }}>¥3,980<span style={{ fontSize: '1rem', color: 'var(--text-muted)' }}>/月</span></div>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginBottom: '24px' }}>最大30アカウントまで</p>
            <Link href="/pricing" className="btn" style={{ background: '#d97706', color: 'white', marginTop: 'auto', textAlign: 'center', width: '100%', padding: '12px' }}>詳細・登録</Link>
          </div>

        </div>
      </section>

    </main>
  );
}
