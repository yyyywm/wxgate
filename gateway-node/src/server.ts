import http from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { BotLike } from "./bot.ts";

export interface ServerOptions {
  credentialsDir: string;
  seenUsers: Set<string>;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

export function createServer(bot: BotLike, opts: ServerOptions): http.Server {
  return http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      sendJson(res, 200, {
        ok: true,
        logged_in: existsSync(join(opts.credentialsDir, "credentials.json")),
        cached_users: opts.seenUsers.size,
      });
      return;
    }
    if (req.method === "POST" && req.url === "/send") {
      let parsed: { user_id?: unknown; text?: unknown };
      try {
        parsed = JSON.parse(await readBody(req));
      } catch {
        sendJson(res, 400, { ok: false, error: "invalid json" });
        return;
      }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        sendJson(res, 400, { ok: false, error: "user_id and text are required" });
        return;
      }
      if (typeof parsed.user_id !== "string" || !parsed.user_id ||
          typeof parsed.text !== "string" || !parsed.text) {
        sendJson(res, 400, { ok: false, error: "user_id and text are required" });
        return;
      }
      try {
        await bot.send(parsed.user_id, parsed.text);
        sendJson(res, 200, { ok: true });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("No cached context token")) {
          sendJson(res, 409, { ok: false, error: "no context_token for user" });
        } else if (message.includes("cannot be empty")) {
          sendJson(res, 400, { ok: false, error: "text cannot be empty" });
        } else {
          sendJson(res, 500, { ok: false, error: message });
        }
      }
      return;
    }
    sendJson(res, 404, { ok: false, error: "not found" });
  });
}
