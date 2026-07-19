/** SDK 归一化消息的最小结构（WeChatBot 的 IncomingMessage 结构上兼容） */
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
import { WeChatBot } from "@wechatbot/wechatbot";
import { renderQr } from "./qrcode.ts";

/** 创建真实 SDK 实例（WeChatBot 的方法签名与 BotLike 结构兼容） */
export function createBot(credentialsDir: string): WeChatBot {
  mkdirSync(credentialsDir, { recursive: true });
  return new WeChatBot({
    storage: "file",
    storageDir: credentialsDir,
    loginCallbacks: {
      onQrUrl: (url) => renderQr(url),
      onScanned: () => console.log("[gateway] 已扫码，请在微信中确认登录"),
      onExpired: () => console.log("[gateway] 二维码已过期，正在重新获取"),
    },
  });
}
