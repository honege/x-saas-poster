'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAccount } from '@/components/AccountContext';
import { formatAccountLabel } from '@/lib/accountLabel';
import {
  RefreshCw,
  ExternalLink,
  Clock,
  Loader2,
  FileText,
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  Film,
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
  metrics?: {
    impressions: number | null;
    likes: number | null;
    retweets: number | null;
    replies: number | null;
    hasAnyMetric?: boolean;
  };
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
    displayName?: string | null;
    normalPostEnabled?: boolean;
    [key: string]: any;
  };
}

function isVideoMediaUrl(url: string): boolean {
  const clean = String(url || '').split('?')[0].toLowerCase();
  return clean.endsWith('.mp4') || clean.endsWith('.mov') || clean.endsWith('.webm');
}

function getPostTypeLabel(postType: string): string {
  switch (postType) {
    case 'NORMAL_POST':
      return '通常投稿';
    case 'QUOTE_POST':
    case 'QUOTE_TWEET':
      return '引用投稿';
    case 'NORMAL_REPLY':
    case 'BUZZ_REPLY':
      return 'リプライ';
    case 'VIDEO_POST':
      return '動画投稿';
    default:
      return postType || 'X公式投稿';
  }
}

export default function TimelineClientPage({ account }: TimelineClientPageProps) {
  const router = useRouter();
  const { accounts, setSelectedAccountId } = useAccount();

  const [items, setItems] = useState<TimelineItem[]>([]);
  const [nextJob, setNextJob] = useState<NextJobInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [totalCount, setTotalCount] = useState(0);

  const currentAccount = accounts.find((a) => a.id === account.id) || account;
  const cleanHandle = (currentAccount.handle || account.handle || '').replace(/^@/, '');
  const rawDisplayName =
    typeof currentAccount.displayName === 'string'
      ? currentAccount.displayName.trim()
      : typeof (account as any).name === 'string'
        ? String((account as any).name).trim()
        : '';
  const hasDistinctDisplayName =
    rawDisplayName !== '' &&
    rawDisplayName.replace(/^@/, '').toLowerCase() !== cleanHandle.toLowerCase();
  const displayInitial = (hasDistinctDisplayName ? rawDisplayName : cleanHandle).charAt(0).toUpperCase() || 'X';

  const formatJst = (dateStr?: string | null) => {
    if (!dateStr) return '';
    try {
      const d = new Date(dateStr);
      return d.toLocaleString('ja-JP', {
        timeZone: 'Asia/Tokyo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return dateStr;
    }
  };

  const fetchTimeline = useCallback(
    async (targetPage = 1, append = false) => {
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
          setItems((prev) => [...prev, ...(data.items || [])]);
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
    },
    [account.id]
  );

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
    <div
      style={{
        width: '100%',
        maxWidth: '840px',
        margin: '0 auto',
        boxSizing: 'border-box',
        overflowX: 'hidden',
      }}
    >
      {/* 1. Compact Header Navigation & Account Switcher */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '8px',
          paddingBottom: '10px',
          marginBottom: '10px',
          borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 }}>
          <Link
            href={`/dashboard?accountId=${account.id}`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '34px',
              height: '34px',
              borderRadius: '8px',
              background: 'rgba(255, 255, 255, 0.07)',
              color: '#f8fafc',
              textDecoration: 'none',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              flexShrink: 0,
            }}
            title="ダッシュボードへ戻る"
          >
            <ArrowLeft style={{ width: '16px', height: '16px' }} />
          </Link>

          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <h1 style={{ fontSize: '1.2rem', fontWeight: 'bold', color: '#fff', margin: 0 }}>
                タイムライン
              </h1>

              {accounts && accounts.length > 0 ? (
                <select
                  value={account.id}
                  onChange={handleAccountChange}
                  style={{
                    backgroundColor: 'rgba(15, 23, 42, 0.85)',
                    color: '#60a5fa',
                    border: '1px solid rgba(59, 130, 246, 0.4)',
                    borderRadius: '6px',
                    padding: '4px 10px',
                    fontSize: '0.82rem',
                    fontWeight: 'bold',
                    outline: 'none',
                    cursor: 'pointer',
                    maxWidth: '240px',
                  }}
                >
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id} style={{ backgroundColor: '#0f172a', color: '#fff' }}>
                      {formatAccountLabel(acc)}
                    </option>
                  ))}
                </select>
              ) : (
                <span
                  style={{
                    fontSize: '0.8rem',
                    fontWeight: 'bold',
                    padding: '3px 8px',
                    borderRadius: '6px',
                    background: 'rgba(59, 130, 246, 0.2)',
                    color: '#60a5fa',
                  }}
                >
                  {formatAccountLabel(currentAccount)}
                </span>
              )}
            </div>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.72rem', margin: '2px 0 0 0' }}>
              実投稿履歴（DB同期・X API消費なし）
            </p>
          </div>
        </div>

        {/* Action Buttons: Detailed Logs & Refresh */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginLeft: 'auto' }}>
          <Link
            href={`/dashboard/accounts/${account.id}/logs`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '6px 10px',
              fontSize: '0.78rem',
              borderRadius: '7px',
              background: 'rgba(255, 255, 255, 0.06)',
              color: 'var(--text-muted)',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              textDecoration: 'none',
            }}
            title="技術的な障害調査用ログ"
          >
            <FileText style={{ width: '13px', height: '13px' }} />
            <span>詳細ログ</span>
          </Link>

          <button
            onClick={() => fetchTimeline(1, false)}
            disabled={loading}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '5px',
              padding: '6px 10px',
              fontSize: '0.78rem',
              borderRadius: '7px',
              background: 'rgba(59, 130, 246, 0.18)',
              color: '#60a5fa',
              border: '1px solid rgba(59, 130, 246, 0.35)',
              cursor: loading ? 'not-allowed' : 'pointer',
            }}
            title="最新状態に更新"
          >
            <RefreshCw
              style={{
                width: '13px',
                height: '13px',
                animation: loading ? 'spin 1s linear infinite' : 'none',
              }}
            />
            <span>更新</span>
          </button>
        </div>
      </div>

      {/* 2. Ultra-Compact Next Reservation Strip */}
      <div
        style={{
          background: nextJob
            ? 'rgba(30, 58, 138, 0.25)'
            : 'rgba(30, 41, 59, 0.35)',
          border: nextJob ? '1px solid rgba(59, 130, 246, 0.3)' : '1px solid rgba(255, 255, 255, 0.07)',
          borderRadius: '9px',
          padding: '8px 12px',
          marginBottom: '12px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <Clock style={{ width: '15px', height: '15px', color: nextJob ? '#60a5fa' : '#94a3b8', flexShrink: 0 }} />
          <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>次回予定:</span>
          <span style={{ fontSize: '0.84rem', fontWeight: 'bold', color: '#fff' }}>
            {nextJob ? formatJst(nextJob.scheduledAt) : '予約なし'}
          </span>
        </div>

        <Link
          href={`/dashboard/accounts/${account.id}/stock`}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            padding: '4px 10px',
            fontSize: '0.76rem',
            fontWeight: '600',
            borderRadius: '6px',
            background: 'rgba(59, 130, 246, 0.14)',
            color: '#60a5fa',
            border: '1px solid rgba(59, 130, 246, 0.28)',
            textDecoration: 'none',
          }}
        >
          <span>ストック管理 →</span>
        </Link>
      </div>

      {/* 3. Compact Timeline Feed (Short text cards ~80-100px) */}
      {loading ? (
        <div
          className="glass-panel"
          style={{
            padding: '40px 16px',
            textAlign: 'center',
            color: 'var(--text-muted)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <Loader2 style={{ width: '26px', height: '26px', animation: 'spin 1s linear infinite', color: '#3b82f6' }} />
          <p style={{ margin: 0, fontSize: '0.88rem' }}>タイムラインを読み込み中…</p>
        </div>
      ) : error ? (
        <div
          style={{
            padding: '20px',
            borderRadius: '10px',
            background: 'rgba(239, 68, 68, 0.1)',
            border: '1px solid rgba(239, 68, 68, 0.25)',
            textAlign: 'center',
          }}
        >
          <AlertCircle style={{ width: '26px', height: '26px', color: '#f87171', margin: '0 auto 8px auto' }} />
          <p style={{ color: '#f87171', fontWeight: 'bold', fontSize: '0.88rem', marginBottom: '10px' }}>{error}</p>
          <button
            onClick={() => fetchTimeline(1, false)}
            style={{
              background: 'rgba(239, 68, 68, 0.2)',
              color: '#fff',
              padding: '6px 14px',
              borderRadius: '7px',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              fontSize: '0.8rem',
              cursor: 'pointer',
            }}
          >
            再試行する
          </button>
        </div>
      ) : items.length === 0 ? (
        <div
          className="glass-panel"
          style={{
            padding: '40px 16px',
            textAlign: 'center',
            borderStyle: 'dashed',
          }}
        >
          <p style={{ color: '#f8fafc', fontSize: '0.98rem', fontWeight: 'bold', marginBottom: '6px' }}>
            投稿済みのポストはありません
          </p>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.8rem', maxWidth: '380px', margin: '0 auto 14px auto', lineHeight: '1.45' }}>
            ストックを登録して自動投稿をONにすると、完了後にここに実投稿が表示されます。
          </p>
          <Link
            href={`/dashboard/accounts/${account.id}/stock`}
            className="btn btn-primary"
            style={{ padding: '8px 16px', borderRadius: '8px', fontSize: '0.84rem', textDecoration: 'none' }}
          >
            ストックを登録する
          </Link>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '0 4px',
              fontSize: '0.75rem',
              color: 'var(--text-muted)',
            }}
          >
            <span>全 {totalCount} 件の実投稿</span>
            <span>最新順</span>
          </div>

          {items.map((item) => {
            const hasMedia = Array.isArray(item.mediaUrls) && item.mediaUrls.length > 0;
            const videoUrls = hasMedia ? item.mediaUrls.filter(isVideoMediaUrl) : [];
            const imageUrls = hasMedia ? item.mediaUrls.filter((u) => !isVideoMediaUrl(u)) : [];

            return (
              <article
                key={item.id}
                data-testid="timeline-post-card"
                style={{
                  padding: '9px 12px',
                  borderRadius: '10px',
                  background: 'rgba(30, 41, 59, 0.62)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '5px',
                  boxSizing: 'border-box',
                  width: '100%',
                }}
              >
                {/* Row 1: Compact Header (24-28px avatar, handle, 12px date, status, compact X link) */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                    flexWrap: 'wrap',
                    minWidth: 0,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0, flexWrap: 'wrap' }}>
                    <div
                      style={{
                        width: '26px',
                        height: '26px',
                        borderRadius: '50%',
                        background: 'linear-gradient(135deg, #3b82f6, #6366f1)',
                        color: '#fff',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontWeight: 'bold',
                        fontSize: '0.76rem',
                        flexShrink: 0,
                      }}
                    >
                      {displayInitial}
                    </div>
                    {hasDistinctDisplayName ? (
                      <>
                        <span style={{ fontWeight: 'bold', color: '#fff', fontSize: '0.84rem', lineHeight: 1.2 }}>
                          {rawDisplayName}
                        </span>
                        <span style={{ color: '#94a3b8', fontSize: '0.76rem', lineHeight: 1.2 }}>
                          @{cleanHandle}
                        </span>
                      </>
                    ) : (
                      <span style={{ fontWeight: 'bold', color: '#fff', fontSize: '0.84rem', lineHeight: 1.2 }}>
                        @{cleanHandle}
                      </span>
                    )}
                    <span style={{ color: '#94a3b8', fontSize: '12px', lineHeight: 1.2 }}>
                      {formatJst(item.postedAt)}
                    </span>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '3px',
                        padding: '1px 7px',
                        borderRadius: '999px',
                        background: 'rgba(16, 185, 129, 0.14)',
                        border: '1px solid rgba(16, 185, 129, 0.28)',
                        color: '#34d399',
                        fontSize: '11px',
                        fontWeight: '600',
                        lineHeight: 1.3,
                      }}
                    >
                      <CheckCircle2 style={{ width: '11px', height: '11px' }} />
                      <span>投稿済み</span>
                    </span>
                  </div>

                  {/* Compact Meta + X Link inline on Row 1 when text-only, keeping height ~80-100px */}
                  {!hasMedia && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginLeft: 'auto', flexShrink: 0 }}>
                      <span style={{ fontSize: '11px', color: 'rgba(255, 255, 255, 0.38)' }}>
                        {getPostTypeLabel(item.postType)}
                      </span>
                      <a
                        href={item.postUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '3px',
                          padding: '2px 8px',
                          fontSize: '12px',
                          fontWeight: '600',
                          color: '#60a5fa',
                          background: 'rgba(59, 130, 246, 0.12)',
                          border: '1px solid rgba(59, 130, 246, 0.3)',
                          borderRadius: '6px',
                          textDecoration: 'none',
                          lineHeight: 1.4,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <span>Xで見る</span>
                        <ExternalLink style={{ width: '11px', height: '11px' }} />
                      </a>
                    </div>
                  )}
                </div>

                {/* Row 2: Full Post Content (14px, natural height, NO forced truncation) */}
                <div
                  style={{
                    color: '#f1f5f9',
                    fontSize: '14px',
                    lineHeight: '1.45',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    overflowWrap: 'anywhere',
                    paddingLeft: '33px',
                  }}
                >
                  {item.content}
                </div>

                {/* Compact Stored Metrics Strip (DB-only, ZERO X API reads; shows 未取得 if absent) */}
                <div
                  data-testid="timeline-post-metrics"
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: '10px',
                    paddingLeft: '33px',
                    fontSize: '11px',
                    color: '#94a3b8',
                    lineHeight: 1.3,
                  }}
                >
                  <span>
                    インプレッション:{' '}
                    <strong style={{ color: item.metrics?.impressions != null ? '#e2e8f0' : '#64748b' }}>
                      {item.metrics?.impressions != null ? item.metrics.impressions.toLocaleString('ja-JP') : '未取得'}
                    </strong>
                  </span>
                  <span>
                    いいね:{' '}
                    <strong style={{ color: item.metrics?.likes != null ? '#e2e8f0' : '#64748b' }}>
                      {item.metrics?.likes != null ? item.metrics.likes.toLocaleString('ja-JP') : '未取得'}
                    </strong>
                  </span>
                  <span>
                    リポスト:{' '}
                    <strong style={{ color: item.metrics?.retweets != null ? '#e2e8f0' : '#64748b' }}>
                      {item.metrics?.retweets != null ? item.metrics.retweets.toLocaleString('ja-JP') : '未取得'}
                    </strong>
                  </span>
                  <span>
                    返信:{' '}
                    <strong style={{ color: item.metrics?.replies != null ? '#e2e8f0' : '#64748b' }}>
                      {item.metrics?.replies != null ? item.metrics.replies.toLocaleString('ja-JP') : '未取得'}
                    </strong>
                  </span>
                </div>

                {/* Row 3 (Only when attached media exists in saved logs — zero X API call) */}
                {hasMedia && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-end',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '8px',
                      paddingLeft: '33px',
                      marginTop: '2px',
                    }}
                  >
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                      {imageUrls.map((url, idx) => (
                        <a
                          key={`img-${idx}`}
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{
                            display: 'block',
                            width: '56px',
                            height: '56px',
                            borderRadius: '6px',
                            overflow: 'hidden',
                            border: '1px solid rgba(255, 255, 255, 0.12)',
                            flexShrink: 0,
                          }}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={url}
                            alt={`添付画像 ${idx + 1}`}
                            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                            loading="lazy"
                          />
                        </a>
                      ))}
                      {videoUrls.map((url, idx) => (
                        <div
                          key={`vid-${idx}`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            background: 'rgba(59, 130, 246, 0.14)',
                            border: '1px solid rgba(59, 130, 246, 0.3)',
                            borderRadius: '6px',
                            padding: '4px 8px',
                          }}
                        >
                          <Film style={{ width: '13px', height: '13px', color: '#93c5fd', flexShrink: 0 }} />
                          <video
                            src={url}
                            controls
                            preload="metadata"
                            playsInline
                            style={{
                              width: '120px',
                              height: '68px',
                              borderRadius: '4px',
                              background: '#000',
                              objectFit: 'cover',
                            }}
                          />
                        </div>
                      ))}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginLeft: 'auto' }}>
                      <span style={{ fontSize: '11px', color: 'rgba(255, 255, 255, 0.4)' }}>
                        {getPostTypeLabel(item.postType)}
                      </span>
                      <a
                        href={item.postUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '3px',
                          padding: '2px 8px',
                          fontSize: '12px',
                          fontWeight: '600',
                          color: '#60a5fa',
                          background: 'rgba(59, 130, 246, 0.12)',
                          border: '1px solid rgba(59, 130, 246, 0.3)',
                          borderRadius: '6px',
                          textDecoration: 'none',
                          lineHeight: 1.4,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <span>Xで見る</span>
                        <ExternalLink style={{ width: '11px', height: '11px' }} />
                      </a>
                    </div>
                  </div>
                )}
              </article>
            );
          })}

          {/* Load More Button */}
          {hasMore && (
            <div style={{ textAlign: 'center', paddingTop: '8px', paddingBottom: '12px' }}>
              <button
                onClick={handleLoadMore}
                disabled={loadingMore}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  width: '100%',
                  maxWidth: '280px',
                  padding: '9px 18px',
                  borderRadius: '8px',
                  background: 'rgba(255, 255, 255, 0.08)',
                  color: '#fff',
                  border: '1px solid rgba(255, 255, 255, 0.14)',
                  fontSize: '0.84rem',
                  fontWeight: '600',
                  cursor: loadingMore ? 'not-allowed' : 'pointer',
                }}
              >
                {loadingMore ? (
                  <>
                    <Loader2 style={{ width: '14px', height: '14px', animation: 'spin 1s linear infinite', color: '#60a5fa' }} />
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
