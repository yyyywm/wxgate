/** 把长文本按语义边界切成 ≤ max 个 code point 的段；拼接结果与原文字符完全一致 */
export function chunkText(text: string, max = 2000): string[] {
  const cps = Array.from(text);
  if (cps.length <= max) return [text];
  const chunks: string[] = [];
  let i = 0;
  while (i < cps.length) {
    const window = cps.slice(i, i + max);
    let end = window.length;
    if (i + max < cps.length) {
      const s = window.join("");
      const half = Math.floor(max / 2);
      let cut = s.lastIndexOf("\n\n");
      if (cut < half) cut = s.lastIndexOf("\n");
      if (cut < half) cut = s.lastIndexOf(" ");
      if (cut >= half) end = Array.from(s.slice(0, cut + 1)).length;
    }
    chunks.push(cps.slice(i, i + end).join(""));
    i += end;
  }
  return chunks;
}
