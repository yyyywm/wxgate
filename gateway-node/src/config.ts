export interface Config {
  port: number;
  agentWebhookUrl: string;
  webhookTimeoutMs: number;
  credentialsDir: string;
  typingKeepaliveMs: number;
}

function parseNumber(value: string | undefined, fallback: number, name: string): number {
  const num = Number(value ?? fallback);
  if (!Number.isFinite(num)) {
    throw new Error(`${name} must be a number, got: ${value}`);
  }
  return num;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const agentWebhookUrl = env.AGENT_WEBHOOK_URL;
  if (!agentWebhookUrl) {
    throw new Error("AGENT_WEBHOOK_URL is required");
  }
  return {
    port: parseNumber(env.PORT, 8787, "PORT"),
    agentWebhookUrl,
    webhookTimeoutMs: parseNumber(env.WEBHOOK_TIMEOUT_MS, 60_000, "WEBHOOK_TIMEOUT_MS"),
    credentialsDir: env.CREDENTIALS_DIR ?? "./.credentials",
    typingKeepaliveMs: parseNumber(env.TYPING_KEEPALIVE_MS, 5_000, "TYPING_KEEPALIVE_MS"),
  };
}
