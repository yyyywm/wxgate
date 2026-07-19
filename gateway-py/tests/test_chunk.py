from gateway.chunk import chunk_text


def test_short_text_returns_single_chunk():
    assert chunk_text("hello") == ["hello"]


def test_exactly_max_len_returns_single_chunk():
    text = "a" * 2000
    assert chunk_text(text) == [text]


def test_prefers_paragraph_boundary():
    text = "a" * 1500 + "\n\n" + "b" * 1500
    chunks = chunk_text(text)
    assert len(chunks) == 2
    assert chunks[0].endswith("\n")
    assert all(len(c) <= 2000 for c in chunks)
    assert "".join(chunks) == text


def test_hard_cut_when_no_boundary():
    text = "x" * 3000
    chunks = chunk_text(text)
    assert [len(c) for c in chunks] == [2000, 1000]
    assert "".join(chunks) == text


def test_emoji_not_broken():
    text = "a" * 1999 + "😀" + "b" * 500
    chunks = chunk_text(text)
    assert "".join(chunks) == text
    assert all(len(c) <= 2000 for c in chunks)
