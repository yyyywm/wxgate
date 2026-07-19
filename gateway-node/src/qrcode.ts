// Terminal QR-code rendering for the SDK login flow.
// The SDK only prints the login URL to stderr; we intercept stderr writes,
// detect the URL, and render a scannable QR code in the terminal.
// Pattern adapted from weixin-bot/examples/nodejs/echo-bot.ts.

import qrterm from "qrcode-terminal";

const LOGIN_URL_PATTERN = /https:\/\/liteapp\.weixin\.qq\.com\/\S+/;

export function extractLoginUrl(text: string): string | null {
  const match = LOGIN_URL_PATTERN.exec(text);
  return match ? match[0] : null;
}

let installed = false;

export function installQrCodeRenderer(): void {
  if (installed) return;
  installed = true;

  const origStderrWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: any, ...args: any[]) => {
    const str = typeof chunk === "string" ? chunk : chunk.toString();
    const url = extractLoginUrl(str);
    if (url) {
      qrterm.generate(url, { small: true }, (qr: string) => {
        origStderrWrite(qr + "\n");
      });
    }
    return origStderrWrite(chunk, ...args);
  }) as typeof process.stderr.write;
}
