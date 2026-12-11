import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const events = body.events || [];

    const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
    if (!token) {
      console.warn("LINE_CHANNEL_ACCESS_TOKEN is not configured.");
      return NextResponse.json({ ok: true });
    }

    for (const event of events) {
      if (event.type === 'message' && event.message.type === 'text') {
        const userId = event.source.userId;
        const replyToken = event.replyToken;

        // Auto reply with the user's ID
        const messageText = `あなたのLINEユーザーIDはこちらです👇\n\n${userId}\n\nコピーしてXドライバーの設定画面に入力してください。`;

        await fetch('https://api.line.me/v2/bot/message/reply', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({
            replyToken: replyToken,
            messages: [
              {
                type: 'text',
                text: messageText
              }
            ]
          })
        });
      }
    }

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    console.error("LINE Webhook error:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
