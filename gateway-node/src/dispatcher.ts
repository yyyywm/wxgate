import type { BotLike, IncomingMessageLike } from "./bot.ts";
import { callAgentWebhook } from "./webhook.ts";
import { chunkText } from "./chunk.ts";

export interface DispatcherOptions {
  agentWebhookUrl: string;
  webhookTimeoutMs: number;
  typingKeepaliveMs: number;
}

const UNSUPPORTED_REPLY = "暂不支持该消息类型";
const AGENT_DOWN_REPLY = "agent 无响应，请稍后再试";

export function createDispatcher(bot: BotLike, opts: DispatcherOptions) {
  const seenUsers = new Set<string>(); // 进程生命周期内增长，供 /health 的 cached_users

  async function handleMessage(msg: IncomingMessageLike): Promise<void> {
    seenUsers.add(msg.userId);
    const isText = msg.type === "text" || (msg.type === "voice" && msg.text !== "[voice]");
    if (!isText) {
      await bot.reply(msg, UNSUPPORTED_REPLY).catch(() => {});
      return;
    }
    await bot.sendTyping(msg.userId).catch(() => {});
    const keepalive = setInterval(() => {
      void bot.sendTyping(msg.userId).catch(() => {});
    }, opts.typingKeepaliveMs);
    try {
      const reply = await callAgentWebhook(
        opts.agentWebhookUrl,
        {
          msg_id: String(msg.raw.message_id ?? ""),
          user_id: msg.userId,
          text: msg.text,
          ts: Math.floor(Date.now() / 1000),
        },
        opts.webhookTimeoutMs,
      );
      if (reply) {
        for (const chunk of chunkText(reply)) {
          await bot.reply(msg, chunk).catch((err) => {
            console.error(`[gateway] wechat reply error (user ${msg.userId}):`, err);
          });
        } // reply 自动取消 typing
      } else {
        await bot.stopTyping(msg.userId).catch(() => {});
      }
    } catch (err) {
      console.error(`[gateway] agent webhook error (user ${msg.userId}):`, err);
      await bot.stopTyping(msg.userId).catch(() => {});
      await bot.reply(msg, AGENT_DOWN_REPLY).catch(() => {});
    } finally {
      clearInterval(keepalive);
    }
  }

  return { handleMessage, seenUsers };
}
