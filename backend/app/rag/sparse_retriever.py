"""
TenderWriter — Sparse Retriever (BM25 Keyword Search)

Performs keyword-based retrieval using the BM25 algorithm.
Chunk texts and metadata are restored from persisted dense-retriever payloads
and lexical-only SQL rows on startup, then the in-memory BM25 index is rebuilt.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

import structlog
from rank_bm25 import BM25Okapi

from app.config import settings

logger = structlog.get_logger()

try:
    from nltk.stem.snowball import ItalianStemmer

    _ITALIAN_STEMMER = ItalianStemmer()
except ImportError:
    _ITALIAN_STEMMER = None


# Common English and Italian stop words to filter out.
STOP_WORDS = {
    "a",
    "an",
    "and",
    "are",
    "as",
    "at",
    "be",
    "by",
    "for",
    "from",
    "has",
    "he",
    "in",
    "is",
    "it",
    "its",
    "of",
    "on",
    "or",
    "that",
    "the",
    "to",
    "was",
    "were",
    "will",
    "with",
    "this",
    "but",
    "they",
    "have",
    "had",
    "what",
    "when",
    "where",
    "who",
    "which",
    "their",
    "there",
    "been",
    "would",
    "could",
    "should",
    "can",
    "do",
    "does",
    "did",
    "not",
    "no",
    "if",
    "so",
    "than",
    "then",
    "these",
    "those",
    "our",
    "we",
    "you",
    "your",
    "my",
    "me",
    "him",
    "her",
    "she",
    "il", "lo", "la", "i", "gli", "le", "un", "uno", "una",
    "di", "a", "da", "in", "con", "su", "per", "tra", "fra",
    "del", "dello", "della", "dei", "degli", "delle",
    "al", "allo", "alla", "ai", "agli", "alle",
    "dal", "dallo", "dalla", "dai", "dagli", "dalle",
    "nel", "nello", "nella", "nei", "negli", "nelle",
    "sul", "sullo", "sulla", "sui", "sugli", "sulle",
    "e", "ed", "o", "od", "ma", "però", "pero", "anche", "pure",
    "che", "chi", "cui", "quale", "quali", "quanto", "quanta", "quanti", "quante",
    "non", "no", "si", "sì", "se", "come", "dove", "quando", "perché", "perche",
    "è", "sono", "sia", "siano", "essere", "stato", "stata", "stati", "state",
    "ha", "hanno", "aveva", "avere", "viene", "vengono", "deve", "devono",
    "può", "puo", "possono", "dovrà", "dovranno",
    "questo", "questa", "questi", "queste", "quello", "quella", "quelli", "quelle",
    "ogni", "tutto", "tutta", "tutti", "tutte", "altro", "altra", "altri", "altre",
    "più", "piu", "meno", "molto", "molta", "molti", "molte", "tale", "tali",
    "loro", "suo", "sua", "suoi", "sue", "proprio", "propria",
    "ci", "vi", "ne", "mi", "ti", "d", "l", "all", "dell", "nell", "sull",
}
PRESERVED_TECHNICAL_TOKENS = frozenset({"ai", "api", "cig", "cup", "pec", "sla"})


def _normalize_search_text(text: str) -> str:
    normalized = (text or "").casefold().replace("’", "'").replace("`", "'")
    decomposed = unicodedata.normalize("NFKD", normalized)
    return "".join(char for char in decomposed if not unicodedata.combining(char))


def _light_italian_stem(token: str) -> str:
    if token in PRESERVED_TECHNICAL_TOKENS or any(char.isdigit() for char in token):
        return token
    if token.endswith("ita") and len(token) - 3 >= 3:
        return token[:-3]
    if _ITALIAN_STEMMER is not None:
        return _ITALIAN_STEMMER.stem(token)
    if len(token) <= 4:
        return token
    for suffix in (
        "azioni", "azione", "imenti", "imento", "amenti", "amento",
        "uzioni", "uzione", "usioni", "usione", "enze", "enza",
        "mente", "ità", "ita", "atrice", "atori", "ante", "anti",
        "abile", "abili", "ibile", "ibili", "ivo", "ivi", "iva", "ive",
    ):
        if token.endswith(suffix) and len(token) - len(suffix) >= 3:
            return token[:-len(suffix)]
    return token[:-1] if token[-1] in "aeiou" and len(token) > 4 else token


@dataclass
class SparseSearchResult:
    """A single result from BM25 search."""

    text: str
    score: float
    metadata: dict
    chunk_index: int


class SparseRetriever:
    """
    Sparse retrieval using BM25 (Best Matching 25).

    Maintains an in-memory BM25 index over tokenized document chunks.
    The index supports domain-specific terminology that dense embeddings
    might miss (technical specs, model numbers, certification codes, etc.).
    """

    def __init__(self):
        self._corpus_texts: list[str] = []
        self._corpus_metadata: list[dict] = []
        self._tokenized_corpus: list[list[str]] = []
        self._bm25: BM25Okapi | None = None

    def _tokenize(self, text: str) -> list[str]:
        """
        Tokenize text for BM25 indexing.

        Applies lowercasing, punctuation removal, and stop word filtering.
        Keeps alphanumeric tokens and domain-specific patterns (e.g., ISO-9001).
        """
        normalized = _normalize_search_text(text)
        tokens = re.findall(r"[a-z0-9]+(?:[-_][a-z0-9]+)*", normalized)
        return [
            _light_italian_stem(token)
            for token in tokens
            if token not in STOP_WORDS or token in PRESERVED_TECHNICAL_TOKENS
        ]

    def build_index(self, texts: list[str], metadatas: list[dict]):
        """
        Build or rebuild the BM25 index from a corpus of texts.

        Args:
            texts: List of chunk texts.
            metadatas: List of metadata dicts, one per chunk.
        """
        self._corpus_texts = texts
        self._corpus_metadata = metadatas
        self._tokenized_corpus = [self._tokenize(t) for t in texts]

        if self._tokenized_corpus:
            self._bm25 = BM25Okapi(self._tokenized_corpus)
            logger.info("BM25 index built", corpus_size=len(texts))
        else:
            self._bm25 = None
            logger.warning("BM25 index is empty — no documents to index")

    def add_chunks(self, texts: list[str], metadatas: list[dict]):
        """
        Incrementally add chunks to the existing BM25 index.

        Note: BM25Okapi doesn't support true incremental updates,
        so we rebuild the full index. For large corpora, consider
        periodic batch rebuilds in a background task.
        """
        self._corpus_texts.extend(texts)
        self._corpus_metadata.extend(metadatas)
        self._tokenized_corpus.extend([self._tokenize(t) for t in texts])

        if self._tokenized_corpus:
            self._bm25 = BM25Okapi(self._tokenized_corpus)
            logger.debug("BM25 index updated", new_chunks=len(texts), total=len(self._corpus_texts))

    def search(
        self,
        query: str,
        top_k: int | None = None,
        filters: dict | None = None,
    ) -> list[SparseSearchResult]:
        """
        Search the BM25 index for relevant chunks.

        Args:
            query: The search query text.
            top_k: Number of results to return.
            filters: Optional metadata filters (applied post-retrieval).

        Returns:
            List of SparseSearchResult ordered by BM25 score (descending).
        """
        if self._bm25 is None or not self._corpus_texts:
            logger.warning("BM25 search called but index is empty")
            return []

        top_k = top_k or settings.rag_top_k_sparse
        query_tokens = self._tokenize(query)

        if not query_tokens:
            return []

        scores = self._bm25.get_scores(query_tokens)
        query_token_set = set(query_tokens)

        # Get top-k indices
        scored_indices = sorted(enumerate(scores), key=lambda x: x[1], reverse=True)

        candidates: list[tuple[int, float]] = []
        for idx, score in scored_indices:
            if not query_token_set.intersection(self._tokenized_corpus[idx]):
                continue

            metadata = self._corpus_metadata[idx]

            # Apply post-retrieval filters
            if filters and not self._matches_filters(metadata, filters):
                continue

            candidates.append((idx, float(score)))
            if len(candidates) >= top_k:
                break

        if not candidates:
            return []

        maximum_score = max((score for _, score in candidates), default=0.0)
        results: list[SparseSearchResult] = []
        for rank, (idx, raw_score) in enumerate(candidates, start=1):
            if maximum_score > 0:
                normalized_score = max(0.0, raw_score) / maximum_score
            else:
                overlap = len(query_token_set.intersection(self._tokenized_corpus[idx]))
                normalized_score = overlap / max(1, len(query_token_set))
                if normalized_score == 0:
                    normalized_score = 1.0 / rank
            results.append(
                SparseSearchResult(
                    text=self._corpus_texts[idx],
                    score=max(0.0, min(1.0, normalized_score)),
                    metadata=self._corpus_metadata[idx],
                    chunk_index=idx,
                )
            )

        logger.debug("BM25 search complete", query_tokens=len(query_tokens), results=len(results))
        return results

    def document_section_map(
        self,
        document_key: str,
        *,
        max_sections: int = 24,
    ) -> list[SparseSearchResult]:
        """Return first chunks per cleaned section, sampled across document order."""
        from app.rag.search_metadata import normalize_section_title

        grouped: dict[str, SparseSearchResult] = {}
        for index, (text, metadata) in enumerate(
            zip(self._corpus_texts, self._corpus_metadata, strict=False)
        ):
            if str(metadata.get("document_key") or "") != document_key:
                continue
            title = normalize_section_title(metadata.get("section_title"), text)
            page_number = metadata.get("page_number")
            group_key = title.casefold() if title else (
                f"page:{page_number}" if page_number is not None else f"chunk:{index // 3}"
            )
            if group_key in grouped:
                continue
            safe_metadata = {
                key: value
                for key, value in metadata.items()
                if key not in {"extra", "source_file", "source_document_ref"}
                and isinstance(value, (str, int, float, bool, type(None)))
            }
            if title:
                safe_metadata["section_title"] = title
            safe_metadata["overview_section_start"] = True
            grouped[group_key] = SparseSearchResult(
                text=text,
                score=0.25,
                metadata=safe_metadata,
                chunk_index=index,
            )

        sections = list(grouped.values())
        if max_sections <= 0 or len(sections) <= max_sections:
            return sections
        if max_sections == 1:
            return [sections[0]]
        last_index = len(sections) - 1
        sample_indices = {
            round(position * last_index / (max_sections - 1))
            for position in range(max_sections)
        }
        return [section for index, section in enumerate(sections) if index in sample_indices]

    def _matches_filters(self, metadata: dict, filters: dict) -> bool:
        """Check if a chunk's metadata matches the given filters."""
        for key, value in filters.items():
            meta_value = metadata.get(key)
            if meta_value is None:
                return False
            if isinstance(value, list):
                if meta_value not in value:
                    return False
            elif meta_value != value:
                return False
        return True

    def remove_by_document(self, document_id: int, doc_type: str | None = None):
        """Remove all chunks belonging to a specific document and rebuild."""
        new_texts = []
        new_metas = []
        for text, meta in zip(self._corpus_texts, self._corpus_metadata, strict=False):
            same_doc = meta.get("document_id") == document_id and (
                doc_type is None or meta.get("doc_type") == doc_type
            )
            if not same_doc:
                new_texts.append(text)
                new_metas.append(meta)

        self.build_index(new_texts, new_metas)
        logger.info("Removed document from BM25 index", document_id=document_id)

    def remove_by_document_keys(self, document_keys: set[str]):
        """Remove indexed chunks for stable document keys and rebuild BM25."""
        if not document_keys:
            return

        retained = [
            (text, metadata)
            for text, metadata in zip(self._corpus_texts, self._corpus_metadata, strict=False)
            if metadata.get("document_key") not in document_keys
        ]
        self.build_index(
            [text for text, _ in retained],
            [metadata for _, metadata in retained],
        )

    @property
    def corpus_size(self) -> int:
        """Number of chunks in the index."""
        return len(self._corpus_texts)
