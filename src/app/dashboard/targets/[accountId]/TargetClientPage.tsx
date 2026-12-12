'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAccount } from '@/components/AccountContext';
import { PostCopyImporterPanel } from '@/components/stock/PostCopyImporterPanel';

export default function TargetClientPage({ account, initialTargets }: { account: any, initialTargets: any[] }) {
  const router = useRouter();
  const { accounts } = useAccount();
  const [targets, setTargets] = useState(initialTargets);
  
  // Settings State
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(account.autoReplyEnabled);
  const [replyTemplate, setReplyTemplate] = useState(account.replyTemplate || '');
  const [isSaving, setIsSaving] = useState(false);

  // New Target State
  const [newHandle, setNewHandle] = useState('');
  const [minLikes, setMinLikes] = useState(1000);
  const [isAdding, setIsAdding] = useState(false);
  const [fetchingMap, setFetchingMap] = useState<Record<string, boolean>>({});

  const fetchTweets = async (targetId: string) => {
    setFetchingMap(prev => ({ ...prev, [targetId]: true }));
    try {
      const res = await fetch(`/api/accounts/${account.id}/targets/fetch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetId })
      });
      const data = await res.json();
      if (res.ok) {
        alert(data.message || '取得に成功しました。');
      } else {
        alert(data.error || '取得に失敗しました。');
      }
    } catch (err) {
      console.error(err);
      alert('エラーが発生しました。');
    } finally {
      setFetchingMap(prev => ({ ...prev, [targetId]: false }));
    }
  };

  const saveSettings = async () => {
    setIsSaving(true);
    try {
      const res = await fetch(`/api/accounts/${account.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          autoReplyEnabled,
          replyTemplate,
        })
      });
      if (res.ok) {
        alert('設定を保存しました。');
        router.refresh();
      } else {
        alert('保存に失敗しました。');
      }
    } catch (err) {
      console.error(err);
      alert('エラーが発生しました。');
    } finally {
      setIsSaving(false);
    }
  };

  const addTarget = async () => {
    if (!newHandle.trim()) return;
    setIsAdding(true);
    try {
      let cleanHandle = newHandle.trim().replace('@', '');
      const res = await fetch(`/api/targets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          xAccountId: account.id,
          handle: cleanHandle,
          minLikesFilter: minLikes
        })
      });
      if (res.ok) {
        setNewHandle('');
        router.refresh();
        // Since we don't have the returned object easily mapped without parsing, we can just reload the page data
        window.location.reload();
      } else {
        alert('追加に失敗しました。');
      }
    } catch (err) {
      console.error(err);
      alert('エラーが発生しました。');
    } finally {
      setIsAdding(false);
    }
  };

  const deleteTarget = async (targetId: string) => {
    if (!confirm('本当に削除しますか？')) return;
    try {
      const res = await fetch(`/api/targets?id=${targetId}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setTargets(targets.filter(t => t.id !== targetId));
      }
    } catch (err) {
      console.error(err);
      alert('削除に失敗しました。');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Auto-Threads Ported Post Copy & Batch Stock Importer (Phase 8-44) */}
      <div
        className="glass-panel"
        style={{
          padding: '20px',
          borderRadius: '12px',
          background: 'linear-gradient(135deg, rgba(124, 58, 237, 0.12), rgba(15, 23, 42, 0.6))',
          border: '1px solid rgba(139, 92, 246, 0.35)',
        }}
      >
        <PostCopyImporterPanel
          currentAccountId={account.id}
          accounts={
            accounts && accounts.length > 0
              ? accounts.map((a) => ({ id: a.id, handle: a.handle }))
              : [{ id: account.id, handle: account.handle }]
          }
        />
      </div>

      {/* Auto-Quote Workflow Overview (Master Spec) */}
      <div className="glass-panel" style={{ padding: '24px', borderRadius: '12px', background: 'rgba(59, 130, 246, 0.08)', border: '1px solid rgba(59, 130, 246, 0.3)' }}>
        <h2 style={{ fontSize: '1.25rem', fontWeight: 'bold', color: '#60a5fa', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '8px' }}>
          🎯 自動引用ポスト（Twilia型・引用自動化ワークフロー）
        </h2>
        <p style={{ fontSize: '0.9rem', color: 'rgba(255,255,255,0.85)', lineHeight: '1.6', marginBottom: '16px' }}>
          インフルエンサーや同ジャンルのアカウントを登録しておくと、スケジュール時刻にシステムが登録アカウントから<strong>ランダム抽選</strong>し、選ばれたアカウントのツイートを自動で引用ポストします。
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '16px' }}>
          <div style={{ background: 'rgba(0,0,0,0.3)', padding: '12px', borderRadius: '8px', fontSize: '0.85rem' }}>
            <div style={{ color: '#60a5fa', fontWeight: 'bold', marginBottom: '4px' }}>① アカウント登録</div>
            <div style={{ color: 'var(--text-muted)' }}>引用したいターゲットを複数登録（下記フォーム）</div>
          </div>
          <div style={{ background: 'rgba(0,0,0,0.3)', padding: '12px', borderRadius: '8px', fontSize: '0.85rem' }}>
            <div style={{ color: '#60a5fa', fontWeight: 'bold', marginBottom: '4px' }}>② 時刻スケジュール</div>
            <div style={{ color: 'var(--text-muted)' }}>例: 12:00（新着順）や 22:00（古い順）を設定</div>
          </div>
          <div style={{ background: 'rgba(0,0,0,0.3)', padding: '12px', borderRadius: '8px', fontSize: '0.85rem' }}>
            <div style={{ color: '#60a5fa', fontWeight: 'bold', marginBottom: '4px' }}>③ ランダム抽選 & 引用</div>
            <div style={{ color: 'var(--text-muted)' }}>登録一覧から均等にランダム選定し、未引用ツイートを投稿</div>
          </div>
          <div style={{ background: 'rgba(0,0,0,0.3)', padding: '12px', borderRadius: '8px', fontSize: '0.85rem' }}>
            <div style={{ color: '#10b981', fontWeight: 'bold', marginBottom: '4px' }}>④ API費用抑制</div>
            <div style={{ color: 'var(--text-muted)' }}>取得上限5件($0.025)・xUserId永続化でID解決費用($0.005)ゼロ</div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
          <a href={`/dashboard/settings/${account.id}#schedule`} className="btn" style={{ background: 'rgba(139, 92, 246, 0.2)', color: '#c4b5fd', border: '1px solid rgba(139, 92, 246, 0.4)', padding: '8px 16px', borderRadius: '6px', fontSize: '0.85rem' }}>
            ⏰ 引用投稿の実行時刻を設定する（スケジュール管理へ）
          </a>
          <a href={`/dashboard/accounts/${account.id}/queue`} className="btn" style={{ background: 'rgba(245, 158, 11, 0.2)', color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.4)', padding: '8px 16px', borderRadius: '6px', fontSize: '0.85rem' }}>
            🚀 ジョブキュー & 運行管理を確認する
          </a>
        </div>
      </div>

      {/* Settings Panel */}
      <div className="glass-panel" style={{ padding: '24px', borderRadius: '12px' }}>
        <h2 style={{ fontSize: '1.25rem', fontWeight: 'bold', marginBottom: '16px' }}>自動リプライ設定（アフィリエイト定型文）</h2>
        
        <div style={{ display: 'flex', gap: '24px', marginBottom: '24px', flexWrap: 'wrap' }}>
          
          <div style={{ flex: '1 1 200px' }}>
            <label style={{ display: 'block', marginBottom: '8px', color: 'var(--text-muted)' }}>追撃リプライ（自動）</label>
            <button 
              onClick={() => setAutoReplyEnabled(!autoReplyEnabled)}
              style={{
                width: '100%',
                padding: '12px',
                borderRadius: '8px',
                border: 'none',
                background: autoReplyEnabled ? 'rgba(59, 130, 246, 0.2)' : 'rgba(255,255,255,0.05)',
                color: autoReplyEnabled ? '#3b82f6' : 'white',
                fontWeight: 'bold',
                cursor: 'pointer'
              }}
            >
              {autoReplyEnabled ? '稼働中 (ON)' : '停止中 (OFF)'}
            </button>
          </div>

          <div style={{ flex: '2 1 400px' }}>
            <label style={{ display: 'block', marginBottom: '8px', color: 'var(--text-muted)' }}>リプライ定型文</label>
            <textarea 
              value={replyTemplate} 
              onChange={e => setReplyTemplate(e.target.value)}
              placeholder="ここにアフィリエイトリンクや定型文を入力..."
              className="form-input"
              style={{ 
                width: '100%', 
                minHeight: '120px',
                padding: '12px', 
                borderRadius: '8px', 
                background: 'rgba(0,0,0,0.3)', 
                border: '1px solid rgba(255,255,255,0.1)', 
                color: 'white',
                resize: 'vertical'
              }}
            />
            <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '8px' }}>
              ※ターゲットのツイートがバズった（いいね数が基準を超えた）際に、この文章が自動でリプライされます。
            </p>
          </div>

        </div>

        <button 
          onClick={saveSettings} 
          disabled={isSaving}
          className="btn btn-primary" 
          style={{ width: '100%', padding: '12px', borderRadius: '8px' }}
        >
          {isSaving ? '保存中...' : '設定を保存する'}
        </button>
      </div>

      {/* Target Management Panel */}
      <div className="glass-panel" style={{ padding: '24px', borderRadius: '12px' }}>
        <h2 style={{ fontSize: '1.25rem', fontWeight: 'bold', marginBottom: '16px' }}>監視ターゲット一覧</h2>
        
        <div style={{ 
          display: 'flex', 
          gap: '12px', 
          marginBottom: '24px',
          padding: '16px',
          background: 'rgba(0,0,0,0.2)',
          borderRadius: '8px',
          alignItems: 'flex-end',
          flexWrap: 'wrap'
        }}>
          <div style={{ flex: '1 1 200px' }}>
            <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.9rem', color: 'var(--text-muted)' }}>追加するアカウント (@なしでも可)</label>
            <input 
              type="text" 
              placeholder="elonmusk"
              value={newHandle}
              onChange={e => setNewHandle(e.target.value)}
              className="form-input"
              style={{ width: '100%', padding: '10px', borderRadius: '8px', background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)', color: 'white' }}
            />
          </div>
          <div style={{ flex: '1 1 150px' }}>
            <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.9rem', color: 'var(--text-muted)' }}>発動基準 (いいね数)</label>
            <input 
              type="number" 
              value={minLikes}
              onChange={e => setMinLikes(Number(e.target.value))}
              className="form-input"
              style={{ width: '100%', padding: '10px', borderRadius: '8px', background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)', color: 'white' }}
            />
          </div>
          <button 
            onClick={addTarget}
            disabled={isAdding || !newHandle}
            className="btn btn-primary"
            style={{ padding: '10px 24px', borderRadius: '8px', height: '42px' }}
          >
            {isAdding ? '追加中...' : '＋ 監視を追加'}
          </button>
        </div>

        {targets.length === 0 ? (
          <p style={{ color: 'var(--text-muted)', textAlign: 'center', padding: '20px' }}>監視ターゲットは登録されていません。</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {targets.map((target) => (
              <div key={target.id} style={{ 
                display: 'flex', 
                justifyContent: 'space-between', 
                alignItems: 'center',
                background: 'rgba(255,255,255,0.03)', 
                padding: '16px', 
                borderRadius: '8px', 
                borderLeft: '4px solid #3b82f6'
              }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <h3 style={{ fontSize: '1.1rem', fontWeight: 'bold' }}>@{target.handle}</h3>
                    {target.xUserId ? (
                      <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '10px', background: 'rgba(16, 185, 129, 0.2)', color: '#10b981' }}>
                        ✓ ID永続化済: {target.xUserId}
                      </span>
                    ) : (
                      <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '10px', background: 'rgba(255,255,255,0.1)', color: 'var(--text-muted)' }}>
                        初回取得時にID自動保存
                      </span>
                    )}
                  </div>
                  <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                    発動基準: <span style={{ color: '#60a5fa', fontWeight: 'bold' }}>{target.minLikesFilter.toLocaleString()} いいね</span> 以上
                  </p>
                </div>
                
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button 
                    onClick={() => fetchTweets(target.id)}
                    disabled={fetchingMap[target.id]}
                    style={{
                      background: 'rgba(16, 185, 129, 0.1)',
                      color: '#10b981',
                      border: '1px solid rgba(16, 185, 129, 0.2)',
                      padding: '8px 16px',
                      borderRadius: '8px',
                      cursor: fetchingMap[target.id] ? 'not-allowed' : 'pointer'
                    }}
                  >
                    {fetchingMap[target.id] ? '取得中...' : '過去ツイート取得'}
                  </button>

                  <button 
                    onClick={() => deleteTarget(target.id)}
                    style={{
                      background: 'rgba(244, 63, 94, 0.1)',
                      color: '#f43f5e',
                      border: '1px solid rgba(244, 63, 94, 0.2)',
                      padding: '8px 16px',
                      borderRadius: '8px',
                      cursor: 'pointer'
                    }}
                  >
                    削除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

    </div>
  );
}
