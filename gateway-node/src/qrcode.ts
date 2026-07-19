// 在终端渲染登录二维码，由 SDK 的 loginCallbacks.onQrUrl 回调触发。

import qrterm from "qrcode-terminal";

export function renderQr(url: string): void {
  console.log("[gateway] 请用微信扫描以下二维码登录：");
  qrterm.generate(url, { small: true }, (qr: string) => {
    console.log(qr);
  });
}
