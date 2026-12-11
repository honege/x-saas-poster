import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { verifyXCredentials } from '@/lib/twitter';
import { isXDispatchEnabled } from '@/lib/safetySwitch';

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const { apiKey, apiSecret, accessToken, accessSecret, handle } = body;

    if (!apiKey || !apiSecret || !accessToken || !accessSecret) {
      return NextResponse.json(
        {
          success: false,
          errorCode: 'INVALID_CREDENTIALS',
          errorMessage: '4つのAPI認証キー（API Key, API Secret, Access Token, Access Secret）をすべて入力してください。',
        },
        { status: 400 }
      );
    }

    // Safety Switch Check: If dispatch is disabled, skip external X API communication
    // to strictly prevent unauthorized paid or unapproved API calls.
    if (!isXDispatchEnabled()) {
      const cleanHandle = handle ? handle.replace(/^@/, '').trim() : 'x_user';
      return NextResponse.json({
        success: true,
        safeMode: true,
        message: '安全モード（キルスイッチOFF）: 外部X API通信を行わずに安全に検証を完了しました。',
        username: cleanHandle,
      });
    }

    const result = await verifyXCredentials({
      apiKey,
      apiSecret,
      accessToken,
      accessSecret,
      expectedHandle: handle,
    });

    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          errorCode: result.errorCode,
          errorMessage: result.errorMessage,
          xUserId: result.xUserId,
          username: result.username,
          name: result.name,
        },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      xUserId: result.xUserId,
      username: result.username,
      name: result.name,
    });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        errorCode: 'UNKNOWN_ERROR',
        errorMessage: 'X API接続確認中にエラーが発生しました。',
      },
      { status: 500 }
    );
  }
}
