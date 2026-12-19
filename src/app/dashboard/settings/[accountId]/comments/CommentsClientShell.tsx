"use client";

import { useState, useEffect } from "react";
import { useRouter, useParams } from "next/navigation";
import Link from "next/link";
import { useRuntimeAccountId } from "@/lib/clientRouteParam";

export default function CommentsClientShell({ paramAccountId }: { paramAccountId: string }) {
  const params = useParams();
  const accountId = useRuntimeAccountId((params?.accountId as string) || paramAccountId);

  const [comments, setComments] = useState<any[]>([]);
  const [newComment, setNewComment] = useState("");
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    fetch(`/api/accounts/${encodeURIComponent(accountId)}/comments`)
      .then(res => res.json())
      .then(data => {
        if (Array.isArray(data)) {
          setComments(data);
        }
      })
      .catch(err => console.error(err));
  }, [accountId]);

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newComment.trim() || isLoading) return;
    
    setIsLoading(true);
    try {
      const res = await fetch(`/api/accounts/${accountId}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: newComment }),
      });
      
      if (res.ok) {
        const added = await res.json();
        setComments([added, ...comments]);
        setNewComment("");
      } else {
        alert("コメントの追加に失敗しました。");
      }
    } catch (error) {
      console.error(error);
      alert("エラーが発生しました。");
    } finally {
      setIsLoading(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (isLoading) return;
    
    setIsLoading(true);
    try {
      const res = await fetch(`/api/accounts/${accountId}/comments/${id}`, {
        method: "DELETE",
      });
      
      if (res.ok) {
        setComments(comments.filter(c => c.id !== id));
      } else {
        alert("コメントの削除に失敗しました。");
      }
    } catch (error) {
      console.error(error);
      alert("エラーが発生しました。");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <main className="container" style={{ padding: "20px 10px", maxWidth: "600px" }}>
      <div className="flex" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: "24px" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: "bold" }}>QRTコメントストック</h1>
        <Link href={`/dashboard/settings/${accountId}`} className="btn" style={{ background: "rgba(255,255,255,0.1)" }}>戻る</Link>
      </div>

      <div className="glass-panel">
        <p style={{ color: "var(--text-muted)", marginBottom: "20px" }}>
          ここに登録したコメントの中から、システムが毎回ランダムに1つ選んで引用リポストを行います。
          （※なるべく多くのバリエーションを登録しておくと、スパム判定されにくくなります）
        </p>

        {/* 新規追加フォーム */}
        <form onSubmit={handleAddComment} style={{ marginBottom: "30px", background: "rgba(0,0,0,0.2)", padding: "16px", borderRadius: "8px" }}>
          <label style={{ display: "block", marginBottom: "8px", fontWeight: "bold" }}>新しいコメントを追加</label>
          <textarea
            value={newComment}
            onChange={(e) => setNewComment(e.target.value)}
            placeholder={"素晴らしい内容ですね！参考にします。"}
            rows={3}
            style={{ width: "100%", padding: "10px", borderRadius: "6px", background: "rgba(255,255,255,0.1)", color: "white", border: "none", resize: "vertical", marginBottom: "12px" }}
          ></textarea>
          <button type="submit" className="btn btn-primary" disabled={isLoading} style={{ padding: "8px 16px" }}>
            {isLoading ? "追加中..." : "追加する"}
          </button>
        </form>

        {/* コメント一覧 */}
        <h3 style={{ marginBottom: "12px", borderBottom: "1px solid rgba(255,255,255,0.1)", paddingBottom: "8px" }}>
          登録済みコメント（{comments.length}件）
        </h3>
        
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {comments.length === 0 ? (
            <p style={{ color: "var(--text-muted)", textAlign: "center", padding: "20px" }}>コメントが登録されていません。</p>
          ) : (
            comments.map((comment) => (
              <div key={comment.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: "rgba(255,255,255,0.05)", padding: "12px", borderRadius: "6px" }}>
                <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{comment.content}</p>
                <button 
                  onClick={() => handleDelete(comment.id)}
                  style={{ background: "none", border: "none", color: "var(--danger)", cursor: "pointer", padding: "4px" }}
                  title="削除"
                >
                  ✕
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </main>
  );
}
