import { loadConfig } from "./config.ts";
import { installQrCodeRenderer } from "./qrcode.ts";
import { createBot } from "./bot.ts";
import { createDispatcher } from "./dispatcher.ts";
import { createServer } from "./server.ts";

const config = loadConfig();
const bot = createBot(config.credentialsDir);
const dispatcher = createDispatcher(bot, config);

bot.onMessage((msg) => dispatcher.handleMessage(msg));

createServer(bot, { credentialsDir: config.credentialsDir, seenUsers: dispatcher.seenUsers })
  .listen(config.port, "127.0.0.1", () => {
    console.log(`[gateway] listening on 127.0.0.1:${config.port}`);
  });

installQrCodeRenderer();
await bot.login();
await bot.run();
