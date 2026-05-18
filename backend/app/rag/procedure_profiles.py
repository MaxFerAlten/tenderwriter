from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

from app.rag.internal_prompting import load_keyword_group

ProfileKind = Literal["base", "sector", "tender_instance"]


@dataclass(frozen=True)
class ProcedureProfile:
    """Activatable procedure profile (base / sector / tender instance).

    Instances with a non-empty ``procedure_anchors`` dict are intentionally
    UNHASHABLE (dataclass is frozen but holds a dict). Do NOT wrap any
    function that takes ``ProcedureProfile`` / a profile tuple in
    ``functools.lru_cache``. The decontamination design caches localized
    bundles on ``language`` only and applies the active-profile overlay
    OUTSIDE the cached layer (see procedure_profiles overlay helpers and the
    guardrail-patterns overlay). Keep that split.
    """

    profile_id: str
    kind: ProfileKind
    enabled_by_default: bool = False
    # Anchor sets keyed by canonical procedure label (e.g. "OSCAT", "SCT").
    procedure_anchors: dict[str, tuple[str, ...]] = field(default_factory=dict)
    contamination_markers: tuple[str, ...] = ()
    identity_markers: tuple[str, ...] = ()
    address_patterns: tuple[str, ...] = ()
    critical_coverage_queries_it: tuple[str, ...] = ()
    critical_coverage_queries_en: tuple[str, ...] = ()
    graph_query_terms: tuple[str, ...] = ()
    # Lower-cased tokens that, if seen in the query text or a retrieved chunk,
    # auto-activate this profile when no explicit profile_id is set.
    activation_anchors: tuple[str, ...] = ()

    @property
    def main_label(self) -> str:
        # First declared label is the "main" procedure; "" if none.
        return next(iter(self.procedure_anchors), "")

    @property
    def referenced_label(self) -> str:
        labels = list(self.procedure_anchors)
        return labels[1] if len(labels) > 1 else ""

    def critical_coverage_queries(self, language: str) -> tuple[str, ...]:
        return (
            self.critical_coverage_queries_en
            if language == "en"
            else self.critical_coverage_queries_it
        )


BASE_PROCUREMENT_PROFILE = ProcedureProfile(
    profile_id="base_procurement_it",
    kind="base",
    enabled_by_default=True,
)

_OSCAT_SCT_ASSET = "profiles/oscat-sct-toscana"


def build_profile_from_asset(profile_id: str) -> ProcedureProfile:
    """Hydrate a tender-instance ProcedureProfile from its internalprompting
    asset. The structural skeleton (id, kind, default flag, canonical label
    order) stays in code; only the string payload is loaded from the asset.

    Eager / fail-loud: a missing or empty asset group makes
    ``load_keyword_group`` raise ``ValueError`` at import time. A missing
    in-package asset is a broken build artifact (same posture as the
    engine-messages assets), so failing loud is intentional.

    Currently only ``"oscat_sct_toscana"`` is supported; any other id raises
    ``KeyError``. Adding a profile means extending the dispatch below and
    shipping its ``profiles/<id>`` asset (it + en).
    """
    if profile_id != "oscat_sct_toscana":
        raise KeyError(profile_id)

    def grp(name: str, language: str = "it") -> tuple[str, ...]:
        return load_keyword_group(_OSCAT_SCT_ASSET, name, language=language)

    return ProcedureProfile(
        profile_id="oscat_sct_toscana",
        kind="tender_instance",
        enabled_by_default=False,
        procedure_anchors={
            "OSCAT": grp("Procedure Anchors OSCAT"),
            "SCT": grp("Procedure Anchors SCT"),
        },
        contamination_markers=grp("Contamination Markers"),
        identity_markers=grp("Identity Markers"),
        address_patterns=grp("Address Patterns"),
        critical_coverage_queries_it=grp("Critical Coverage Queries", "it"),
        critical_coverage_queries_en=grp("Critical Coverage Queries", "en"),
        graph_query_terms=grp("Graph Query Terms"),
        activation_anchors=grp("Activation Anchors"),
    )


OSCAT_SCT_TOSCANA_PROFILE = build_profile_from_asset("oscat_sct_toscana")

_REGISTRY: dict[str, ProcedureProfile] = {
    BASE_PROCUREMENT_PROFILE.profile_id: BASE_PROCUREMENT_PROFILE,
    OSCAT_SCT_TOSCANA_PROFILE.profile_id: OSCAT_SCT_TOSCANA_PROFILE,
}


def get_profile(profile_id: str) -> ProcedureProfile | None:
    return _REGISTRY.get(profile_id)


def resolve_active_profiles(
    query_text: str,
    *,
    chunk_texts: tuple[str, ...] = (),
    explicit_profile_ids: tuple[str, ...] = (),
) -> tuple[ProcedureProfile, ...]:
    """Return active profiles. BASE is always included. Non-default profiles
    activate when their id is explicitly requested OR an activation anchor is
    seen in the query text or any retrieved chunk."""
    active: list[ProcedureProfile] = [
        p for p in _REGISTRY.values() if p.enabled_by_default
    ]
    haystack = " ".join((query_text or "", *chunk_texts)).casefold()
    for profile in _REGISTRY.values():
        if profile.enabled_by_default:
            continue
        if profile.profile_id in explicit_profile_ids:
            active.append(profile)
            continue
        if any(anchor in haystack for anchor in profile.activation_anchors):
            active.append(profile)
    # De-dup, preserve order.
    seen: set[str] = set()
    return tuple(p for p in active if not (p.profile_id in seen or seen.add(p.profile_id)))


def active_procedure_anchors(
    profiles: tuple[ProcedureProfile, ...],
) -> dict[str, tuple[str, ...]]:
    merged: dict[str, tuple[str, ...]] = {}
    for profile in profiles:
        for label, anchors in profile.procedure_anchors.items():
            merged[label] = (*merged.get(label, ()), *anchors)
    return merged


def active_contamination_markers(profiles: tuple[ProcedureProfile, ...]) -> tuple[str, ...]:
    out: tuple[str, ...] = ()
    for profile in profiles:
        out = (*out, *profile.contamination_markers)
    return out


def active_identity_markers(profiles: tuple[ProcedureProfile, ...]) -> tuple[str, ...]:
    out: tuple[str, ...] = ()
    for profile in profiles:
        out = (*out, *profile.identity_markers)
    return out


def active_address_patterns(profiles: tuple[ProcedureProfile, ...]) -> tuple[str, ...]:
    out: tuple[str, ...] = ()
    for profile in profiles:
        out = (*out, *profile.address_patterns)
    return out


def active_critical_coverage_queries(
    profiles: tuple[ProcedureProfile, ...], *, language: str
) -> tuple[str, ...]:
    out: tuple[str, ...] = ()
    for profile in profiles:
        out = (*out, *profile.critical_coverage_queries(language))
    return out


def active_graph_query_terms(profiles: tuple[ProcedureProfile, ...]) -> tuple[str, ...]:
    out: tuple[str, ...] = ()
    for profile in profiles:
        out = (*out, *profile.graph_query_terms)
    return out
