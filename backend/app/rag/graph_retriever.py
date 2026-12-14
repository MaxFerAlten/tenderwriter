"""
TenderWriter — Graph Retriever (Neo4j Knowledge Graph)

Retrieves structured information from the knowledge graph including
projects, team members, certifications, and their relationships.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING

import structlog
from neo4j import AsyncGraphDatabase

from app.config import settings
from app.intelligence.ontology import TenderOntologyService
from app.rag.internal_prompting import default_language
from app.rag.localization import get_graph_retriever_messages
from app.rag.procedure_profiles import active_graph_query_terms

if TYPE_CHECKING:
    from app.rag.procedure_profiles import ProcedureProfile

logger = structlog.get_logger()

GRAPH_QUERY_TOKEN_RE = re.compile(r"[\wÀ-ÿ/.-]+", re.UNICODE)
REQUIREMENT_QUERY_RE = re.compile(
    r"\b(?:gara|bando|tender|rfp|appalto|procedura|requisit\w*|obblig\w*|"
    r"certific\w*|compliance|qualific\w*)\b",
    re.IGNORECASE,
)


@dataclass
class GraphSearchResult:
    """A single result from graph search."""

    text: str
    score: float
    metadata: dict
    entity_type: str
    relationships: list[dict]


class GraphRetriever:
    """
    Knowledge graph retrieval using Neo4j.

    Manages graph schema, entity indexing, and relationship-aware search.
    """

    def __init__(self):
        self._driver = None
        self._ontology_service = TenderOntologyService()
        self._msgs = get_graph_retriever_messages(default_language())

    async def initialize(self):
        """Connect to Neo4j and ensure schema constraints."""
        self._driver = AsyncGraphDatabase.driver(
            settings.neo4j_uri,
            auth=(settings.neo4j_user, settings.neo4j_password),
        )

        # Verify connectivity
        async with self._driver.session() as session:
            result = await session.run("RETURN 1 AS ping")
            await result.single()

        logger.info(self._msgs.graph_connected, uri=settings.neo4j_uri)
        await self._ensure_schema()

    async def _ensure_schema(self):
        """Create indexes and constraints for the knowledge graph."""
        constraints = [
            "CREATE CONSTRAINT IF NOT EXISTS FOR (tnd:Tender) REQUIRE tnd.id IS UNIQUE",
            "CREATE CONSTRAINT IF NOT EXISTS FOR (p:Project) REQUIRE p.id IS UNIQUE",
            "CREATE CONSTRAINT IF NOT EXISTS FOR (t:TeamMember) REQUIRE t.id IS UNIQUE",
            "CREATE CONSTRAINT IF NOT EXISTS FOR (c:Client) REQUIRE c.name IS UNIQUE",
            "CREATE CONSTRAINT IF NOT EXISTS FOR (cert:Certification) REQUIRE cert.name IS UNIQUE",
            "CREATE CONSTRAINT IF NOT EXISTS FOR (req:Requirement) REQUIRE req.id IS UNIQUE",
            "CREATE CONSTRAINT IF NOT EXISTS FOR (chunk:EvidenceChunk) REQUIRE chunk.id IS UNIQUE",
            (
                "CREATE CONSTRAINT IF NOT EXISTS FOR (ev:RequirementEvent) "
                "REQUIRE ev.external_event_id IS UNIQUE"
            ),
        ]

        indexes = [
            "CREATE INDEX IF NOT EXISTS FOR (tnd:Tender) ON (tnd.title)",
            "CREATE INDEX IF NOT EXISTS FOR (p:Project) ON (p.name)",
            "CREATE INDEX IF NOT EXISTS FOR (t:TeamMember) ON (t.name)",
            "CREATE INDEX IF NOT EXISTS FOR (req:Requirement) ON (req.identity_hash)",
            "CREATE INDEX IF NOT EXISTS FOR (req:Requirement) ON (req.ontology_domain)",
            "CREATE INDEX IF NOT EXISTS FOR (req:Requirement) ON (req.page_number)",
            "CREATE INDEX IF NOT EXISTS FOR (chunk:EvidenceChunk) ON (chunk.ontology_domain)",
            "CREATE INDEX IF NOT EXISTS FOR (chunk:EvidenceChunk) ON (chunk.tender_id)",
            "CREATE INDEX IF NOT EXISTS FOR (chunk:EvidenceChunk) ON (chunk.page_number)",
            "CREATE INDEX IF NOT EXISTS FOR (ev:RequirementEvent) ON (ev.occurred_at)",
            "CREATE INDEX IF NOT EXISTS FOR (ev:RequirementEvent) ON (ev.event_type)",
        ]

        async with self._driver.session() as session:
            for stmt in constraints + indexes:
                await session.run(stmt)

        logger.info(self._msgs.graph_schema_ensured)

    async def upsert_tender(self, tender: dict):
        """Create or update a Tender node in the knowledge graph."""
        query = """
        MERGE (t:Tender {id: $id})
        SET t.title = $title,
            t.status = $status,
            t.client = $client,
            t.category = $category,
            t.deadline = $deadline
        """

        async with self._driver.session() as session:
            await session.run(
                query,
                id=tender["id"],
                title=tender.get("title") or tender["id"],
                status=tender.get("status"),
                client=tender.get("client"),
                category=tender.get("category"),
                deadline=tender.get("deadline"),
            )

        logger.info(self._msgs.tender_upserted, tender_id=tender["id"])

    async def add_project(self, project: dict):
        """
        Add a project node to the knowledge graph.

        Expected keys: id, name, description, category, year, client, team, certifications
        """
        query = """
        MERGE (p:Project {id: $id})
        SET p.name = $name,
            p.description = $description,
            p.category = $category,
            p.year = $year
        WITH p
        MERGE (c:Client {name: $client})
        MERGE (p)-[:FOR_CLIENT]->(c)
        WITH p
        MERGE (cat:Category {name: $category})
        MERGE (p)-[:HAS_CATEGORY]->(cat)
        """

        async with self._driver.session() as session:
            await session.run(query, **project)

        # Add team member relationships
        if "team" in project and project["team"]:
            for member in project["team"]:
                await self._link_team_member_to_project(project["id"], member)

        # Add certification requirements
        if "certifications" in project and project["certifications"]:
            for cert_name in project["certifications"]:
                await self._link_certification_to_project(project["id"], cert_name)

        logger.info(self._msgs.project_added, project_id=project["id"])

    async def _link_team_member_to_project(self, project_id: str, member: dict):
        """Link a team member to a project with role information."""
        query = """
        MATCH (p:Project {id: $project_id})
        MERGE (t:TeamMember {id: $member_id})
        MERGE (t)-[r:DELIVERED]->(p)
        SET r.role = $role
        """
        async with self._driver.session() as session:
            await session.run(
                query,
                project_id=project_id,
                member_id=member.get("id"),
                role=member.get("role", self._msgs.default_role_team_member),
            )

    async def _link_certification_to_project(self, project_id: str, cert_name: str):
        """Link a certification requirement to a project."""
        query = """
        MATCH (p:Project {id: $project_id})
        MERGE (cert:Certification {name: $cert_name})
        MERGE (p)-[:REQUIRES_CERT]->(cert)
        """
        async with self._driver.session() as session:
            await session.run(query, project_id=project_id, cert_name=cert_name)

    async def add_team_member(self, member: dict):
        """
        Add a team member node to the knowledge graph.

        Expected keys: id, name, title, years_experience, skills, certifications
        """
        query = """
        MERGE (t:TeamMember {id: $id})
        SET t.name = $name,
            t.title = $title,
            t.years_experience = $years_experience,
            t.skills = $skills
        """

        async with self._driver.session() as session:
            await session.run(
                query,
                id=member["id"],
                name=member["name"],
                title=member.get("title", ""),
                years_experience=member.get("years_experience", 0),
                skills=member.get("skills", []),
            )

        # Add certifications
        if "certifications" in member and member["certifications"]:
            for cert in member["certifications"]:
                cert_query = """
                MATCH (t:TeamMember {id: $member_id})
                MERGE (cert:Certification {name: $cert_name})
                MERGE (t)-[:HOLDS]->(cert)
                """
                async with self._driver.session() as session:
                    await session.run(cert_query, member_id=member["id"], cert_name=cert)

    async def add_requirement(self, requirement: dict, tender_id: str, tender: dict | None = None):
        """Add a tender requirement to the knowledge graph and link it to its tender."""
        query = """
        MERGE (t:Tender {id: $tender_id})
        ON CREATE SET t.title = coalesce($tender_title, $tender_id)
        SET t.title = coalesce($tender_title, t.title),
            t.status = coalesce($tender_status, t.status),
            t.client = coalesce($tender_client, t.client),
            t.category = coalesce($tender_category, t.category),
            t.deadline = coalesce($tender_deadline, t.deadline)
        WITH t
        MERGE (r:Requirement {id: $id})
        SET r.text = $text,
            r.identity_hash = $identity_hash,
            r.category = $category,
            r.priority = $priority,
            r.tender_id = $tender_id,
            r.ontology_domain = $ontology_domain,
            r.ontology_subdomain = $ontology_subdomain,
            r.criticality = $criticality,
            r.evidence_type = $evidence_type,
            r.owner_role = $owner_role,
            r.evaluation_axis = $evaluation_axis,
            r.ontology_version = $ontology_version,
            r.mapping_confidence = $mapping_confidence,
            r.page_number = $page_number,
            r.source_document_ref = $source_document_ref,
            r.procedure_key = $procedure_key
        MERGE (t)-[:HAS_REQUIREMENT]->(r)
        """
        tender = tender or {}
        ontology_payload = self._ontology_payload_for_requirement(requirement)
        async with self._driver.session() as session:
            await session.run(
                query,
                id=requirement["id"],
                identity_hash=requirement.get("identity_hash"),
                text=requirement["text"],
                category=requirement.get("category", "general"),
                priority=requirement.get("priority", "medium"),
                ontology_domain=ontology_payload.get("ontology_domain"),
                ontology_subdomain=ontology_payload.get("ontology_subdomain"),
                criticality=ontology_payload.get("criticality"),
                evidence_type=ontology_payload.get("evidence_type"),
                owner_role=ontology_payload.get("owner_role"),
                evaluation_axis=ontology_payload.get("evaluation_axis"),
                ontology_version=ontology_payload.get("ontology_version"),
                mapping_confidence=ontology_payload.get("mapping_confidence"),
                page_number=self._as_int(requirement.get("page_number")),
                source_document_ref=requirement.get("source_document_ref"),
                procedure_key=requirement.get("procedure_key"),
                tender_id=tender_id,
                tender_title=tender.get("title"),
                tender_status=tender.get("status"),
                tender_client=tender.get("client"),
                tender_category=tender.get("category"),
                tender_deadline=tender.get("deadline"),
            )

    async def upsert_evidence_chunk(self, chunk: dict) -> None:
        """Upsert a cited retrieval chunk into Neo4j as ontology-tagged evidence."""

        ontology_payload = self._ontology_payload_for_requirement(chunk)
        query = """
        MERGE (c:EvidenceChunk {id: $id})
        SET c.text = $text,
            c.doc_type = $doc_type,
            c.tender_id = $tender_id,
            c.document_id = $document_id,
            c.chunk_index = $chunk_index,
            c.section_title = $section_title,
            c.page_number = $page_number,
            c.source_document_ref = $source_document_ref,
            c.procedure_key = $procedure_key,
            c.ontology_domain = $ontology_domain,
            c.ontology_subdomain = $ontology_subdomain,
            c.criticality = $criticality,
            c.evidence_type = $evidence_type,
            c.owner_role = $owner_role,
            c.evaluation_axis = $evaluation_axis,
            c.ontology_version = $ontology_version,
            c.mapping_confidence = $mapping_confidence
        """
        async with self._driver.session() as session:
            await session.run(
                query,
                id=chunk["id"],
                text=chunk["text"],
                doc_type=chunk.get("doc_type"),
                tender_id=str(chunk.get("tender_id")) if chunk.get("tender_id") else None,
                document_id=chunk.get("document_id"),
                chunk_index=chunk.get("chunk_index"),
                section_title=chunk.get("section_title"),
                page_number=self._as_int(chunk.get("page_number")),
                source_document_ref=chunk.get("source_document_ref"),
                procedure_key=chunk.get("procedure_key"),
                ontology_domain=ontology_payload.get("ontology_domain"),
                ontology_subdomain=ontology_payload.get("ontology_subdomain"),
                criticality=ontology_payload.get("criticality"),
                evidence_type=ontology_payload.get("evidence_type"),
                owner_role=ontology_payload.get("owner_role"),
                evaluation_axis=ontology_payload.get("evaluation_axis"),
                ontology_version=ontology_payload.get("ontology_version"),
                mapping_confidence=ontology_payload.get("mapping_confidence"),
            )

    async def upsert_graphify_relation(self, relation: Mapping) -> None:
        """Upsert a Graphify-derived relation as auditable Neo4j enrichment."""
        query = """
        MERGE (s:GraphifyConcept {id: $source_id})
        SET s.label = $source_label,
            s.tender_id = $tender_id,
            s.document_id = $document_id,
            s.source_document_ref = $source_document_ref,
            s.source_file = $source_file,
            s.source_location = $source_location
        MERGE (t:GraphifyConcept {id: $target_id})
        SET t.label = $target_label,
            t.tender_id = $tender_id,
            t.document_id = $document_id,
            t.source_document_ref = $source_document_ref
        MERGE (s)-[r:GRAPHIFY_RELATION {relation_uid: $relation_uid}]->(t)
        SET r.relation_type = $relation_type,
            r.confidence = $confidence,
            r.confidence_score = $confidence_score,
            r.review_state = $review_state,
            r.active_for_retrieval = $active_for_retrieval,
            r.metadata_json = $metadata_json
        """
        import hashlib
        import json as _json

        source_id = str(relation["source_id"])
        target_id = str(relation["target_id"])
        relation_type = str(relation["relation_type"])
        uid_seed = "::".join(
            [
                str(relation.get("tender_id") or ""),
                source_id,
                target_id,
                relation_type,
            ]
        )
        relation_uid = hashlib.sha256(uid_seed.encode()).hexdigest()[:32]
        await self._run_cypher(
            query,
            {
                "relation_uid": relation_uid,
                "tender_id": (
                    str(relation.get("tender_id")) if relation.get("tender_id") else None
                ),
                "document_id": relation.get("document_id"),
                "source_document_ref": relation.get("source_document_ref"),
                "source_id": source_id,
                "target_id": target_id,
                "source_label": relation.get("source_label"),
                "target_label": relation.get("target_label"),
                "relation_type": relation_type,
                "confidence": relation.get("confidence"),
                "confidence_score": relation.get("confidence_score"),
                "review_state": relation.get("review_state"),
                "active_for_retrieval": bool(relation.get("active_for_retrieval")),
                "source_file": relation.get("source_file"),
                "source_location": relation.get("source_location"),
                "metadata_json": _json.dumps(
                    relation.get("metadata") or {},
                    ensure_ascii=False,
                    sort_keys=True,
                    default=str,
                ),
            },
        )

    async def update_requirement_snapshot(
        self,
        requirement_id: str,
        snapshot: dict,
    ) -> None:
        """Merge lifecycle snapshot fields onto an existing Requirement node.

        ``snapshot`` accepts the canonical keys ``current_status``,
        ``coverage_status``, ``risk_level``, ``gate_state``,
        ``last_event_type``, ``last_event_at``. Unknown keys are ignored
        so callers can pass partial updates.
        """
        allowed = {
            "current_status",
            "coverage_status",
            "risk_level",
            "gate_state",
            "last_event_type",
            "last_event_at",
        }
        payload = {key: snapshot.get(key) for key in allowed if key in snapshot}
        if not payload:
            return

        query = """
        MERGE (r:Requirement {id: $id})
        SET r.current_status = coalesce($current_status, r.current_status),
            r.coverage_status = coalesce($coverage_status, r.coverage_status),
            r.risk_level = coalesce($risk_level, r.risk_level),
            r.gate_state = coalesce($gate_state, r.gate_state),
            r.last_event_type = coalesce($last_event_type, r.last_event_type),
            r.last_event_at = coalesce($last_event_at, r.last_event_at)
        """

        params = {
            "id": requirement_id,
            "current_status": payload.get("current_status"),
            "coverage_status": payload.get("coverage_status"),
            "risk_level": payload.get("risk_level"),
            "gate_state": payload.get("gate_state"),
            "last_event_type": payload.get("last_event_type"),
            "last_event_at": payload.get("last_event_at"),
        }

        async with self._driver.session() as session:
            await session.run(query, **params)

    async def append_requirement_lifecycle_event(
        self,
        requirement_id: str,
        event: dict,
    ) -> None:
        """Append a RequirementEvent node and link it via HAS_LIFECYCLE_EVENT.

        ``event`` must include ``external_event_id`` (unique). Other fields:
        ``event_type``, ``occurred_at`` (ISO-8601 string), ``actor_id``,
        ``payload`` (JSON-serialisable dict, stored as a JSON string), and
        ``tender_id`` for traceability.
        """
        external_event_id = str(event.get("external_event_id") or "").strip()
        if not external_event_id:
            raise ValueError("external_event_id is required for lifecycle event")

        query = """
        MERGE (r:Requirement {id: $requirement_id})
        MERGE (ev:RequirementEvent {external_event_id: $external_event_id})
        SET ev.event_type = $event_type,
            ev.occurred_at = $occurred_at,
            ev.actor_id = $actor_id,
            ev.tender_id = $tender_id,
            ev.payload_json = $payload_json
        MERGE (r)-[:HAS_LIFECYCLE_EVENT]->(ev)
        """

        import json as _json

        params = {
            "requirement_id": requirement_id,
            "external_event_id": external_event_id,
            "event_type": event.get("event_type"),
            "occurred_at": event.get("occurred_at"),
            "actor_id": event.get("actor_id"),
            "tender_id": event.get("tender_id"),
            "payload_json": _json.dumps(
                event.get("payload") or {},
                ensure_ascii=False,
                sort_keys=True,
                default=str,
            ),
        }

        async with self._driver.session() as session:
            await session.run(query, **params)

    async def fetch_requirement_lifecycle(
        self,
        requirement_id: str,
        *,
        limit: int = 25,
    ) -> dict:
        """Return the snapshot + recent lifecycle events for a Requirement node.

        Used by the explain tool to surface the projected lifecycle without
        re-querying PostgreSQL. Returns ``{"snapshot": {...}, "events": [...]}``;
        empty dicts when the node is missing.
        """
        query = """
        MATCH (r:Requirement {id: $id})
        OPTIONAL MATCH (r)-[:HAS_LIFECYCLE_EVENT]->(ev:RequirementEvent)
        WITH r, ev
        ORDER BY ev.occurred_at DESC
        WITH r, collect(ev)[..$limit] AS events
        RETURN r AS requirement, events
        """

        async with self._driver.session() as session:
            cursor = await session.run(query, id=requirement_id, limit=limit)
            records = await cursor.data()

        if not records:
            return {"snapshot": {}, "events": []}

        record = records[0]
        node = record.get("requirement") or {}
        snapshot = {
            "current_status": node.get("current_status"),
            "coverage_status": node.get("coverage_status"),
            "risk_level": node.get("risk_level"),
            "gate_state": node.get("gate_state"),
            "last_event_type": node.get("last_event_type"),
            "last_event_at": node.get("last_event_at"),
        }
        events = [
            {
                "external_event_id": ev.get("external_event_id"),
                "event_type": ev.get("event_type"),
                "occurred_at": ev.get("occurred_at"),
                "actor_id": ev.get("actor_id"),
                "tender_id": ev.get("tender_id"),
                "payload_json": ev.get("payload_json"),
            }
            for ev in (record.get("events") or [])
            if ev
        ]
        return {"snapshot": snapshot, "events": events}

    async def search(
        self,
        query: str,
        top_k: int | None = None,
        filters: dict | None = None,
        active_profiles: tuple[ProcedureProfile, ...] = (),
    ) -> list[GraphSearchResult]:
        """
        Search the knowledge graph for relevant entities and relationships.

        Uses full-text matching on node properties and returns structured
        context including entity relationships.
        """
        top_k = top_k or settings.rag_top_k_graph
        results: list[GraphSearchResult] = []
        tender_id_filter = self._extract_tender_id_filter(filters)
        ontology_domains = self._ontology_filter_domains(filters)

        if tender_id_filter is not None or ontology_domains:
            evidence_results = await self._search_evidence_chunks(
                query, top_k, filters, active_profiles=active_profiles
            )
            results.extend(evidence_results)
            graphify_results = await self._search_graphify_relations(
                query, top_k, filters, active_profiles=active_profiles
            )
            results.extend(graphify_results)

        if tender_id_filter is not None:
            tender_results = await self._search_tenders(query, top_k, filters)
            results.extend(tender_results)
        elif not ontology_domains:
            project_results = await self._search_projects(query, top_k, filters)
            results.extend(project_results)

            member_results = await self._search_team_members(query, top_k, filters)
            results.extend(member_results)

        if (
            tender_id_filter is not None
            or ontology_domains
            or REQUIREMENT_QUERY_RE.search(query)
        ):
            requirement_results = await self._search_requirements(
                query, top_k, filters, active_profiles=active_profiles
            )
            results.extend(requirement_results)

        # Sort by score and take top_k
        results.sort(key=lambda r: r.score, reverse=True)
        results = results[:top_k]

        logger.debug(self._msgs.graph_search_complete, query_len=len(query), results=len(results))
        return results

    def _extract_tender_id_filter(self, filters: dict | None) -> str | None:
        if not filters:
            return None

        tender_id = filters.get("tender_id")
        if isinstance(tender_id, list):
            tender_id = tender_id[0] if tender_id else None
        if tender_id in (None, ""):
            return None

        return str(tender_id)

    async def _run_cypher(self, cypher: str, parameters: Mapping) -> list[dict]:
        async with self._driver.session() as session:
            cursor = await session.run(cypher, parameters=dict(parameters))
            return await cursor.data()

    async def _search_evidence_chunks(
        self,
        query: str,
        top_k: int,
        filters: dict | None,
        active_profiles: tuple[ProcedureProfile, ...] = (),
    ) -> list[GraphSearchResult]:
        """Search ontology-tagged retrieval chunks stored in the graph."""
        tender_id_filter = self._extract_tender_id_filter(filters)
        ontology_domains = self._ontology_filter_domains(filters)
        keywords = self._query_keywords(
            query, ontology_domains, active_profiles=active_profiles
        )

        cypher = """
        MATCH (c:EvidenceChunk)
        WHERE any(kw IN $keywords WHERE
               toLower(coalesce(c.text, "")) CONTAINS kw
               OR toLower(coalesce(c.section_title, "")) CONTAINS kw)
          AND (
            $tender_id IS NULL
            OR coalesce(toString(c.tender_id), "") = $tender_id
          )
        RETURN c
        LIMIT $limit
        """

        results: list[GraphSearchResult] = []
        records = await self._run_cypher(
            cypher,
            {
                "keywords": keywords,
                "limit": max(top_k * 3, top_k),
                "tender_id": tender_id_filter,
            },
        )

        for record in records:
            result = self._build_evidence_chunk_result(
                record["c"],
                ontology_domains=ontology_domains,
            )
            if result:
                result.score += min(self._keyword_overlap(result.text, keywords), 6) * 0.03
                results.append(result)

        results.sort(key=lambda item: item.score, reverse=True)
        return results[:top_k]

    def _ontology_filter_domains(self, filters: dict | None) -> set[str]:
        if not filters:
            return set()

        raw_value = filters.get("graph_ontology_domain") or filters.get("ontology_domain")
        values = raw_value if isinstance(raw_value, list | tuple | set) else [raw_value]
        domains: set[str] = set()
        for value in values:
            if value in (None, ""):
                continue
            text = str(value).strip()
            domains.update(self._msgs.gold_domain_mapping.get(text.upper(), set()))
            normalized = text.casefold()
            if normalized in self._msgs.allowed_ontology_domains:
                domains.add(normalized)
        return domains

    def _ontology_payload_for_requirement(self, requirement: Mapping) -> dict:
        if requirement.get("ontology_domain"):
            return {
                "ontology_domain": str(requirement.get("ontology_domain")).casefold(),
                "ontology_subdomain": requirement.get("ontology_subdomain") or "non_classificato",
                "criticality": requirement.get("criticality") or "medium",
                "evidence_type": requirement.get("evidence_type") or "documentary_proof",
                "owner_role": requirement.get("owner_role") or "unknown",
                "evaluation_axis": requirement.get("evaluation_axis") or "mandatory",
                "ontology_version": requirement.get("ontology_version") or "tw-ontology-v1",
                "mapping_confidence": requirement.get("mapping_confidence") or 0.8,
            }

        tag = self._ontology_service.tag_text(
            str(requirement.get("text") or ""),
            category=str(requirement.get("category") or "") or None,
            priority=str(requirement.get("priority") or "") or None,
        )
        return tag.model_dump(mode="json")

    @staticmethod
    def _as_int(value) -> int | None:
        if value in (None, ""):
            return None
        try:
            return int(value)
        except (TypeError, ValueError):
            return None

    def _query_keywords(
        self,
        query: str,
        ontology_domains: set[str],
        active_profiles: tuple[ProcedureProfile, ...] = (),
    ) -> list[str]:
        keywords: list[str] = []
        for token in GRAPH_QUERY_TOKEN_RE.findall(str(query or "")):
            stripped = token.strip(".,;:!?()[]{}")
            normalized = stripped.casefold()
            is_acronym = len(stripped) >= 2 and stripped.isupper()
            if (
                (len(normalized) <= 3 and not is_acronym)
                or normalized in self._msgs.query_stopwords
            ):
                continue
            if normalized not in keywords:
                keywords.append(normalized)

        for domain in sorted(ontology_domains):
            for term in self._msgs.query_terms.get(domain, ()):
                if term not in keywords:
                    keywords.append(term)

        for term in active_graph_query_terms(active_profiles or ()):
            if term not in keywords:
                keywords.append(term)

        if not keywords and query:
            keywords.append(str(query).casefold())
        return keywords

    @staticmethod
    def _keyword_overlap(text: str, keywords: list[str]) -> int:
        normalized_text = str(text or "").casefold()
        return sum(1 for keyword in keywords if keyword and keyword in normalized_text)

    def _build_requirement_result(
        self,
        requirement: Mapping,
        tender: Mapping | None,
        ontology_domains: set[str],
    ) -> GraphSearchResult | None:
        ontology_payload = self._ontology_payload_for_requirement(requirement)
        ontology_domain = str(ontology_payload.get("ontology_domain") or "").casefold()
        if ontology_domains and ontology_domain not in ontology_domains:
            return None

        page_number = self._as_int(requirement.get("page_number"))
        source_document_ref = requirement.get("source_document_ref")
        procedure_key = requirement.get("procedure_key")
        score = 0.9 if page_number or source_document_ref else 0.55
        if ontology_domains and ontology_domain:
            score += 0.05

        text_parts = [
            f"{self._msgs.label_requirement}: {requirement.get('text', self._msgs.na)}",
            f"{self._msgs.label_category}: {requirement.get('category', self._msgs.na)}",
            f"{self._msgs.label_priority}: {requirement.get('priority', self._msgs.na)}",
        ]
        onto = f"{ontology_domain}:{ontology_payload.get('ontology_subdomain')}"
        text_parts.append(f"{self._msgs.label_ontology}: {onto}")
        if tender:
            tender_label = tender.get('title', tender.get('id', self._msgs.unknown))
            text_parts.append(f"{self._msgs.label_tender}: {tender_label}")
        if page_number:
            text_parts.append(f"{self._msgs.label_page}: {page_number}")

        metadata = {
            "source": "knowledge_graph",
            "entity_id": requirement.get("id"),
            "tender_id": requirement.get("tender_id"),
            "page_number": page_number,
            "source_document_ref": source_document_ref,
            "procedure_key": procedure_key,
            **ontology_payload,
            "has_provenance": bool(page_number or source_document_ref),
        }
        return GraphSearchResult(
            text="\n".join(text_parts),
            score=score,
            metadata=metadata,
            entity_type="Requirement",
            relationships=[
                {
                    "type": "BELONGS_TO_TENDER",
                    "target": tender.get("title") if tender else None,
                }
            ],
        )

    def _build_evidence_chunk_result(
        self,
        chunk: Mapping,
        ontology_domains: set[str],
    ) -> GraphSearchResult | None:
        ontology_payload = self._ontology_payload_for_requirement(chunk)
        ontology_domain = str(ontology_payload.get("ontology_domain") or "").casefold()
        if ontology_domains and ontology_domain not in ontology_domains:
            return None

        text = str(chunk.get("text") or "").strip()
        if not text:
            return None

        page_number = self._as_int(chunk.get("page_number"))
        source_document_ref = chunk.get("source_document_ref")
        metadata = {
            "source": "knowledge_graph",
            "entity_type": "EvidenceChunk",
            "entity_id": chunk.get("id"),
            "tender_id": chunk.get("tender_id"),
            "doc_type": chunk.get("doc_type"),
            "document_id": chunk.get("document_id"),
            "chunk_index": chunk.get("chunk_index"),
            "section_title": chunk.get("section_title"),
            "page_number": page_number,
            "source_document_ref": source_document_ref,
            "procedure_key": chunk.get("procedure_key"),
            **ontology_payload,
            "has_provenance": bool(page_number or source_document_ref),
        }
        return GraphSearchResult(
            text=text,
            score=0.95 if metadata["has_provenance"] else 0.6,
            metadata=metadata,
            entity_type="EvidenceChunk",
            relationships=[],
        )

    async def _search_graphify_relations(
        self,
        query: str,
        top_k: int,
        filters: dict | None,
        active_profiles: tuple[ProcedureProfile, ...] = (),
    ) -> list[GraphSearchResult]:
        """Search Graphify-derived relation nodes imported into Neo4j."""

        if self._driver is None:
            return []

        tender_id_filter = self._extract_tender_id_filter(filters)
        ontology_domains = self._ontology_filter_domains(filters)
        keywords = self._query_keywords(
            query,
            ontology_domains,
            active_profiles=active_profiles,
        )
        cypher = """
        MATCH (s:GraphifyConcept)-[r:GRAPHIFY_RELATION]->(t:GraphifyConcept)
        WHERE r.active_for_retrieval = true
          AND (
            $tender_id IS NULL
            OR coalesce(toString(s.tender_id), toString(t.tender_id), "") = $tender_id
          )
          AND any(kw IN $keywords WHERE
               toLower(coalesce(s.label, "")) CONTAINS kw
               OR toLower(coalesce(t.label, "")) CONTAINS kw
               OR toLower(coalesce(r.relation_type, "")) CONTAINS kw
               OR toLower(coalesce(r.metadata_json, "")) CONTAINS kw)
        // neo4j driver 6 returns relationships as tuples that omit their own
        // properties; properties(r) yields a plain mapping on drivers 5 and 6.
        RETURN s, properties(r) AS r, t
        LIMIT $limit
        """
        records = await self._run_cypher(
            cypher,
            {
                "keywords": keywords,
                "limit": top_k,
                "tender_id": tender_id_filter,
            },
        )

        results: list[GraphSearchResult] = []
        for record in records:
            result = self._build_graphify_relation_result(
                record.get("s"),
                record.get("r"),
                record.get("t"),
            )
            if result:
                result.score += min(self._keyword_overlap(result.text, keywords), 6) * 0.03
                results.append(result)

        results.sort(key=lambda item: item.score, reverse=True)
        return results[:top_k]

    def _build_graphify_relation_result(
        self,
        source: Mapping | None,
        relation: Mapping | None,
        target: Mapping | None,
    ) -> GraphSearchResult | None:
        if not source or not relation or not target:
            return None

        source_label = str(source.get("label") or source.get("id") or "").strip()
        target_label = str(target.get("label") or target.get("id") or "").strip()
        relation_type = str(relation.get("relation_type") or "RELATED_TO").strip()
        if not source_label or not target_label:
            return None

        metadata_json = self._parse_graphify_metadata(relation.get("metadata_json"))
        confidence_score = self._as_float(relation.get("confidence_score"), default=0.75)
        tender_id = source.get("tender_id") or target.get("tender_id")
        document_id = (
            source.get("document_id")
            or target.get("document_id")
            or metadata_json.get("document_id")
        )
        source_document_ref = (
            source.get("source_document_ref") or target.get("source_document_ref")
            or metadata_json.get("source_document_ref")
        )
        source_file = (
            source.get("source_file")
            or target.get("source_file")
            or relation.get("source_file")
            or metadata_json.get("source_file")
        )
        source_location = (
            source.get("source_location")
            or target.get("source_location")
            or relation.get("source_location")
            or metadata_json.get("source_location")
        )
        metadata = {
            **metadata_json,
            "source": "graphify",
            "entity_type": "GraphifyRelation",
            "entity_id": relation.get("relation_uid"),
            "relation_uid": relation.get("relation_uid"),
            "source_id": source.get("id"),
            "target_id": target.get("id"),
            "source_node": source_label,
            "target_node": target_label,
            "relation_type": relation_type,
            "confidence": relation.get("confidence"),
            "confidence_score": confidence_score,
            "review_state": relation.get("review_state"),
            "active_for_retrieval": bool(relation.get("active_for_retrieval", True)),
            "tender_id": tender_id,
            "document_id": document_id,
            "source_document_ref": source_document_ref,
            "source_file": source_file,
            "source_location": source_location,
            "coverage_slot": self._graphify_relation_coverage_slot(
                source_label,
                relation_type,
                target_label,
            ),
            "has_provenance": bool(source_document_ref or source_file),
        }
        text = (
            f"Graphify relation: {source_label} --{relation_type}--> {target_label}\n"
            f"Confidence: {relation.get('confidence') or confidence_score}"
        )
        if source_document_ref:
            text = f"{text}\nSource: {source_document_ref}"

        return GraphSearchResult(
            text=text,
            score=0.75 + min(confidence_score, 1.0) * 0.2,
            metadata=metadata,
            entity_type="GraphifyRelation",
            relationships=[
                {
                    "type": relation_type,
                    "source": source_label,
                    "target": target_label,
                    "confidence": relation.get("confidence"),
                    "confidence_score": confidence_score,
                }
            ],
        )

    @staticmethod
    def _parse_graphify_metadata(value) -> dict:
        if isinstance(value, Mapping):
            return dict(value)
        if not value:
            return {}
        try:
            loaded = json.loads(str(value))
        except (TypeError, ValueError, json.JSONDecodeError):
            return {}
        return dict(loaded) if isinstance(loaded, Mapping) else {}

    @staticmethod
    def _as_float(value, *, default: float = 0.0) -> float:
        try:
            return float(value)
        except (TypeError, ValueError):
            return default

    @staticmethod
    def _graphify_relation_coverage_slot(
        source_label: str,
        relation_type: str,
        target_label: str,
    ) -> str:
        text = f"{source_label} {relation_type} {target_label}".casefold()
        if any(term in text for term in ("sla", "penal", "service level")):
            return "sla_penalties"
        if any(term in text for term in ("cert", "iso", "qualificazione")):
            return "certifications"
        if any(term in text for term in ("document", "dgue", "garanzia", "cauzione")):
            return "documents"
        if any(term in text for term in ("import", "canone", "massimale", "euro")):
            return "amounts"
        if any(term in text for term in ("durata", "mesi", "giorni")):
            return "duration"
        if any(term in text for term in ("scaden", "termine", "deadline")):
            return "deadlines"
        return "requirements"

    async def _search_tenders(
        self,
        query: str,
        top_k: int,
        filters: dict | None,
    ) -> list[GraphSearchResult]:
        """Return scoped tender context when the query is limited to a specific tender."""
        tender_id = self._extract_tender_id_filter(filters)
        if tender_id is None:
            return []

        cypher = """
        MATCH (t:Tender {id: $tender_id})
        OPTIONAL MATCH (t)-[:HAS_REQUIREMENT]->(r:Requirement)
        WITH t, collect(r)[..5] AS requirements
        RETURN t, requirements
        LIMIT 1
        """

        results: list[GraphSearchResult] = []
        records = await self._run_cypher(cypher, {"tender_id": tender_id})

        for record in records:
            tender = record["t"]
            requirements = record.get("requirements", [])

            tender_title = tender.get('title', tender.get('id', self._msgs.unknown))
            text_parts = [
                f"{self._msgs.label_tender}: {tender_title}",
            ]

            if tender.get("client"):
                text_parts.append(f"{self._msgs.label_client}: {tender.get('client')}")
            if tender.get("category"):
                text_parts.append(f"{self._msgs.label_category}: {tender.get('category')}")
            if tender.get("status"):
                text_parts.append(f"{self._msgs.label_status}: {tender.get('status')}")
            if tender.get("deadline"):
                text_parts.append(f"{self._msgs.label_deadline}: {tender.get('deadline')}")

            requirement_summaries = [
                str(requirement.get("text") or "").strip()
                for requirement in requirements
                if requirement and str(requirement.get("text") or "").strip()
            ]
            if requirement_summaries:
                known_reqs = "; ".join(requirement_summaries[:5])
                text_parts.append(f"{self._msgs.label_known_requirements}: {known_reqs}")

            results.append(
                GraphSearchResult(
                    text="\n".join(text_parts),
                    score=0.95,
                    metadata={
                        "source": "knowledge_graph",
                        "entity_id": tender.get("id"),
                        "tender_id": tender.get("id"),
                    },
                    entity_type="Tender",
                    relationships=[
                        {"type": "HAS_REQUIREMENT", "target": summary}
                        for summary in requirement_summaries[:5]
                    ],
                )
            )

        return results

    async def _search_projects(
        self,
        query: str,
        top_k: int,
        filters: dict | None,
    ) -> list[GraphSearchResult]:
        """Search for projects matching the query."""
        cypher = """
        WITH [kw IN split(toLower($query), " ") WHERE size(kw) > 3] AS raw_keywords
        WITH CASE
            WHEN size(raw_keywords) = 0 THEN [toLower($query)]
            ELSE raw_keywords
        END AS keywords
        MATCH (p:Project)
        WHERE any(kw IN keywords WHERE
               toLower(coalesce(p.name, "")) CONTAINS kw
               OR toLower(coalesce(p.description, "")) CONTAINS kw
               OR toLower(coalesce(p.category, "")) CONTAINS kw)
        OPTIONAL MATCH (p)-[:FOR_CLIENT]->(c:Client)
        OPTIONAL MATCH (p)-[:HAS_CATEGORY]->(cat:Category)
        OPTIONAL MATCH (t:TeamMember)-[r:DELIVERED]->(p)
        OPTIONAL MATCH (p)-[:REQUIRES_CERT]->(cert:Certification)
        RETURN p, c, cat,
               collect(DISTINCT {name: t.name, role: r.role}) AS team,
               collect(DISTINCT cert.name) AS certifications
        LIMIT $top_k
        """

        results: list[GraphSearchResult] = []
        records = await self._run_cypher(cypher, {"query": query, "top_k": top_k})

        for record in records:
            project = record["p"]
            client = record.get("c")
            team = record.get("team", [])
            certs = record.get("certifications", [])

            client_name = client.get('name', self._msgs.na) if client else self._msgs.na
            text_parts = [
                f"Project: {project.get('name', self._msgs.unknown)}",
                f"{self._msgs.label_description}: {project.get('description', self._msgs.na)}",
                f"{self._msgs.label_category}: {project.get('category', self._msgs.na)}",
                f"{self._msgs.label_client}: {client_name}",
                f"{self._msgs.label_year}: {project.get('year', self._msgs.na)}",
            ]

            if team:
                team_str = ", ".join(
                    f"{m['name']} ({m.get('role', self._msgs.na)})"
                    for m in team
                    if m.get("name")
                )
                text_parts.append(f"{self._msgs.label_team}: {team_str}")

            if certs:
                certs_list = ", ".join(c for c in certs if c)
                text_parts.append(f"{self._msgs.label_certifications}: {certs_list}")

            relationships = [
                {"type": "FOR_CLIENT", "target": client.get("name") if client else None},
                *[
                    {"type": "DELIVERED_BY", "target": m["name"], "role": m.get("role")}
                    for m in team
                    if m.get("name")
                ],
                *[{"type": "REQUIRES_CERT", "target": c} for c in certs if c],
            ]

            results.append(
                GraphSearchResult(
                    text="\n".join(text_parts),
                    score=1.0,  # Exact match from graph
                    metadata={"source": "knowledge_graph", "entity_id": project.get("id")},
                    entity_type="Project",
                    relationships=[r for r in relationships if r.get("target")],
                )
            )

        return results

    async def _search_team_members(
        self,
        query: str,
        top_k: int,
        filters: dict | None,
    ) -> list[GraphSearchResult]:
        """Search for team members matching the query."""
        cypher = """
        WITH [kw IN split(toLower($query), " ") WHERE size(kw) > 3] AS raw_keywords
        WITH CASE
            WHEN size(raw_keywords) = 0 THEN [toLower($query)]
            ELSE raw_keywords
        END AS keywords
        MATCH (t:TeamMember)
        WHERE any(kw IN keywords WHERE
               toLower(coalesce(t.name, "")) CONTAINS kw
               OR toLower(coalesce(t.title, "")) CONTAINS kw
               OR ANY(skill IN coalesce(t.skills, [])
                      WHERE toLower(coalesce(skill, "")) CONTAINS kw))
        OPTIONAL MATCH (t)-[:HOLDS]->(cert:Certification)
        OPTIONAL MATCH (t)-[r:DELIVERED]->(p:Project)
        RETURN t,
               collect(DISTINCT cert.name) AS certifications,
               collect(DISTINCT {name: p.name, role: r.role}) AS projects
        LIMIT $top_k
        """

        results: list[GraphSearchResult] = []
        records = await self._run_cypher(cypher, {"query": query, "top_k": top_k})

        for record in records:
            member = record["t"]
            certs = record.get("certifications", [])
            projects = record.get("projects", [])

            text_parts = [
                f"{self._msgs.label_team_member}: {member.get('name', self._msgs.unknown)}",
                f"{self._msgs.label_title}: {member.get('title', self._msgs.na)}",
            ]
            exp_val = member.get('years_experience', self._msgs.na)
            text_parts.append(f"{self._msgs.label_experience}: {exp_val} years")

            if certs:
                certs_list = ", ".join(c for c in certs if c)
                text_parts.append(f"{self._msgs.label_certifications}: {certs_list}")

            if projects:
                proj_str = ", ".join(
                    f"{p['name']} ({p.get('role', self._msgs.na)})"
                    for p in projects
                    if p.get("name")
                )
                text_parts.append(f"{self._msgs.label_projects}: {proj_str}")

            relationships = [
                *[{"type": "HOLDS_CERT", "target": c} for c in certs if c],
                *[
                    {"type": "DELIVERED_PROJECT", "target": p["name"], "role": p.get("role")}
                    for p in projects
                    if p.get("name")
                ],
            ]

            results.append(
                GraphSearchResult(
                    text="\n".join(text_parts),
                    score=0.9,
                    metadata={"source": "knowledge_graph", "entity_id": member.get("id")},
                    entity_type="TeamMember",
                    relationships=[r for r in relationships if r.get("target")],
                )
            )

        return results

    async def _search_requirements(
        self,
        query: str,
        top_k: int,
        filters: dict | None,
        active_profiles: tuple[ProcedureProfile, ...] = (),
    ) -> list[GraphSearchResult]:
        """Search for tender requirements matching the query."""
        tender_id_filter = self._extract_tender_id_filter(filters)
        ontology_domains = self._ontology_filter_domains(filters)
        keywords = self._query_keywords(
            query, ontology_domains, active_profiles=active_profiles
        )

        cypher = """
        MATCH (r:Requirement)
        OPTIONAL MATCH (t:Tender)-[:HAS_REQUIREMENT]->(r)
        WHERE any(kw IN $keywords WHERE
               toLower(coalesce(r.text, "")) CONTAINS kw
               OR toLower(coalesce(r.category, "")) CONTAINS kw)
          AND (
            $tender_id IS NULL
            OR coalesce(toString(r.tender_id), toString(t.id), "") = $tender_id
          )
        RETURN r, t
        LIMIT $limit
        """

        results: list[GraphSearchResult] = []
        records = await self._run_cypher(
            cypher,
            {
                "keywords": keywords,
                "limit": top_k,
                "tender_id": tender_id_filter,
            },
        )

        for record in records:
            req = record["r"]
            tender = record.get("t")
            result = self._build_requirement_result(
                req,
                tender=tender,
                ontology_domains=ontology_domains,
            )
            if result:
                result.score += min(self._keyword_overlap(result.text, keywords), 6) * 0.03
                results.append(result)

        results.sort(key=lambda item: item.score, reverse=True)
        return results[:top_k]

    async def get_compliance_context(self, requirement_text: str) -> list[GraphSearchResult]:
        """Get relevant context for compliance checking."""
        return await self.search(requirement_text, top_k=5)

    async def shutdown(self):
        """Close the Neo4j driver connection."""
        if self._driver:
            await self._driver.close()
            logger.info("Neo4j connection closed")
