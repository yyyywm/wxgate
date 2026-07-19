def chunk_text(text: str, max_len: int = 2000) -> list[str]:
    """把长文本按语义边界切成 ≤ max_len 个 code point 的段；拼接结果与原文完全一致。"""
    if len(text) <= max_len:
        return [text]
    chunks: list[str] = []
    i = 0
    n = len(text)
    while i < n:
        window = text[i:i + max_len]
        end = len(window)
        if i + max_len < n:
            half = max_len // 2
            cut = window.rfind("\n\n")
            if cut < half:
                cut = window.rfind("\n")
            if cut < half:
                cut = window.rfind(" ")
            if cut >= half:
                end = cut + 1
        chunks.append(text[i:i + end])
        i += end
    return chunks
