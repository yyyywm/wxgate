export interface Config {
  port: number;
  agentWebhookUrl: string;
  webhookTimeoutMs: number;
  credentialsDir: string;
  typingKeepaliveMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const agentWebhookUrl = env.AGENT_WEBHOOK_URL;
  if (!agentWebhookUrl) {
    throw new Error("AGENT_WEBHOOK_URL is required");
  }
  return {
    port: Number(env.PORT ?? 8787),
    agentWebhookUrl,
    webhookTimeoutMs: Number(env.WEBHOOK_TIMEOUT_MS ?? 60_000),
    credentialsDir: env.CREDENTIALS_DIR ?? "./.credentials",
    typingKeepaliveMs: Number(env.TYPING_KEEPALIVE_MS ?? 5_000),
  };
}
