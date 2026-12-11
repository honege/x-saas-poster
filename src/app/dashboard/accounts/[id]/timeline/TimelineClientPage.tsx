'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAccount } from '@/components/AccountContext';
import { 
  RefreshCw, 
  ExternalLink, 
  Clock, 
  Loader2, 
  FileText, 
  ArrowLeft,
  CheckCircle2,
  AlertCircle
} from 'lucide-react';

interface TimelineItem {
  id: string;
  postId: string;
  postUrl: string;
  postedAt: string;
  content: string;
  mediaUrls: string[];
  postType: string;
  targetHandle?: string | null;
  originalPostId?: string | null;
  status: string;
}

interface NextJobInfo {
  id: string;
  scheduledAt: string;
  jobType: string;
}

interface TimelineClientPageProps {
  account: {
    id: string;
    handle: string;
    name?: string | null;
    normalPostEnabled?: boolean;
    [key: string]: any;
  };
}

export default function TimelineClientPage({ account }: TimelineClientPageProps) {
  const router = useRouter();
  const { accounts, selectedAccountId, setSelectedAccountId } = useAccount();

  const [items, setItems] = useState<TimelineItem[]>([]);
  const [nextJob, setNextJob] = useState<NextJobInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [totalCount, setTotalCount] = useState(0);

  const cleanHandle = (account.handle || '').replace(/^@/, '');

  const formatJst = (dateStr?: string | null) => {
    if (!dateStr) return '';
    try {
      const d = new Date(dateStr);
      return d.toLocaleString('ja-JP', {
        timeZone: 'Asia/Tokyo',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return dateStr;
    }
  };

  const fetchTimeline = useCallback(async (targetPage = 1, append = false) => {
    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    setError(null);

    try {
      const res = await fetch(`/api/accounts/${account.id}/timeline?page=${targetPage}&limit=10`);
      if (!res.ok) {
        throw new Error(`HTTP error ${res.status}`);
      }
      const data = await res.json();
      if (!data.success) {
        throw new Error(data.error || 'タイムラインの取得に失敗しました');
      }

      setNextJob(data.nextJob || null);
      setTotalCount(data.pagination?.totalCount || 0);
      setHasMore(Boolean(data.pagination?.hasMore));
      setPage(targetPage);

      if (append) {
        setItems(prev => [...prev, ...(data.items || [])]);
      } else {
        setItems(data.items || []);
      }
    } catch (err: any) {
      console.error('[TimelineClientPage] fetch error:', err);
      setError(err.message || 'タイムラインの取得中にエラーが発生しました');
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [account.id]);

  useEffect(() => {
    fetchTimeline(1, false);
  }, [fetchTimeline]);

  const handleAccountChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newId = e.target.value;
    if (newId && newId !== account.id) {
      setSelectedAccountId(newId);
      router.push(`/dashboard/accounts/${newId}/timeline`);
    }
  };

  const handleLoadMore = () => {
    if (!loadingMore && hasMore) {
      fetchTimeline(page + 1, true);
    }
  };

  return (
    <div style={{ width: '100%', maxWidth: '800px', margin: '0 auto', boxSizing: 'border-box' }}>
      {/* 1. Header Navigation & Account Switcher */}
      <div 
        style={{ 
          display: 'flex', 
          justifyContent: 'space-between', 
          alignItems: 'center', 
          flexWrap: 'wrap', 
          gap: '12px', 
          paddingBottom: '16px', 
          marginBottom: '20px', 
          borderBottom: '1px solid rgba(255, 255, 255, 0.1)' 
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <Link
            href={`/dashboard?accountId=${account.id}`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '40px',
              height: '40px',
              borderRadius: '8px',
              background: 'rgba(255, 255, 255, 0.08)',
              color: '#f8fafc',
              textDecoration: 'none',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              transition: 'background 0.2s',
            }}
            title="ダッシュボードへ戻る"
          >
            <ArrowLeft style={{ width: '20px', height: '20px' }} />
          </Link>

          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <h1 style={{ fontSize: '1.5rem', fontWeight: 'bold', color: '#fff', margin: 0 }}>
                タイムライン
              </h1>

              {/* Account Selector Dropdown */}
              {accounts && accounts.length > 0 ? (
                <select
                  value={account.id}
                  onChange={handleAccountChange}
                  style={{
                    backgroundColor: 'rgba(15, 23, 42, 0.8)',
                    color: '#60a5fa',
                    border: '1px solid rgba(59, 130, 246, 0.4)',
                    borderRadius: '8px',
                    padding: '6px 12px',
                    fontSize: '0.85rem',
                    fontWeight: 'bold',
                    outline: 'none',
                    cursor: 'pointer',
                  }}
                >
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id} style={{ backgroundColor: '#0f172a', color: '#fff' }}>
                      @{acc.handle.replace(/^@/, '')}
                    </option>
                  ))}
                </select>
              ) : (
                <span
                  style={{
                    fontSize: '0.85rem',
                    fontWeight: 'bold',
                    padding: '4px 10px',
                    borderRadius: '6px',
                    background: 'rgba(59, 130, 246, 0.2)',
                    color: '#60a5fa',
                    border: '1px solid rgba(59, 130, 246, 0.3)',
                  }}
                >
                  @{cleanHandle}
                </span>
              )}
            </div>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.8rem', margin: '4px 0 0 0' }}>
              Xに実投稿された投稿履歴の一覧（API消費なし・DB同期）
            </p>
          </div>
        </div>

        {/* Action Buttons: Refresh & Detailed Logs */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginLeft: 'auto' }}>
          <Link
            href={`/dashboard/accounts/${account.id}/logs`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '8px 14px',
              fontSize: '0.82rem',
              borderRadius: '8px',
              background: 'rgba(255, 255, 255, 0.06)',
              color: 'var(--text-muted)',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              textDecoration: 'none',
              transition: 'background 0.2s, color 0.2s',
              minHeight: '40px',
              boxSizing: 'border-box',
            }}
            title="技術的な障害調査用ログ"
          >
            <FileText style={{ width: '15px', height: '15px' }} />
            <span>詳細ログ</span>
          </Link>

          <button
            onClick={() => fetchTimeline(1, false)}
            disabled={loading}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              padding: '8px 14px',
              fontSize: '0.85rem',
              borderRadius: '8px',
              background: 'rgba(59, 130, 246, 0.18)',
              color: '#60a5fa',
              border: '1px solid rgba(59, 130, 246, 0.35)',
              cursor: loading ? 'not-allowed' : 'pointer',
              transition: 'background 0.2s',
              minHeight: '40px',
              boxSizing: 'border-box',
            }}
            title="最新状態に更新"
          >
            <RefreshCw 
              style={{ 
                width: '15px', 
                height: '15px', 
                animation: loading ? 'spin 1s linear infinite' : 'none' 
              }} 
            />
            <span>更新</span>
          </button>
        </div>
      </div>

      {/* 2. Compact Next Reservation Banner */}
      <div 
        style={{
          background: nextJob 
            ? 'linear-gradient(135deg, rgba(30, 58, 138, 0.3) 0%, rgba(15, 23, 42, 0.6) 100%)' 
            : 'rgba(30, 41, 59, 0.4)',
          border: nextJob ? '1px solid rgba(59, 130, 246, 0.35)' : '1px solid rgba(255, 255, 255, 0.08)',
          borderRadius: '12px',
          padding: '14px 18px',
          marginBottom: '24px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div 
            style={{ 
              width: '36px', 
              height: '36px', 
              borderRadius: '8px', 
              background: nextJob ? 'rgba(59, 130, 246, 0.2)' : 'rgba(255, 255, 255, 0.05)',
              color: nextJob ? '#60a5fa' : 'var(--text-muted)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Clock style={{ width: '18px', height: '18px' }} />
          </div>
          <div>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: '500' }}>
              次回投稿予定
            </div>
            <div style={{ fontSize: '0.95rem', fontWeight: 'bold', color: '#fff', marginTop: '2px' }}>
              {nextJob ? formatJst(nextJob.scheduledAt) : '現在待機中の予約はありません'}
            </div>
          </div>
        </div>

        <Link
          href={`/dashboard/accounts/${account.id}/stock`}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '7px 14px',
            fontSize: '0.82rem',
            fontWeight: '600',
            borderRadius: '8px',
            background: 'rgba(59, 130, 246, 0.15)',
            color: '#60a5fa',
            border: '1px solid rgba(59, 130, 246, 0.3)',
            textDecoration: 'none',
            transition: 'background 0.2s',
            minHeight: '38px',
            boxSizing: 'border-box',
          }}
        >
          <span>ストック・予約管理</span>
          <span>→</span>
        </Link>
      </div>

      {/* 3. Main Timeline Feed */}
      {loading ? (
        <div 
          className="glass-panel" 
          style={{ 
            padding: '60px 20px', 
            textAlign: 'center', 
            color: 'var(--text-muted)', 
            display: 'flex', 
            flexDirection: 'column', 
            alignItems: 'center', 
            gap: '12px' 
          }}
        >
          <Loader2 style={{ width: '32px', height: '32px', animation: 'spin 1s linear infinite', color: '#3b82f6' }} />
          <p style={{ margin: 0, fontSize: '0.95rem' }}>タイムラインを読み込み中…</p>
        </div>
      ) : error ? (
        <div 
          style={{ 
            padding: '30px', 
            borderRadius: '12px', 
            background: 'rgba(239, 68, 68, 0.1)', 
            border: '1px solid rgba(239, 68, 68, 0.25)', 
            textAlign: 'center' 
          }}
        >
          <AlertCircle style={{ width: '32px', height: '32px', color: '#f87171', margin: '0 auto 12px auto' }} />
          <p style={{ color: '#f87171', fontWeight: 'bold', marginBottom: '12px' }}>{error}</p>
          <button
            onClick={() => fetchTimeline(1, false)}
            className="btn"
            style={{ 
              background: 'rgba(239, 68, 68, 0.2)', 
              color: '#fff', 
              padding: '8px 16px', 
              borderRadius: '8px',
              fontSize: '0.85rem' 
            }}
          >
            再試行する
          </button>
        </div>
      ) : items.length === 0 ? (
        <div 
          className="glass-panel" 
          style={{ 
            padding: '60px 20px', 
            textAlign: 'center', 
            borderStyle: 'dashed' 
          }}
        >
          <p style={{ color: '#f8fafc', fontSize: '1.1rem', fontWeight: 'bold', marginBottom: '8px' }}>
            投稿済みのポストはありません
          </p>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', maxWidth: '400px', margin: '0 auto 20px auto', lineHeight: '1.5' }}>
            ストックを登録して自動投稿をONにすると、指定日時にXへ自動投稿され、完了後にここに実投稿が表示されます。
          </p>
          <Link
            href={`/dashboard/accounts/${account.id}/stock`}
            className="btn btn-primary"
            style={{ padding: '10px 20px', borderRadius: '8px', fontSize: '0.9rem', textDecoration: 'none' }}
          >
            ストックを登録する
          </Link>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 4px', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            <span>全 {totalCount} 件の実投稿</span>
            <span>最新順</span>
          </div>

          {items.map((item) => (
            <div
              key={item.id}
              className="glass-panel"
              style={{
                padding: '20px',
                borderRadius: '16px',
                background: 'rgba(30, 41, 59, 0.7)',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
                boxShadow: '0 4px 20px rgba(0, 0, 0, 0.25)',
              }}
            >
              {/* Card Header: Avatar, Name, Handle, Date, Status */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                  <div
                    style={{
                      width: '42px',
                      height: '42px',
                      borderRadius: '50%',
                      background: 'linear-gradient(135deg, #3b82f6, #6366f1)',
                      color: '#fff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 'bold',
                      fontSize: '1.05rem',
                      flexShrink: 0,
                      boxShadow: '0 2px 8px rgba(59, 130, 246, 0.3)',
                    }}
                  >
                    {cleanHandle.charAt(0).toUpperCase()}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 'bold', color: '#fff', fontSize: '1rem' }}>
                        @{cleanHandle}
                      </span>
                    </div>
                    <div style={{ color: 'var(--text-muted)', fontSize: '0.8rem', marginTop: '2px' }}>
                      {formatJst(item.postedAt)}
                    </div>
                  </div>
                </div>

                {/* Minimal Status Badge */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '4px 10px',
                    borderRadius: '20px',
                    background: 'rgba(16, 185, 129, 0.15)',
                    border: '1px solid rgba(16, 185, 129, 0.3)',
                    color: '#34d399',
                    fontSize: '0.78rem',
                    fontWeight: '500',
                    flexShrink: 0,
                  }}
                >
                  <CheckCircle2 style={{ width: '13px', height: '13px' }} />
                  <span>投稿済み</span>
                </div>
              </div>

              {/* Card Body: Tweet Content (Whitespace pre-wrap & Emoji preservation) */}
              <div
                style={{
                  color: '#f8fafc',
                  fontSize: '0.98rem',
                  lineHeight: '1.65',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  overflowWrap: 'anywhere',
                  padding: '2px 0',
                }}
              >
                {item.content}
              </div>

              {/* Attached Media (if any) */}
              {item.mediaUrls && item.mediaUrls.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '4px' }}>
                  {item.mediaUrls.map((url, idx) => (
                    <div
                      key={idx}
                      style={{
                        borderRadius: '10px',
                        overflow: 'hidden',
                        border: '1px solid rgba(255, 255, 255, 0.1)',
                        maxWidth: '100%',
                        maxHeight: '260px',
                      }}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={url}
                        alt={`添付画像 ${idx + 1}`}
                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                        loading="lazy"
                      />
                    </div>
                  ))}
                </div>
              )}

              {/* Card Footer: Real X Link (Never default blue/purple!) */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingTop: '12px',
                  borderTop: '1px solid rgba(255, 255, 255, 0.06)',
                  marginTop: '4px',
                }}
              >
                <span style={{ fontSize: '0.75rem', color: 'rgba(255, 255, 255, 0.3)', fontFamily: 'monospace' }}>
                  X公式投稿
                </span>

                <a
                  href={item.postUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '8px 16px',
                    fontSize: '0.85rem',
                    fontWeight: '600',
                    color: '#60a5fa',
                    background: 'rgba(59, 130, 246, 0.12)',
                    border: '1px solid rgba(59, 130, 246, 0.35)',
                    borderRadius: '8px',
                    textDecoration: 'none',
                    minHeight: '44px',
                    boxSizing: 'border-box',
                    cursor: 'pointer',
                    transition: 'all 0.2s ease',
                  }}
                >
                  <span>Xで見る</span>
                  <ExternalLink style={{ width: '14px', height: '14px' }} />
                </a>
              </div>
            </div>
          ))}

          {/* Load More Button */}
          {hasMore && (
            <div style={{ textAlign: 'center', paddingTop: '10px', paddingBottom: '20px' }}>
              <button
                onClick={handleLoadMore}
                disabled={loadingMore}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  width: '100%',
                  maxWidth: '320px',
                  minHeight: '44px',
                  padding: '12px 24px',
                  borderRadius: '10px',
                  background: 'rgba(255, 255, 255, 0.08)',
                  color: '#fff',
                  border: '1px solid rgba(255, 255, 255, 0.15)',
                  fontSize: '0.9rem',
                  fontWeight: '600',
                  cursor: loadingMore ? 'not-allowed' : 'pointer',
                  transition: 'background 0.2s',
                }}
              >
                {loadingMore ? (
                  <>
                    <Loader2 style={{ width: '16px', height: '16px', animation: 'spin 1s linear infinite', color: '#60a5fa' }} />
                    <span>読み込み中…</span>
                  </>
                ) : (
                  <span>もっと見る (残り {totalCount - items.length} 件)</span>
                )}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
