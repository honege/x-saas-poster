import { prisma } from './prisma';

/**
 * 画像や動画がデータベース内の他の未投稿ストックや設定でまだ参照されているかをチェックする
 */
export async function isMediaReferenced(url: string): Promise<boolean> {
  try {
    // 1. 未投稿のストック（メイン投稿）で参照されているか
    const countMainStock = await prisma.normalPostStock.count({
      where: {
        isPosted: false,
        mediaUrls: { contains: url }
      }
    });
    if (countMainStock > 0) return true;

    // 2. 未投稿のストック（リプライ投稿）で参照されているか
    const countReplyStock = await prisma.normalPostStock.count({
      where: {
        isPosted: false,
        replyMediaUrls: { contains: url }
      }
    });
    if (countReplyStock > 0) return true;

    // 3. 各アカウントの自己バズ自動リプライ設定で参照されているか
    const countAccount = await prisma.xAccount.count({
      where: {
        replyMediaUrl: url
      }
    });
    if (countAccount > 0) return true;

    return false;
  } catch (err) {
    console.error('Error checking media reference:', err);
    return true; // エラー時は安全のため「参照中」とみなして削除をスキップする
  }
}

/**
 * Supabase Storageからメディアを安全に削除する（他の投稿で参照されていない場合のみ実行）
 */
export async function deleteSupabaseMedia(url: string) {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!supabaseUrl || !supabaseKey) return;

    // URLがSupabaseのストレージ内のものかチェック
    if (url.includes(supabaseUrl) && url.includes('/storage/v1/object/public/')) {
      // データベース内で他に参照されていないかチェック
      const referenced = await isMediaReferenced(url);
      if (referenced) {
        console.log(`Media is still referenced elsewhere. Skipping deletion: ${url}`);
        return;
      }

      const parts = url.split('/storage/v1/object/public/');
      if (parts.length === 2) {
        const path = parts[1]; // 例: "x-driver-media/filename.jpg"
        const deleteUrl = `${supabaseUrl}/storage/v1/object/${path}`;

        const res = await fetch(deleteUrl, {
          method: 'DELETE',
          headers: {
            'apikey': supabaseKey,
            'Authorization': `Bearer ${supabaseKey}`,
          }
        });
        if (res.ok) {
          console.log(`Successfully deleted media from Supabase Storage: ${url}`);
        } else {
          console.warn(`Failed to delete media from Supabase Storage: ${await res.text()}`);
        }
      }
    }
  } catch (err) {
    console.error('Failed to delete Supabase media:', err);
  }
}
