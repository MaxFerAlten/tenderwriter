"""
TenderWriter — Dense Retriever (Vector Search via Qdrant)

Performs semantic similarity search using dense vector embeddings
stored in Qdrant collections.
"""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass

import structlog
from qdrant_client import QdrantClient, models

from app.config import settings
from app.rag.embedder import Embedder

logger = structlog.get_logger()


@dataclass
class DenseSearchResult:
    """A single result from dense vector search."""

    text: str
    score: float
    metadata: dict
    point_id: str


class DenseRetriever:
    """
    Dense retrieval using Qdrant vector database.

    Manages collections, indexing, and similarity search over
    document chunk embeddings.
    """

    def __init__(self, embedder: Embedder | None = None):
        self.embedder = embedder
        self.client: QdrantClient | None = None
        self.collection_prefix = settings.qdrant_collection_prefix
        self._initialized_collections: set[str] = set()
        self.excluded_document_keys: set[str] = set()

    async def initialize(self):
        """Connect to Qdrant and ensure collections exist."""
        self.client = QdrantClient(
            host=settings.qdrant_host,
            port=settings.qdrant_port,
            api_key=settings.qdrant_api_key or None,
            timeout=60.0,
        )
        logger.info("Connected to Qdrant", host=settings.qdrant_host, port=settings.qdrant_port)

        if self.embedder is not None:
            for collection_name in ["documents", "content_blocks"]:
                await asyncio.to_thread(self._ensure_collection, collection_name)

    def set_embedder(self, embedder: Embedder) -> None:
        """Attach the dense model when a dense path is actually requested."""
        self.embedder = embedder

    def set_lexical_document_keys(self, document_keys: set[str]) -> None:
        """Exclude lexical-only document versions from dense retrieval."""
        self.excluded_document_keys = set(document_keys)

    def collection_exists(self, collection: str = "documents") -> bool:
        if self.client is None:
            return False
        return self.client.collection_exists(f"{self.collection_prefix}{collection}")

    def _ensure_collection(self, name: str):
        """Create a Qdrant collection if it doesn't exist, or validate dimension if it does.

        New collections are created with optimizations for scalability:
        - Scalar quantization (float32 → int8): ~75% RAM reduction per vector
        - On-disk HNSW index: keeps the search index on disk via mmap
        - On-disk payload: metadata stored on disk, not in RAM
        These settings allow scaling to 500+ tenders without RAM pressure.
        """
        if self.client is None:
            raise RuntimeError("Dense retriever is not initialized")
        if self.embedder is None:
            raise RuntimeError("Dense embeddings are required for this retrieval operation")

        full_name = f"{self.collection_prefix}{name}"
        if full_name in self._initialized_collections:
            return
        collections = self.client.get_collections().collections
        existing = {c.name: c for c in collections}

        if full_name not in existing:
            self.client.create_collection(
                collection_name=full_name,
                vectors_config=models.VectorParams(
                    size=self.embedder.dimension,
                    distance=models.Distance.COSINE,
                    on_disk=True,  # store vectors on disk, mmap into RAM as needed
                ),
                quantization_config=models.ScalarQuantization(
                    scalar=models.ScalarQuantizationConfig(
                        type=models.ScalarType.INT8,
                        quantile=0.99,
                        always_ram=True,  # keep quantized vectors in RAM for fast search
                    ),
                ),
                hnsw_config=models.HnswConfigDiff(
                    on_disk=True,  # HNSW index on disk to save RAM
                ),
                on_disk_payload=True,  # payload on disk
            )
            logger.info("Created Qdrant collection (optimized)", collection=full_name)
            self._initialized_collections.add(full_name)
        else:
            # Validate that existing collection dimension matches current embedding model
            info = self.client.get_collection(full_name)
            existing_size = info.config.params.vectors.size
            expected_size = self.embedder.dimension
            if existing_size != expected_size:
                logger.error(
                    "Qdrant collection dimension mismatch! Searches will fail.",
                    collection=full_name,
                    existing_size=existing_size,
                    expected_size=expected_size,
                    embedding_model=settings.embedding_model,
                )
                raise RuntimeError(
                    f"Qdrant collection '{full_name}' has dimension {existing_size} "
                    f"but embedding model expects {expected_size}. "
                    f"Delete the collection or change the embedding model."
                )
            self._initialized_collections.add(full_name)

    def index_chunks(
        self,
        texts: list[str],
        metadatas: list[dict],
        collection: str = "documents",
    ) -> list[str]:
        """
        Index a batch of text chunks into Qdrant.

        Returns a list of point IDs for each indexed chunk.
        """
        if not texts:
            return []
        if self.client is None:
            raise RuntimeError("Dense retriever is not initialized")
        self._ensure_collection(collection)
        full_name = f"{self.collection_prefix}{collection}"
        if self.embedder is None:
            raise RuntimeError("Dense embeddings are required for indexing")
        embeddings = self.embedder.embed_batch(texts)
        point_ids = [str(uuid.uuid4()) for _ in texts]

        points = [
            models.PointStruct(
                id=point_id,
                vector=embedding.tolist(),
                payload={"text": text, **metadata},
            )
            for point_id, embedding, text, metadata in zip(
                point_ids, embeddings, texts, metadatas, strict=False
            )
        ]

        # Batch upsert (Qdrant handles batching internally)
        self.client.upsert(collection_name=full_name, points=points)
        logger.info(
            "Indexed chunks into Qdrant",
            collection=full_name,
            count=len(points),
        )

        return point_ids

    def load_persisted_chunks(
        self,
        collection: str = "documents",
        batch_size: int = 256,
    ) -> tuple[list[str], list[dict]]:
        """
        Load persisted chunk payloads from Qdrant.

        This is used to rebuild the sparse BM25 index after a process restart
        without requiring a full re-ingestion pass.
        """
        if self.client is None:
            raise RuntimeError("Dense retriever is not initialized")

        full_name = f"{self.collection_prefix}{collection}"
        texts: list[str] = []
        metadatas: list[dict] = []
        next_offset = None

        while True:
            response = self.client.scroll(
                collection_name=full_name,
                limit=batch_size,
                offset=next_offset,
                with_payload=True,
                with_vectors=False,
            )

            if isinstance(response, tuple):
                points, next_offset = response
            else:
                points = getattr(response, "points", None)
                next_offset = getattr(response, "next_page_offset", None)
                if points is None:
                    points = getattr(response, "result", None)

            points = points or []

            for point in points:
                payload = getattr(point, "payload", None) or {}
                text = payload.get("text")
                if not isinstance(text, str) or not text.strip():
                    continue

                texts.append(text)
                metadatas.append({k: v for k, v in payload.items() if k != "text"})

            if next_offset is None:
                break

        logger.info(
            "Loaded persisted chunk payloads from Qdrant",
            collection=full_name,
            count=len(texts),
        )
        return texts, metadatas

    def search(
        self,
        query: str,
        top_k: int | None = None,
        collection: str = "documents",
        filters: dict | None = None,
        exclude_document_keys: set[str] | None = None,
    ) -> list[DenseSearchResult]:
        """
        Search for similar chunks using dense vector similarity.

        Args:
            query: The search query text.
            top_k: Number of results to return.
            collection: Which Qdrant collection to search.
            filters: Optional metadata filters (e.g., {"doc_type": "proposal"}).

        Returns:
            List of DenseSearchResult ordered by similarity score (descending).
        """
        top_k = top_k or settings.rag_top_k_dense
        if self.client is None:
            raise RuntimeError("Dense retriever is not initialized")
        if self.embedder is None:
            raise RuntimeError("Dense embeddings are required for search")
        self._ensure_collection(collection)
        full_name = f"{self.collection_prefix}{collection}"
        if exclude_document_keys is None:
            exclude_document_keys = self.excluded_document_keys

        query_embedding = self.embedder.embed_query(query)

        # Build Qdrant filter conditions
        conditions = []
        if filters:
            for key, value in filters.items():
                if isinstance(value, list):
                    conditions.append(
                        models.FieldCondition(
                            key=key,
                            match=models.MatchAny(any=value),
                        )
                    )
                else:
                    conditions.append(
                        models.FieldCondition(
                            key=key,
                            match=models.MatchValue(value=value),
                        )
                    )
        excluded_conditions = [
            models.FieldCondition(
                key="retrieval_mode",
                match=models.MatchValue(value="lexical_only"),
            )
        ]
        if exclude_document_keys:
            excluded_conditions.append(
                models.FieldCondition(
                    key="document_key",
                    match=models.MatchAny(any=sorted(exclude_document_keys)),
                )
            )
            legacy_document_filters = []
            for document_key in sorted(exclude_document_keys):
                doc_type, separator, raw_document_id = document_key.rpartition(":")
                if not separator or not raw_document_id:
                    continue
                document_id: int | str = (
                    int(raw_document_id) if raw_document_id.isdecimal() else raw_document_id
                )
                legacy_document_filters.append(
                    models.Filter(
                        must=[
                            models.FieldCondition(
                                key="doc_type",
                                match=models.MatchValue(value=doc_type),
                            ),
                            models.FieldCondition(
                                key="document_id",
                                match=models.MatchValue(value=document_id),
                            ),
                        ]
                    )
                )
            if legacy_document_filters:
                excluded_conditions.append(models.Filter(should=legacy_document_filters))

        qdrant_filter = models.Filter(
            must=conditions or None,
            must_not=excluded_conditions,
        )

        response = self.client.query_points(
            collection_name=full_name,
            query=query_embedding.tolist(),
            limit=top_k,
            query_filter=qdrant_filter,
        )

        search_results = [
            DenseSearchResult(
                text=hit.payload.get("text", ""),
                score=hit.score,
                metadata={k: v for k, v in hit.payload.items() if k != "text"},
                point_id=str(hit.id),
            )
            for hit in response.points
        ]

        logger.debug("Dense search complete", query_len=len(query), results=len(search_results))
        return search_results

    def delete_by_document(
        self,
        document_id: int,
        collection: str = "documents",
        *,
        doc_type: str | None = None,
    ):
        """Delete all vectors associated with a specific document."""
        if self.client is None or not self.collection_exists(collection):
            return
        full_name = f"{self.collection_prefix}{collection}"
        conditions = [
            models.FieldCondition(
                key="document_id",
                match=models.MatchValue(value=document_id),
            )
        ]
        if doc_type:
            conditions.append(
                models.FieldCondition(
                    key="doc_type",
                    match=models.MatchValue(value=doc_type),
                )
            )
        self.client.delete(
            collection_name=full_name,
            points_selector=models.FilterSelector(
                filter=models.Filter(
                    must=conditions,
                )
            ),
        )
        logger.info("Deleted vectors for document", document_id=document_id)

    async def shutdown(self):
        """Close the Qdrant client connection."""
        if self.client:
            self.client.close()
