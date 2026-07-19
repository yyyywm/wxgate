/** SDK 归一化消息的最小结构（WeixinBot 的 IncomingMessage 结构上兼容） */
export interface IncomingMessageLike {
  userId: string;
  text: string;
  type: string;
  raw: { message_id?: number };
}

/** 网关依赖的 bot 最小接口，便于测试替身 */
export interface BotLike {
  sendTyping(userId: string): Promise<void>;
  stopTyping(userId: string): Promise<void>;
  reply(msg: IncomingMessageLike, text: string): Promise<void>;
  send(userId: string, text: string): Promise<void>;
}

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { WeixinBot } from "@pinixai/weixin-bot";

/** 创建真实 SDK 实例（WeixinBot 的方法签名与 BotLike 结构兼容） */
export function createBot(credentialsDir: string): WeixinBot {
  mkdirSync(credentialsDir, { recursive: true });
  return new WeixinBot({ tokenPath: join(credentialsDir, "credentials.json") });
}
