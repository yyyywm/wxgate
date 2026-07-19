export interface WebhookPayload {
  msg_id: string;
  user_id: string;
  text: string;
  ts: number;
}

export async function callAgentWebhook(
  url: string,
  payload: WebhookPayload,
  timeoutMs: number,
): Promise<string | null> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`agent webhook returned ${res.status}`);
  }
  const body = (await res.json()) as { reply?: unknown };
  return typeof body.reply === "string" && body.reply.length > 0 ? body.reply : null;
}
