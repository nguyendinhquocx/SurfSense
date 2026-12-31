import re
from functools import lru_cache
from typing import Any, NamedTuple

from chonkie import RecursiveChunker, RecursiveLevel, RecursiveRules

from modules.embedding.bundled import BGE, bundled_dir

# Under bge-small's 512-token limit, with room for the title and headings
# embedded ahead of each passage.
CHUNK_TOKENS = 420

_HEADING = re.compile(r"^(#{1,6})\s+(.+)")
_FENCE = re.compile(r"^\s{0,3}(`{3,}|~{3,})(.*)")


class Passage(NamedTuple):
    """A stretch of the document, and where it was found in it."""

    text: str
    start_line: int
    end_line: int
    # The headings above it, outermost first; one it opens with is in `text`.
    headings: str = ""


def chunk(
    markdown: str, *, tokenizer: Any = None, chunk_size: int = CHUNK_TOKENS
) -> list[Passage]:
    """Split markdown into passages the embedder can take whole."""
    if not markdown.strip():
        return []

    chunker = RecursiveChunker(
        tokenizer=tokenizer if tokenizer is not None else _default_tokenizer(),
        chunk_size=chunk_size,
        rules=_rules(),
        min_characters_per_chunk=24,
    )

    passages = (_passage(markdown, piece) for piece in chunker.chunk(markdown))
    above = _headings_above(markdown)
    return [
        passage._replace(headings=above[passage.start_line - 1])
        for passage in passages
        if passage.text
    ]


def _headings_above(markdown: str) -> list[str]:
    """For each line, the headings it sits under."""
    open_headings: list[tuple[int, str]] = []
    above: list[str] = []
    fence = ""
    for line in markdown.split("\n"):
        marker = _FENCE.match(line)
        if marker:
            # Only the same character, at least as long and bare, closes a fence.
            if not fence:
                fence = marker[1]
            elif marker[1].startswith(fence) and not marker[2].strip():
                fence = ""
        found = None if fence else _HEADING.match(line)
        if found:
            # A heading closes its peers before the passage it opens is placed.
            level = len(found[1])
            open_headings = [h for h in open_headings if h[0] < level]
        above.append(" > ".join(title for _, title in open_headings))
        if found:
            open_headings.append((level, found[2].strip(" #*")))
    return above


@lru_cache(maxsize=1)
def _rules() -> RecursiveRules:
    # Coarsest boundary first: heading, paragraph, line, sentence, word, then a
    # bare split so an over-budget line still terminates.
    return RecursiveRules(
        levels=[
            RecursiveLevel(delimiters=["\n#"], include_delim="next"),
            RecursiveLevel(delimiters=["\n\n"], include_delim="prev"),
            RecursiveLevel(delimiters=["\n"], include_delim="prev"),
            RecursiveLevel(delimiters=[". ", "! ", "? "], include_delim="prev"),
            RecursiveLevel(whitespace=True),
            RecursiveLevel(),
        ]
    )


@lru_cache(maxsize=1)
def _default_tokenizer() -> Any:
    # bge's tokenizer, pinned here rather than taken from the active embedder:
    # if the embedder decided the boundaries, changing it would re-cut every
    # document, move every chunk id, and break every citation.
    from tokenizers import Tokenizer

    return Tokenizer.from_file(str(bundled_dir() / BGE.tokenizer.path))


def _passage(markdown: str, piece: Any) -> Passage:
    """Trim the separators Chonkie carries, and place the text by line."""
    lead = len(piece.text) - len(piece.text.lstrip())
    trail = len(piece.text) - len(piece.text.rstrip())
    start = piece.start_index + lead
    end = piece.end_index - trail

    return Passage(
        piece.text.strip(),
        markdown.count("\n", 0, start) + 1,
        markdown.count("\n", 0, max(start, end - 1)) + 1,
    )
