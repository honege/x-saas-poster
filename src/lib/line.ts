import { isLineDispatchEnabled } from "./safetySwitch";

export type LineNotificationStatus = "PENDING" | "SENDING" | "SENT" | "UNKNOWN" | "FAILED";

export interface SendLinePushResult {
  success: boolean;
  status: LineNotificationStatus;
  statusCode?: number;
  retryKey: string;
  error?: string;
}

/**
 * Sends a push notification via LINE Messaging API.
 * Uses official X-Line-Retry-Key header for server-side deduplication upon retries.
 * Returns explicit status: SENT, UNKNOWN, or FAILED.
 */
export async function sendLineNotify(
  userId: string,
  message: string,
  retryKey?: string
): Promise<SendLinePushResult> {
  const effectiveRetryKey = retryKey || (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `retry_${Date.now()}_${Math.random()}`);

  try {
    if (!isLineDispatchEnabled()) {
      console.log(`[SAFETY_HALT] LINE notification blocked by safety switch (LINE_DISPATCH_ENABLED !== true). (retryKey: ${effectiveRetryKey})`);
      return {
        success: false,
        status: "FAILED",
        statusCode: 403,
        retryKey: effectiveRetryKey,
        error: "LINE_DISPATCH_DISABLED: LINE_DISPATCH_ENABLED is false or unset",
      };
    }

    const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
    if (!token) {
      console.warn('LINE_CHANNEL_ACCESS_TOKEN is not configured in environment variables.');
      return {
        success: false,
        status: "FAILED",
        retryKey: effectiveRetryKey,
        error: "LINE_CHANNEL_ACCESS_TOKEN is not configured",
      };
    }

    const response = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'X-Line-Retry-Key': effectiveRetryKey,
      },
      body: JSON.stringify({
        to: userId.trim(),
        messages: [
          {
            type: 'text',
            text: message,
          },
        ],
      }),
    });

    if (response.ok) {
      console.log(`LINE Message sent successfully (retryKey: ${effectiveRetryKey})`);
      return {
        success: true,
        status: "SENT",
        statusCode: response.status,
        retryKey: effectiveRetryKey,
      };
    }

    const errText = await response.text().catch(() => "");
    console.error(`LINE Messaging API error response (${response.status}):`, errText);

    // 5xx errors: LINE internal error -> UNKNOWN (delivery status uncertain)
    // 4xx errors: client bad request or auth error -> FAILED
    if (response.status >= 500) {
      return {
        success: false,
        status: "UNKNOWN",
        statusCode: response.status,
        retryKey: effectiveRetryKey,
        error: `LINE server error (${response.status}): ${errText}`,
      };
    }

    return {
      success: false,
      status: "FAILED",
      statusCode: response.status,
      retryKey: effectiveRetryKey,
      error: `LINE client error (${response.status}): ${errText}`,
    };
  } catch (error: any) {
    // Network disconnect, ECONNRESET, timeout, socket hang up -> UNKNOWN
    console.error('LINE Message failed to send (network error):', error);
    return {
      success: false,
      status: "UNKNOWN",
      retryKey: effectiveRetryKey,
      error: error?.message || String(error),
    };
  }
}

