"""
TenderWriter — RAG API

Endpoints for the HybridRAG engine: query, generate sections,
check compliance, and analyze requirements.
"""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import UserResponse, get_current_user
from app.api.tenders import check_tender_access
from app.config import settings
from app.db.database import get_db
from app.models import AppSettings, Document, SearchHistory, Tender, TenderPermission
from app.privacy_audit import persist_privacy_audit
from app.privacy_policy import EffectivePrivacyPolicy, resolve_effective_privacy_policy
from app.rag.engine import QueryMode, RAGQuery
from app.rag.planningcoverage import (
    PLANNING_COVERAGE_SETTINGS_KEY,
    normalize_planning_coverage_config,
)
from app.rag.procedure_guardrails import (
    GUARDRAIL_SETTINGS_KEY,
    normalize_guardrail_config,
)
from app.services.rag_search_session_service import RAGSearchSessionService

router = APIRouter()


def _encode_sse_data(payload: str) -> str:
    """Encode text as a valid SSE data frame, preserving embedded newlines."""
    normalized = str(payload).replace("\r\n", "\n").replace("\r", "\n")
    return "".join(f"data: {line}\n" for line in normalized.split("\n")) + "\n"


async def _load_runtime_anonymizer_enabled(db: AsyncSession) -> bool:
    result = await db.execute(select(AppSettings).limit(1))
    row = result.scalar_one_or_none()
    if row and isinstance(row.data, dict) and "anonymizer_enabled" in row.data:
        return bool(row.data["anonymizer_enabled"])
    return settings.anonymizer_enabled


async def _resolve_runtime_privacy_policy(
    db: AsyncSession,
    *,
    route_key: str = "tender",
    tender_id: int | None = None,
) -> EffectivePrivacyPolicy:
    anonymizer_enabled = await _load_runtime_anonymizer_enabled(db)
    return await resolve_effective_privacy_policy(
        db,
        route_key=route_key,
        tender_id=tender_id,
        anonymizer_enabled_override=anonymizer_enabled,
    )


# ── Schemas ──


class RAGQueryRequest(BaseModel):
    query: str
    mode: str = "qa"
    filters: dict = {}
    top_k: int | None = None
    retrieval_top_k: int | None = None
    temperature: float = 0.3
    stream: bool = False
    save_history: bool = True
    retrievers: dict[str, bool] = {}
    fusion_weights: dict[str, float] = {}
    route_key: str = "global"
    tender_id: int | None = None
    document_id: int | None = None
    context_mode: str = "chunks"


class GenerateSectionRequest(BaseModel):
    query: str
    section_title: str
    instructions: str = ""
    requirements: str = ""
    filters: dict = {}
    temperature: float = 0.3
    route_key: str = "tender"
    tender_id: int | None = None


class ComplianceCheckRequest(BaseModel):
    requirement: str
    section_content: str
    filters: dict = {}
    route_key: str = "tender"
    tender_id: int | None = None


class AnalyzeRequirementsRequest(BaseModel):
    document_text: str
    route_key: str = "tender"
    tender_id: int | None = None


class RAGSourceResponse(BaseModel):
    text: str
    score: float
    metadata: dict
    retriever_sources: list[str] = []
    source_scores: dict[str, float] = {}


class RAGCoverageFacetResponse(BaseModel):
    key: str
    label: str | None = None
    status: str
    required: bool = False
    evidence_count: int = 0
    fact_count: int = 0
    relation_count: int = 0
    missing_reason: str | None = None


class RAGCoverageResponse(BaseModel):
    score: float
    facets: list[RAGCoverageFacetResponse] = []
    missing_required_facets: list[str] = []
    contradictions: list[dict] = []


class RAGResponse(BaseModel):
    answer: str
    sources: list[RAGSourceResponse]
    mode: str
    llm_route: str | None = None
    anonymized: bool = False
    coverage: RAGCoverageResponse | None = None
    trace_id: int | None = None


# Settings Overrides Schema
class LLMSettingsPayload(BaseModel):
    temperature: float | None = None
    top_p: float | None = None
    presence_penalty: float | None = None
    frequency_penalty: float | None = None
    repeat_penalty: float | None = None
    repeat_last_n: int | None = None
    dry_multiplier: float | None = None
    dry_base: float | None = None
    dry_allowed_length: int | None = None
    max_tokens: int | None = None


class GuardrailConfigPayload(BaseModel):
    enabled: bool | None = None
    mode: str | None = None
    onlyTenderOverview: bool | None = None
    blockOnConflict: bool | None = None
    blockOnUnverifiedNumbers: bool | None = None
    blockOnCrossProcedureMixing: bool | None = None


async def _resolve_active_profile_ids(
    db: AsyncSession, tender_id: int | None
) -> tuple[str, ...]:
    """Resolve persistent procedure profile ids from ``tenders.profile_id``.

    Returns the tender's configured profile id as a single-element tuple, or an
    empty tuple when there is no tender or no profile assigned (base profile).
    """
    if tender_id is None:
        return ()
    result = await db.execute(select(Tender).where(Tender.id == tender_id))
    if result is None:
        return ()
    tender = result.scalar_one_or_none()
    if tender is not None and tender.profile_id:
        return (tender.profile_id,)
    return ()


def _should_save_search_history(data: RAGQueryRequest) -> bool:
    return bool(data.save_history)


async def _audit_rag_result(
    *,
    db: AsyncSession,
    action: str,
    current_user: UserResponse,
    rag_query: RAGQuery,
    policy: EffectivePrivacyPolicy,
    llm_route: str | None,
    anonymized: bool,
    payload: dict,
) -> None:
    await persist_privacy_audit(
        db=db,
        action=action,
        current_user=current_user,
        tender_id=rag_query.tender_id,
        route_key=rag_query.route_key,
        llm_route=llm_route,
        anonymized=anonymized,
        target_id=policy.target_id,
        target_provider=policy.target_provider,
        target_base_url=policy.target_base_url,
        payload=payload,
    )


# ── Routes ──


async def _load_llm_settings(db: AsyncSession) -> dict:
    result = await db.execute(select(AppSettings).limit(1))
    if result is None:
        return {}
    row = result.scalar_one_or_none()
    if row and isinstance(row.data, dict) and "llm_settings" in row.data:
        return row.data["llm_settings"]
    return {}


async def _load_planning_coverage_config(db: AsyncSession) -> dict:
    result = await db.execute(select(AppSettings).limit(1))
    if result is None:
        return normalize_planning_coverage_config(None)
    row = result.scalar_one_or_none()
    if row and isinstance(row.data, dict):
        return normalize_planning_coverage_config(row.data.get(PLANNING_COVERAGE_SETTINGS_KEY))
    return normalize_planning_coverage_config(None)


async def _load_guardrail_config(db: AsyncSession) -> dict:
    result = await db.execute(select(AppSettings).limit(1))
    if result is None:
        return normalize_guardrail_config(None)
    row = result.scalar_one_or_none()
    if row and isinstance(row.data, dict):
        return normalize_guardrail_config(row.data.get(GUARDRAIL_SETTINGS_KEY))
    return normalize_guardrail_config(None)


@router.get("/llmsetting", response_model=LLMSettingsPayload)
async def get_llm_settings(
    current_user: UserResponse = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    """Get the current dynamic LLM override settings."""
    result = await db.execute(select(AppSettings).limit(1))
    row = result.scalar_one_or_none()

    settings_data = {}
    if row and isinstance(row.data, dict) and "llm_settings" in row.data:
        settings_data = row.data["llm_settings"]

    return LLMSettingsPayload(**settings_data)


@router.post("/llmsetting", response_model=LLMSettingsPayload)
async def update_llm_settings(
    payload: LLMSettingsPayload,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Update global LLM override settings. Null fields are removed."""
    result = await db.execute(select(AppSettings).limit(1))
    row = result.scalar_one_or_none()

    if not row:
        row = AppSettings(data={"llm_settings": {}})
        db.add(row)

    if not isinstance(row.data, dict):
        row.data = {}

    current_settings = row.data.get("llm_settings", {})

    pay_dict = payload.model_dump(exclude_unset=True)
    for key, val in pay_dict.items():
        if val is None:
            current_settings.pop(key, None)
        else:
            current_settings[key] = val

    # Force SQLAlchemy to detect JSONB mutation
    new_data = dict(row.data)
    new_data["llm_settings"] = current_settings
    row.data = new_data

    await db.commit()

    return LLMSettingsPayload(**current_settings)


@router.get("/guardrail", response_model=dict)
async def get_guardrail_config(
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Return effective RAG guardrail config (DB override merged with defaults)."""
    return await _load_guardrail_config(db)


@router.post("/guardrail", response_model=dict)
async def update_guardrail_config(
    payload: GuardrailConfigPayload,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Update RAG guardrail config. Null fields leave the stored value untouched."""
    result = await db.execute(select(AppSettings).limit(1))
    row = result.scalar_one_or_none()

    if not row:
        row = AppSettings(data={})
        db.add(row)

    if not isinstance(row.data, dict):
        row.data = {}

    stored = dict(row.data.get(GUARDRAIL_SETTINGS_KEY) or {})
    pay_dict = payload.model_dump(exclude_unset=True)
    for key, val in pay_dict.items():
        if val is None:
            continue
        stored[key] = val

    normalized = normalize_guardrail_config(stored)

    new_data = dict(row.data)
    new_data[GUARDRAIL_SETTINGS_KEY] = normalized
    row.data = new_data

    await db.commit()

    return normalized


_VALID_ROUTE_KEYS = ("tender", "global")
_VALID_CONTEXT_MODES = ("chunks", "full_document")


async def _load_accessible_document(
    db: AsyncSession, document_id: int, current_user: UserResponse
) -> Document:
    """Load a document and enforce tender-level access when it belongs to one."""
    result = await db.execute(select(Document).where(Document.id == document_id))
    document = result.scalar_one_or_none()
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found")
    if document.tender_id is not None:
        await check_tender_access(document.tender_id, current_user, db)
    return document


@router.post("/query", response_model=RAGResponse)
async def rag_query(
    data: RAGQueryRequest,
    request: Request,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Query the HybridRAG engine and save to search history.

    Supports modes: search, qa, write_section, exec_summary, analyze_reqs, compliance
    """
    if data.route_key not in _VALID_ROUTE_KEYS:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid route_key: {data.route_key}. Valid: {list(_VALID_ROUTE_KEYS)}",
        )
    if data.route_key == "tender":
        if data.tender_id is None:
            raise HTTPException(
                status_code=400,
                detail="tender_id is required when route_key='tender'",
            )
        await check_tender_access(data.tender_id, current_user, db)
    elif data.tender_id is not None:
        raise HTTPException(
            status_code=400,
            detail="tender_id must be omitted when route_key='global'",
        )
    if data.context_mode not in _VALID_CONTEXT_MODES:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Invalid context_mode: {data.context_mode}. "
                f"Valid: {list(_VALID_CONTEXT_MODES)}"
            ),
        )
    if data.context_mode == "full_document" and data.document_id is None:
        raise HTTPException(
            status_code=400,
            detail="document_id is required when context_mode='full_document'",
        )
    if data.document_id is not None:
        await _load_accessible_document(db, data.document_id, current_user)

    engine = request.app.state.rag_engine
    policy = await _resolve_runtime_privacy_policy(
        db,
        route_key=data.route_key,
        tender_id=data.tender_id,
    )

    try:
        mode = QueryMode(data.mode)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid mode: {data.mode}. Valid modes: {[m.value for m in QueryMode]}",
        ) from exc

    enforced_filters = dict(data.filters or {})
    if data.tender_id is not None:
        enforced_filters["tender_id"] = data.tender_id
    if data.document_id is not None:
        enforced_filters.setdefault("document_id", data.document_id)

    settings_snapshot = {
        "mode": data.mode,
        "filters": enforced_filters,
        "top_k": data.top_k,
        "retrieval_top_k": data.retrieval_top_k,
        "temperature": data.temperature,
        "retrievers": dict(data.retrievers or {}),
        "fusion_weights": dict(data.fusion_weights or {}),
        "stream": bool(data.stream),
        "route_key": data.route_key,
        "tender_id": data.tender_id,
        "document_id": data.document_id,
        "context_mode": data.context_mode,
    }

    active_profile_ids = await _resolve_active_profile_ids(db, data.tender_id)

    rag_query = RAGQuery(
        text=data.query,
        mode=mode,
        filters=enforced_filters,
        top_k=data.top_k,
        retrieval_top_k=data.retrieval_top_k,
        temperature=data.temperature,
        retrievers=data.retrievers,
        fusion_weights=data.fusion_weights,
        document_id=data.document_id,
        context_mode=data.context_mode,
        anonymizer_enabled_override=policy.anonymizer_enabled,
        route_key=policy.route_key,
        tender_id=policy.tender_id,
        external_target_url=policy.target_base_url,
        external_target_model=policy.target_model,
        external_target_provider=policy.target_provider,
        external_target_api_key=policy.target_api_key,
        external_target_id=policy.target_id,
        external_target_timeout_ms=policy.target_timeout_ms,
        sampler_overrides=await _load_llm_settings(db),
        planning_coverage_config=await _load_planning_coverage_config(db),
        guardrail_config=await _load_guardrail_config(db),
        active_profile_ids=active_profile_ids,
    )

    if data.stream:
        # Streaming response
        async def stream_generator():
            full_response = ""
            stream_error: Exception | None = None
            try:
                async for token in engine.query_stream(rag_query, db_session=db):
                    full_response += token
                    yield _encode_sse_data(token)
            except Exception as exc:  # pragma: no cover - covered via streamed response tests
                stream_error = exc
                yield _encode_sse_data(
                    json.dumps(
                        {
                            "type": "error",
                            "message": str(exc),
                        }
                    )
                )

            # Save history when stream completes
            try:
                if stream_error is None and _should_save_search_history(data):
                    history = SearchHistory(
                        user_id=current_user.id,
                        query=data.query,
                        response=full_response,
                        tender_id=data.tender_id,
                        route_key=data.route_key,
                        llm_route=None,
                        anonymized=policy.mode == "external_anonymized",
                        retrieval_version=settings.rag_retrieval_version,
                        sources_json=None,
                        settings_json=settings_snapshot,
                    )
                    db.add(history)
                await _audit_rag_result(
                    db=db,
                    action="rag_query_stream",
                    current_user=current_user,
                    rag_query=rag_query,
                    policy=policy,
                    llm_route=None,
                    anonymized=policy.mode == "external_anonymized",
                    payload={
                        "mode": mode.value,
                        "stream": True,
                        "policy": policy.as_dict(),
                        "error": str(stream_error) if stream_error else None,
                    },
                )
                await db.commit()
            except Exception:
                import structlog

                structlog.get_logger().warning(
                    "Failed to save search history during stream",
                    user_id=current_user.id,
                )

            yield _encode_sse_data("[DONE]")

        return StreamingResponse(
            stream_generator(),
            media_type="text/event-stream",
        )

    result = await engine.query(rag_query, db_session=db)
    trace_id = result.trace_id
    accumulator = getattr(result, "accumulator", None)
    if trace_id is None and accumulator is not None and settings.rag_inference_accumulator_enabled:
        try:
            trace_id = await RAGSearchSessionService().persist(
                db,
                accumulator,
                user_id=getattr(current_user, "id", None),
            )
        except Exception as exc:
            import structlog

            structlog.get_logger().warning(
                "Failed to persist RAG inference accumulator trace",
                error=str(exc),
                user_id=getattr(current_user, "id", None),
            )

    # Save to history
    if _should_save_search_history(data):
        history = SearchHistory(
            user_id=current_user.id,
            query=data.query,
            response=result.answer,
            tender_id=data.tender_id,
            route_key=data.route_key,
            llm_route=result.llm_route.value if result.llm_route else None,
            anonymized=result.anonymized,
            retrieval_version=settings.rag_retrieval_version,
            sources_json=[
                {
                    "text": s.get("text", ""),
                    "score": s.get("score", 0),
                    "metadata": s.get("metadata", {}),
                    "retriever_sources": s.get("retriever_sources", []),
                    "source_scores": s.get("source_scores", {}),
                }
                for s in result.sources
            ],
            settings_json=settings_snapshot,
        )
        db.add(history)
    await _audit_rag_result(
        db=db,
        action="rag_query",
        current_user=current_user,
        rag_query=rag_query,
        policy=policy,
        llm_route=result.llm_route.value if result.llm_route else None,
        anonymized=result.anonymized,
        payload={"mode": mode.value, "stream": False, "policy": policy.as_dict()},
    )
    await db.commit()

    return RAGResponse(
        answer=result.answer,
        sources=[
            RAGSourceResponse(
                text=s["text"],
                score=s.get("score", 0),
                metadata=s.get("metadata", {}),
                retriever_sources=s.get("retriever_sources", []),
                source_scores=s.get("source_scores", {}),
            )
            for s in result.sources
        ],
        mode=result.mode.value,
        llm_route=result.llm_route.value if result.llm_route else None,
        anonymized=result.anonymized,
        coverage=result.coverage,
        trace_id=trace_id,
    )


@router.get("/history")
async def get_search_history(
    current_user: UserResponse = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    """Get the search history for the current user."""
    result = await db.execute(
        select(SearchHistory)
        .where(SearchHistory.user_id == current_user.id)
        .order_by(SearchHistory.created_at.desc())
        .limit(50)
    )
    history = result.scalars().all()

    return [
        {"id": h.id, "query": h.query, "response": h.response, "created_at": h.created_at}
        for h in history
    ]


@router.delete("/history")
async def clear_search_history(
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Delete the current user's search history."""
    result = await db.execute(delete(SearchHistory).where(SearchHistory.user_id == current_user.id))
    await db.commit()
    return {"deleted": int(result.rowcount or 0)}


@router.post("/generate-section", response_model=RAGResponse)
async def generate_section(
    data: GenerateSectionRequest,
    request: Request,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Generate a proposal section using RAG.

    Retrieves relevant context and generates professional proposal text
    for the specified section.
    """
    engine = request.app.state.rag_engine
    policy = await _resolve_runtime_privacy_policy(
        db,
        route_key=data.route_key,
        tender_id=data.tender_id,
    )

    active_profile_ids = await _resolve_active_profile_ids(db, data.tender_id)

    rag_query = RAGQuery(
        text=data.query,
        mode=QueryMode.WRITE_SECTION,
        section_title=data.section_title,
        instructions=data.instructions,
        requirements=data.requirements,
        filters=data.filters,
        temperature=data.temperature,
        anonymizer_enabled_override=policy.anonymizer_enabled,
        route_key=policy.route_key,
        tender_id=policy.tender_id,
        external_target_url=policy.target_base_url,
        external_target_model=policy.target_model,
        external_target_provider=policy.target_provider,
        external_target_api_key=policy.target_api_key,
        external_target_id=policy.target_id,
        external_target_timeout_ms=policy.target_timeout_ms,
        sampler_overrides=await _load_llm_settings(db),
        active_profile_ids=active_profile_ids,
    )

    result = await engine.query(rag_query, db_session=db)
    await _audit_rag_result(
        db=db,
        action="rag_generate_section",
        current_user=current_user,
        rag_query=rag_query,
        policy=policy,
        llm_route=result.llm_route.value if result.llm_route else None,
        anonymized=result.anonymized,
        payload={"mode": QueryMode.WRITE_SECTION.value, "policy": policy.as_dict()},
    )
    await db.commit()

    return RAGResponse(
        answer=result.answer,
        sources=[
            RAGSourceResponse(
                text=s["text"],
                score=s.get("score", 0),
                metadata=s.get("metadata", {}),
                retriever_sources=s.get("retriever_sources", []),
                source_scores=s.get("source_scores", {}),
            )
            for s in result.sources
        ],
        mode=result.mode.value,
        llm_route=result.llm_route.value if result.llm_route else None,
        anonymized=result.anonymized,
    )


@router.post("/compliance-check")
async def compliance_check(
    data: ComplianceCheckRequest,
    request: Request,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Check if a proposal section adequately addresses a requirement.

    Returns compliance status, gaps, and suggestions for improvement.
    """
    engine = request.app.state.rag_engine
    policy = await _resolve_runtime_privacy_policy(
        db,
        route_key=data.route_key,
        tender_id=data.tender_id,
    )

    active_profile_ids = await _resolve_active_profile_ids(db, data.tender_id)

    rag_query = RAGQuery(
        text=data.requirement,
        mode=QueryMode.COMPLIANCE,
        requirements=data.requirement,
        section_content=data.section_content,
        filters=data.filters,
        temperature=0.1,  # Low temperature for factual analysis
        anonymizer_enabled_override=policy.anonymizer_enabled,
        route_key=policy.route_key,
        tender_id=policy.tender_id,
        external_target_url=policy.target_base_url,
        external_target_model=policy.target_model,
        external_target_provider=policy.target_provider,
        external_target_api_key=policy.target_api_key,
        external_target_id=policy.target_id,
        external_target_timeout_ms=policy.target_timeout_ms,
        sampler_overrides=await _load_llm_settings(db),
        active_profile_ids=active_profile_ids,
    )

    result = await engine.query(rag_query, db_session=db)
    await _audit_rag_result(
        db=db,
        action="rag_compliance_check",
        current_user=current_user,
        rag_query=rag_query,
        policy=policy,
        llm_route=result.llm_route.value if result.llm_route else None,
        anonymized=result.anonymized,
        payload={"mode": QueryMode.COMPLIANCE.value, "policy": policy.as_dict()},
    )
    await db.commit()

    # Try to parse JSON from LLM response
    import json

    try:
        assessment = json.loads(result.answer)
    except json.JSONDecodeError:
        assessment = {
            "status": "unknown",
            "explanation": result.answer,
            "gaps": [],
            "suggestions": [],
        }

    return {
        "assessment": assessment,
        "sources": result.sources,
    }


@router.post("/analyze-requirements")
async def analyze_requirements(
    data: AnalyzeRequirementsRequest,
    request: Request,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Extract and categorize requirements from tender document text.

    Returns a structured list of requirements with categories and priorities.
    """
    engine = request.app.state.rag_engine
    policy = await _resolve_runtime_privacy_policy(
        db,
        route_key=data.route_key,
        tender_id=data.tender_id,
    )

    active_profile_ids = await _resolve_active_profile_ids(db, data.tender_id)

    rag_query = RAGQuery(
        text="Extract requirements from the tender document",
        mode=QueryMode.ANALYZE_REQS,
        document_text=data.document_text,
        temperature=0.1,
        anonymizer_enabled_override=policy.anonymizer_enabled,
        route_key=policy.route_key,
        tender_id=policy.tender_id,
        external_target_url=policy.target_base_url,
        external_target_model=policy.target_model,
        external_target_provider=policy.target_provider,
        external_target_api_key=policy.target_api_key,
        external_target_id=policy.target_id,
        external_target_timeout_ms=policy.target_timeout_ms,
        sampler_overrides=await _load_llm_settings(db),
        active_profile_ids=active_profile_ids,
    )

    result = await engine.query(rag_query, db_session=db)
    await _audit_rag_result(
        db=db,
        action="rag_analyze_requirements",
        current_user=current_user,
        rag_query=rag_query,
        policy=policy,
        llm_route=result.llm_route.value if result.llm_route else None,
        anonymized=result.anonymized,
        payload={"mode": QueryMode.ANALYZE_REQS.value, "policy": policy.as_dict()},
    )
    await db.commit()

    # Try to parse JSON array from LLM response
    import json

    try:
        requirements = json.loads(result.answer)
    except json.JSONDecodeError:
        requirements = [{"text": result.answer, "category": "general", "priority": "medium"}]

    return {
        "requirements": requirements,
        "count": len(requirements),
    }


class ResolveTenderScopeRequest(BaseModel):
    query: str
    top_k: int = 3


class TenderScopeCandidate(BaseModel):
    tender_id: int
    title: str
    score: float
    hit_count: int


class ResolveTenderScopeResponse(BaseModel):
    candidates: list[TenderScopeCandidate]


@router.post("/resolve-tender-scope", response_model=ResolveTenderScopeResponse)
async def resolve_tender_scope(
    data: ResolveTenderScopeRequest,
    request: Request,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Suggest which tender a free-form query likely targets.

    Runs a lightweight dense search across all chunks the user can access,
    groups hits by tender_id, returns the top-N tenders ranked by aggregate
    score. Used by the UI to prompt the user before issuing a global query.
    """

    query_text = (data.query or "").strip()
    if not query_text:
        return ResolveTenderScopeResponse(candidates=[])

    accessible_query = select(Tender.id, Tender.title)
    if current_user.role != "admin":
        permitted_subq = select(TenderPermission.tender_id).where(
            TenderPermission.user_id == current_user.id
        )
        accessible_query = accessible_query.where(
            or_(
                Tender.created_by == current_user.id,
                Tender.id.in_(permitted_subq),
            )
        )
    result = await db.execute(accessible_query)
    accessible: dict[int, str] = {row.id: row.title for row in result}
    if not accessible:
        return ResolveTenderScopeResponse(candidates=[])

    engine = request.app.state.rag_engine
    if engine is None:
        raise HTTPException(status_code=503, detail="RAG engine not initialized")
    await engine.ensure_initialized()
    if engine.dense_retriever is None:
        raise HTTPException(status_code=503, detail="Dense retriever not available")

    import logging as _logging
    _log = _logging.getLogger(__name__)
    hits = engine.dense_retriever.search(query_text, top_k=50)
    _log.info(
        "resolve_tender_scope hits=%d accessible=%s",
        len(hits),
        sorted(accessible.keys()),
    )

    aggregated: dict[int, dict] = {}
    skipped_no_tid = 0
    skipped_not_accessible = 0
    for hit in hits:
        meta = getattr(hit, "metadata", None) or {}
        raw_tender_id = meta.get("tender_id")
        try:
            tid = int(raw_tender_id)
        except (TypeError, ValueError):
            skipped_no_tid += 1
            continue
        if tid not in accessible:
            skipped_not_accessible += 1
            continue
        bucket = aggregated.setdefault(tid, {"score": 0.0, "hit_count": 0})
        bucket["score"] += float(getattr(hit, "score", 0.0) or 0.0)
        bucket["hit_count"] += 1
    _log.info(
        "resolve_tender_scope aggregated=%s skipped_no_tid=%d skipped_not_accessible=%d",
        {k: v["hit_count"] for k, v in aggregated.items()},
        skipped_no_tid,
        skipped_not_accessible,
    )

    ranked = sorted(
        aggregated.items(),
        key=lambda item: (item[1]["score"], item[1]["hit_count"]),
        reverse=True,
    )
    top = ranked[: max(1, data.top_k)]

    candidates = [
        TenderScopeCandidate(
            tender_id=tid,
            title=accessible[tid],
            score=round(bucket["score"], 4),
            hit_count=bucket["hit_count"],
        )
        for tid, bucket in top
    ]
    return ResolveTenderScopeResponse(candidates=candidates)


class RagDocumentSummary(BaseModel):
    id: int
    filename: str
    doc_type: str | None = None
    tender_id: int | None = None
    chunk_count: int = 0
    ingestion_status: str | None = None


@router.get("/documents", response_model=list[RagDocumentSummary])
async def list_rag_documents(
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """List documents the current user can search over (Customize document picker).

    Admins see every document; regular users see library documents plus the
    documents of the tenders they created or were granted access to.
    """
    accessible_query = select(Tender.id)
    if current_user.role != "admin":
        permitted_subq = select(TenderPermission.tender_id).where(
            TenderPermission.user_id == current_user.id
        )
        accessible_query = accessible_query.where(
            or_(
                Tender.created_by == current_user.id,
                Tender.id.in_(permitted_subq),
            )
        )
    result = await db.execute(accessible_query)
    accessible_tender_ids = {row.id for row in result}

    document_query = select(Document).order_by(Document.id.desc()).limit(200)
    if current_user.role != "admin":
        if accessible_tender_ids:
            document_query = document_query.where(
                or_(
                    Document.tender_id.is_(None),
                    Document.tender_id.in_(accessible_tender_ids),
                )
            )
        else:
            document_query = document_query.where(Document.tender_id.is_(None))

    result = await db.execute(document_query)
    documents = result.scalars().all()

    return [
        RagDocumentSummary(
            id=document.id,
            filename=document.filename,
            doc_type=document.doc_type,
            tender_id=document.tender_id,
            chunk_count=document.chunk_count or 0,
            ingestion_status=(
                document.ingestion_status.value if document.ingestion_status else None
            ),
        )
        for document in documents
    ]


@router.get("/health")
async def rag_health(request: Request):
    """Check the health of all RAG engine components."""
    engine = request.app.state.rag_engine

    health = {
        "engine_initialized": engine._initialized,
        "dense_retriever": engine.dense_retriever is not None,
        "sparse_retriever": engine.sparse_retriever is not None,
        "sparse_corpus_size": engine.sparse_retriever.corpus_size if engine.sparse_retriever else 0,
        "graph_retriever": engine.graph_retriever is not None,
        "generator": engine.generator is not None,
    }

    # Check Ollama
    if engine.generator:
        health["ollama_available"] = await engine.generator.check_health()

    return health
