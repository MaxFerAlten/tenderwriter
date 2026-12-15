import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
    AlertTriangle,
    ArrowRight,
    Check,
    ChevronDown,
    GitBranch,
    RefreshCcw,
} from 'lucide-react';

import {
    kpiAdminApi,
    type KpiDiagnostics,
    type KpiForecast,
    type KpiSnapshotHistoryItem,
    type KpiTenderSnapshot,
    type KpiTransitionItem,
    type KpiTransitions,
    type Tender,
} from '../api/client';
import MarkovStateGraph, {
    CANONICAL_EDGES,
    CANONICAL_NODES,
    type MarkovGraphVisualMode,
} from '../components/markov/MarkovStateGraph';
import { useObservabilityPortfolio } from '../features/observability/hooks/useObservabilityPortfolio';
import {
    actionCopyIt,
    canonicalModelCounts,
    confidencePercent,
    complianceStatusIt,
    diagnosticTextIt,
    eventLabelIt,
    forecastSummaryIt,
    forecastDriverIt,
    fallbackLabelIt,
    formatPercent,
    healthLabelIt,
    groupCanonicalTransitions,
    groupObservedTransitions,
    groupSnapshotHistory,
    kpiLabelIt,
    kpiRecommendationIt,
    MARKOV_PHASE_LABELS,
    metadataEntries,
    portfolioNoticeIt,
    phaseLabelIt,
    scenarioDescriptionIt,
    scenarioLabelIt,
    scenarioProbabilityPercent,
    severityLabelIt,
    sourceLabelIt,
    stateNarrativeIt,
    snapshotSummaryIt,
    tenderStatusIt,
    transitionSummaryIt,
    transitionCauseIt,
    requirementDriverIt,
} from './markovStateProcessModel';

const MARKOV_VISUAL_MODE_STORAGE_KEY = 'tw.markov-state-process.visual-mode';
const PAGE_TABS = [
    { id: 'overview', label: 'At a glance' },
    { id: 'path', label: 'Path and requirements' },
    { id: 'model', label: 'How the forecast works' },
] as const;
type PageTab = typeof PAGE_TABS[number]['id'];
type DetailKey = 'snapshot' | 'diagnostics' | 'transitions' | 'forecast';
type DetailErrors = Partial<Record<DetailKey, string>>;

interface MarkovTenderDetailState {
    snapshot: KpiTenderSnapshot | null;
    diagnostics: KpiDiagnostics | null;
    transitions: KpiTransitions | null;
    forecast: KpiForecast | null;
    isLoading: boolean;
    errors: DetailErrors;
    load: (tenderId: number) => Promise<void>;
    reset: () => void;
}

function resolveCurrentState(snapshot: KpiTenderSnapshot | null, transitions: KpiTransitions | null): string | null {
    return snapshot?.analytical_phase
        || transitions?.history_items?.[0]?.analytical_phase
        || transitions?.items?.[0]?.to_state
        || null;
}

function getErrorMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : '';
    const status = message.match(/\bHTTP\s*(\d{3})\b/i);
    return status
        ? `Request failed (HTTP ${status[1]}). Please try again shortly.`
        : 'Network problem or invalid response. Please try again shortly.';
}

function useMarkovTenderDetail(selectedTenderId: number | null): MarkovTenderDetailState {
    const [snapshot, setSnapshot] = useState<KpiTenderSnapshot | null>(null);
    const [diagnostics, setDiagnostics] = useState<KpiDiagnostics | null>(null);
    const [transitions, setTransitions] = useState<KpiTransitions | null>(null);
    const [forecast, setForecast] = useState<KpiForecast | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const [errors, setErrors] = useState<DetailErrors>({});
    const requestIdRef = useRef(0);
    const dataTenderIdRef = useRef<number | null>(null);

    const reset = useCallback(() => {
        requestIdRef.current += 1;
        dataTenderIdRef.current = null;
        setSnapshot(null);
        setDiagnostics(null);
        setTransitions(null);
        setForecast(null);
        setErrors({});
        setIsLoading(false);
    }, []);

    const load = useCallback(async (tenderId: number) => {
        const requestId = ++requestIdRef.current;
        if (dataTenderIdRef.current !== tenderId) {
            setSnapshot(null);
            setDiagnostics(null);
            setTransitions(null);
            setForecast(null);
            dataTenderIdRef.current = tenderId;
        }
        setIsLoading(true);
        setErrors({});

        const [snapshotResult, diagnosticsResult, transitionsResult, forecastResult] = await Promise.allSettled([
            kpiAdminApi.getTenderSnapshot(tenderId),
            kpiAdminApi.getTenderDiagnostics(tenderId),
            kpiAdminApi.getTenderTransitions(tenderId),
            kpiAdminApi.getTenderForecast(tenderId),
        ]);
        if (requestId !== requestIdRef.current) return;

        const nextErrors: DetailErrors = {};
        if (snapshotResult.status === 'fulfilled') setSnapshot(snapshotResult.value);
        else nextErrors.snapshot = getErrorMessage(snapshotResult.reason);
        if (diagnosticsResult.status === 'fulfilled') setDiagnostics(diagnosticsResult.value);
        else nextErrors.diagnostics = getErrorMessage(diagnosticsResult.reason);
        if (transitionsResult.status === 'fulfilled') setTransitions(transitionsResult.value);
        else nextErrors.transitions = getErrorMessage(transitionsResult.reason);
        if (forecastResult.status === 'fulfilled') setForecast(forecastResult.value);
        else nextErrors.forecast = getErrorMessage(forecastResult.reason);

        setErrors(nextErrors);
        setIsLoading(false);
    }, []);

    useEffect(() => {
        if (selectedTenderId === null) {
            reset();
            return;
        }
        void load(selectedTenderId);
    }, [load, reset, selectedTenderId]);

    return { snapshot, diagnostics, transitions, forecast, isLoading, errors, load, reset };
}

function resolveInitialGraphVisualMode(): MarkovGraphVisualMode {
    if (typeof window === 'undefined') return 'presentation';
    try {
        return window.localStorage.getItem(MARKOV_VISUAL_MODE_STORAGE_KEY) === 'analytical'
            ? 'analytical'
            : 'presentation';
    } catch {
        return 'presentation';
    }
}

function formatDate(value: string | null | undefined): string {
    if (!value) return 'Date unavailable';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat('en-GB', {
        dateStyle: 'medium',
        timeStyle: 'short',
    }).format(date);
}

function formatValue(value: unknown): string {
    if (value === null || value === undefined || value === '') return 'Unavailable';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (Array.isArray(value)) return value.length ? value.map(formatValue).join(', ') : 'None';
    if (typeof value === 'object') return JSON.stringify(value, null, 2);
    return String(value);
}

function healthClass(health: string | null | undefined): string {
    switch ((health || '').toLowerCase()) {
        case 'green': return 'is-green';
        case 'amber': return 'is-amber';
        case 'red': return 'is-red';
        default: return 'is-unknown';
    }
}

function getLeadingScenario(forecast: KpiForecast | null) {
    return forecast?.scenarios
        .filter((scenario) => scenario.probability !== null)
        .sort((left, right) => (right.probability || 0) - (left.probability || 0))[0] || null;
}

function normalizePriority(priority: string | null | undefined): string {
    switch ((priority || '').toLowerCase()) {
        case 'high': return 'High';
        case 'medium': return 'Medium';
        case 'low': return 'Low';
        default: return 'Not set';
    }
}

function diagnosisHeadline(diagnostics: KpiDiagnostics | null): string {
    if (!diagnostics) return 'Diagnostics unavailable.';
    const findings = diagnostics.findings || [];
    const unresolved = findings.find((finding) => /Semantic unresolved requirements:\s*(\d+)\/(\d+)/i.test(finding));
    const noSections = findings.some((finding) => /No proposal sections are available/i.test(finding));
    const unresolvedMatch = unresolved?.match(/(\d+)\/(\d+)/);
    if (unresolvedMatch && noSections) {
        return `Health is critical: ${unresolvedMatch[1]} of ${unresolvedMatch[2]} requirements are still uncovered and no proposal sections are recorded.`;
    }
    return 'Engine diagnostics available; review the detailed findings and KPI drivers.';
}

function renderError(label: string, message: string, onRetry?: () => void) {
    return (
        <div className="markov-inline-error" role="alert">
            <AlertTriangle size={17} aria-hidden="true" />
            <div>
                <strong>{label}</strong>
                <p>{message}</p>
            </div>
            {onRetry && <button className="btn btn-secondary btn-sm" type="button" onClick={onRetry}>Retry</button>}
        </div>
    );
}

function ScenarioBars({ forecast }: { forecast: KpiForecast }) {
    if (forecast.scenarios.length === 0) {
        return <p className="markov-muted">The engine returned no forecast scenarios.</p>;
    }
    return (
        <div className="markov-scenario-list">
            {forecast.scenarios.map((scenario) => {
                const percent = scenarioProbabilityPercent(scenario);
                const kind = scenario.name === 'pause_or_stop'
                    ? 'stop'
                    : scenario.name === 'extended_rework'
                        ? 'rework'
                        : scenario.name === 'submit_on_time'
                            ? 'submit'
                            : 'neutral';
                return (
                    <details className="markov-scenario" key={scenario.name}>
                        <summary>
                            <span className="markov-scenario-label">{scenarioLabelIt(scenario.name)}</span>
                            <span
                                className="markov-meter"
                                role="meter"
                                aria-label={`Probability: ${scenarioLabelIt(scenario.name)}`}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={percent ?? 0}
                            >
                                <span className={`markov-meter-fill ${kind}`} style={{ width: `${percent ?? 0}%` }} />
                            </span>
                            <strong className="markov-scenario-value">{percent === null ? 'n/d' : `${percent.toLocaleString('en-GB', { maximumFractionDigits: 1 })}%`}</strong>
                            <ChevronDown size={15} aria-hidden="true" />
                        </summary>
                        <div className="markov-scenario-detail">
                            <p>{scenarioDescriptionIt(scenario.name, scenario.description)}</p>
                            <p><strong>Scenario confidence:</strong> {formatPercent(scenario.confidence)}</p>
                            {scenario.recommended_action && <p><strong>Associated action:</strong> {actionCopyIt(scenario.name, 'impact', scenario.recommended_action)}</p>}
                            {scenario.drivers.length > 0 && (
                                <ul>{scenario.drivers.map((driver, index) => <li key={`${scenario.name}-driver-${index}`}>{forecastDriverIt(driver)}</li>)}</ul>
                            )}
                        </div>
                    </details>
                );
            })}
        </div>
    );
}

function SnapshotTimeline({ history }: { history: KpiSnapshotHistoryItem[] }) {
    if (!history.length) return <p className="markov-muted">No historical snapshots available for this tender.</p>;
    const groups = groupSnapshotHistory(history);
    return (
        <ol className="markov-timeline">
            {groups.map((group) => {
                const latest = group.items[0];
                const oldest = group.items[group.items.length - 1];
                return (
                <li className="markov-timeline-item" key={`${group.phase || 'unknown'}-${latest.snapshot_id}`}>
                    <span className="markov-timeline-dot" aria-hidden="true" />
                    <time>
                        {formatDate(latest.generated_at)}
                        {group.items.length > 1 && <> · range {formatDate(oldest.generated_at)} — {formatDate(latest.generated_at)}</>}
                    </time>
                    <div className="markov-timeline-heading">
                        <strong>{phaseLabelIt(group.phase)}</strong>
                        <span className={`markov-badge ${healthClass(latest.health)}`}>{healthLabelIt(latest.health)}</span>
                        {group.items.length > 1 && <span className="markov-badge is-neutral">{group.items.length} snapshot</span>}
                        {latest.reconstructed && <span className="markov-badge is-amber">Reconstructed</span>}
                    </div>
                    <p>{snapshotSummaryIt(latest.summary)}</p>
                    {group.items.length === 1 ? (
                        <div className="markov-inline-meta">
                            <span>Snapshot #{latest.snapshot_id}</span>
                            <span>Source: {sourceLabelIt(latest.source_type)}</span>
                            {latest.source_job_type && <span>Analysis: {latest.source_job_type}</span>}
                            {latest.replay_until && <span>Replay until {formatDate(latest.replay_until)}</span>}
                            {latest.replay_source_event_type && <span>Replay event: {eventLabelIt(latest.replay_source_event_type)}</span>}
                        </div>
                    ) : (
                        <details className="markov-snapshot-details">
                            <summary>Show the {group.items.length} retained snapshots</summary>
                            <div className="markov-snapshot-records">
                                {group.items.map((item) => (
                                    <div key={item.snapshot_id}>
                                        <strong>Snapshot #{item.snapshot_id}</strong>
                                        <span>{formatDate(item.generated_at)} · health: {healthLabelIt(item.health)} · source: {sourceLabelIt(item.source_type)}</span>
                                        <p>{snapshotSummaryIt(item.summary)}</p>
                                        {item.source_job_type && <span>Activity: {item.source_job_type}</span>}
                                        {item.replay_until && <span>Replay until {formatDate(item.replay_until)}</span>}
                                        {item.replay_source_event_type && <span>Replay event: {eventLabelIt(item.replay_source_event_type)}</span>}
                                    </div>
                                ))}
                            </div>
                        </details>
                    )}
                </li>
                );
            })}
        </ol>
    );
}

function TransitionList({ transitions }: { transitions: KpiTransitionItem[] }) {
    if (!transitions.length) return <p className="markov-muted">No explicit transitions recorded for this tender.</p>;
    const groups = groupObservedTransitions(transitions);
    return (
        <div className="markov-transition-list">
            {groups.map((group) => (
                <details className="markov-transition" key={`${group.from_state}->${group.to_state}`}>
                    <summary>
                        <span className="markov-route">{group.from_state} <ArrowRight size={14} aria-hidden="true" /> {group.to_state}</span>
                        <span className="markov-transition-title">
                            {[...new Set(group.items.map((item) => item.source_event_type).filter((event): event is string => Boolean(event)))].map(eventLabelIt).join(' · ') || 'Recorded transition'}
                        </span>
                        <span className="markov-badge is-neutral">{group.items.length} {group.items.length === 1 ? 'event' : 'events'}</span>
                        <ChevronDown size={15} aria-hidden="true" />
                    </summary>
                    <div className="markov-details-body">
                        {group.items.map((item, index) => (
                            <div className="markov-observed-event" key={`${item.source_event_type || 'event'}-${item.occurred_at || index}-${index}`}>
                                <div className="markov-observed-event-heading">
                                    <strong>{eventLabelIt(item.source_event_type)}</strong>
                                    <time>{formatDate(item.occurred_at)}</time>
                                </div>
                                <p>{transitionCauseIt(item.source_event_type, item.cause)}</p>
                                <dl className="markov-fact-grid">
                                    <div><dt>Driver confidence</dt><dd>{formatPercent(item.confidence)}</dd></div>
                                    <div><dt>Source</dt><dd>{sourceLabelIt(item.source_type)}</dd></div>
                                    <div><dt>Event code</dt><dd><code>{item.source_event_type || 'Not specified'}</code></dd></div>
                                    <div><dt>Linked entity</dt><dd>{item.related_entity_id || 'None'}</dd></div>
                                </dl>
                                {item.cause && <details><summary>Original cause text</summary><p>{item.cause}</p></details>}
                            </div>
                        ))}
                    </div>
                </details>
            ))}
        </div>
    );
}

function RequirementsList({ transitions }: { transitions: KpiTransitions | null }) {
    const items = transitions?.requirement_items || [];
    if (!items.length) return <p className="markov-muted">The synchronization returned no requirement-linked drivers.</p>;
    return (
        <div className="markov-requirements">
            <p className="markov-muted">{items.length} monitored requirements. Sorted by path pressure and priority; none is excluded from the list.</p>
            {items.map((item) => (
                <details className="markov-requirement" key={item.external_requirement_id}>
                    <summary>
                        <span className={`markov-priority ${item.priority === 'high' ? 'is-high' : ''}`}>{normalizePriority(item.priority)}</span>
                        <span className="markov-requirement-summary">{item.summary || 'Requirement without description'}</span>
                        <span className="markov-badge is-unknown">{complianceStatusIt(item.compliance_status)}</span>
                        <ChevronDown size={15} aria-hidden="true" />
                    </summary>
                    <div className="markov-details-body">
                        <p>{requirementDriverIt(item.driver)}</p>
                        <dl className="markov-fact-grid">
                            <div><dt>Requirement ID</dt><dd>{item.external_requirement_id}</dd></div>
                            <div><dt>Driver phase</dt><dd>{item.driver_phase ? `${item.driver_phase} · ${phaseLabelIt(item.driver_phase)}` : 'Not specified'}</dd></div>
                            <div><dt>Linked section</dt><dd>{item.mapped_section_title || item.mapped_section_id || 'None'}</dd></div>
                            <div><dt>Section status</dt><dd>{item.section_status || 'Unavailable'}</dd></div>
                            <div><dt>Last event</dt><dd>{eventLabelIt(item.last_event_type)}</dd></div>
                        </dl>
                    </div>
                </details>
            ))}
        </div>
    );
}

function TechnicalMetadata({ forecast, snapshot }: { forecast: KpiForecast | null; snapshot: KpiTenderSnapshot | null }) {
    const metadata = forecast?.analysis_metadata || snapshot?.analysis_metadata;
    const entries = metadataEntries(metadata);
    if (!entries.length) return <p className="markov-muted">Technical metadata unavailable.</p>;
    return (
        <div className="markov-metadata-table">
            {entries.map(([key, value]) => (
                <div className="markov-metadata-row" key={key}>
                    <code>{key}</code>
                    <span>{formatValue(value)}</span>
                </div>
            ))}
        </div>
    );
}

function StateDefinitions() {
    return (
        <div className="markov-state-definitions">
            {CANONICAL_NODES.map((node) => (
                <div className="markov-state-definition" key={node.id}>
                    <span className={`markov-state-code tone-${node.tone}`}>{node.id}</span>
                    <div><strong>{MARKOV_PHASE_LABELS[node.id] || node.label}</strong><p>{STATE_EXPLANATIONS[node.id]}</p></div>
                </div>
            ))}
        </div>
    );
}

const STATE_EXPLANATIONS: Record<string, string> = {
    S0: 'Opportunity present; the tender document has not been ingested yet.',
    S1: 'Deciding whether to participate (Go) or not to submit a proposal (No-Go).',
    S2: 'The proposal plan is created and approved.',
    S3: 'Contributions are requested and collected.',
    S4: 'Contributions are coordinated; a coordination risk may emerge.',
    S5: 'The review can approve the contribution or request changes.',
    S6: 'Rework returns to review or is escalated back to coordination.',
    S7: 'The draft is integrated and ready for the compliance check.',
    S8: 'The gate can pass, fail, open rework or stop the tender.',
    S9: 'Submission recorded; it can be confirmed, fail or trigger clarifications.',
    S10: 'Post-submission clarifications are prepared, sent and then closed.',
    S11: 'Terminal outcome: tender awarded.',
    S12: 'Terminal outcome: tender lost.',
    S13: 'Terminal outcome: tender excluded, withdrawn or stopped.',
};

function MarkovMatrix() {
    const groups = groupCanonicalTransitions(CANONICAL_EDGES);
    const counts = canonicalModelCounts(CANONICAL_NODES.map((node) => node.id), CANONICAL_EDGES);
    const byOrigin = new Map<string, typeof groups>();
    for (const group of groups) {
        byOrigin.set(group.from, [...(byOrigin.get(group.from) || []), group]);
    }

    return (
        <div className="markov-matrix-content">
            <div className="markov-matrix-counts" aria-label="Canonical model summary">
                <span><strong>{counts.states}</strong><small>states</small></span>
                <span><strong>{counts.transitions}</strong><small>distinct transitions</small></span>
                <span><strong>{counts.events}</strong><small>defined events</small></span>
            </div>
            <p className="markov-muted">Structural "Start" and "End" links complete the diagram and are not counted among state transitions.</p>
            {[...byOrigin.entries()].map(([from, originGroups]) => (
                <section className="markov-matrix-origin" key={from}>
                    <h4>
                        From {from === 'START' ? 'path start' : `${from} · ${phaseLabelIt(from)}`}
                    </h4>
                    <div className="markov-matrix-wrap">
                        <table className="markov-matrix">
                            <thead><tr><th>Destination</th><th>Events causing the transition</th></tr></thead>
                            <tbody>
                                {originGroups.map((group) => (
                                    <tr className={`${group.isSelfLoop ? 'is-self-loop' : ''} ${group.isStructural ? 'is-structural' : ''}`} key={`${group.from}-${group.to}`}>
                                        <td>
                                            {group.isSelfLoop
                                                ? <span className="markov-self-loop"><span aria-hidden="true">↻</span> Stays in state ({group.from})</span>
                                                : group.to === 'FIN'
                                                    ? 'Path end'
                                                    : phaseLabelIt(group.to)}
                                        </td>
                                        <td>
                                            {group.events.length ? (
                                                <div className="markov-event-chips">
                                                    {group.events.map((event) => (
                                                        <span className="markov-event-chip" key={event} title={`Event code: ${event}`}>
                                                            <span>{eventLabelIt(event)}</span>
                                                            <code>{event}</code>
                                                        </span>
                                                    ))}
                                                </div>
                                            ) : (
                                                <span className="markov-muted">Structural link</span>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            ))}
        </div>
    );
}

function ErrorDisclosure({ errors }: { errors: DetailErrors }) {
    const rows = Object.entries(errors) as Array<[DetailKey, string]>;
    if (!rows.length) return null;
    const labels: Record<DetailKey, string> = {
        snapshot: 'State and indicators',
        diagnostics: 'Diagnostics',
        transitions: 'Path and requirements',
        forecast: 'Forecast',
    };
    return (
        <div className="markov-endpoint-errors" role="status" aria-live="polite">
            <AlertTriangle size={17} aria-hidden="true" />
            <div>
                <strong>Some information failed to load.</strong>
                <ul>{rows.map(([key, message]) => <li key={key}><strong>{labels[key]}:</strong> {message}</li>)}</ul>
            </div>
        </div>
    );
}

export default function MarkovStateProcess() {
    const portfolio = useObservabilityPortfolio();
    const detail = useMarkovTenderDetail(portfolio.selectedTenderId);
    const [graphVisualMode, setGraphVisualMode] = useState<MarkovGraphVisualMode>(resolveInitialGraphVisualMode);
    const [activeTab, setActiveTab] = useState<PageTab>('overview');
    const [isPortfolioOpen, setIsPortfolioOpen] = useState(false);
    const [isGraphExpanded, setIsGraphExpanded] = useState(false);
    const pageRef = useRef<HTMLDivElement | null>(null);
    const selectedTender: Tender | null = portfolio.tenders.find((item) => item.id === portfolio.selectedTenderId) || null;
    const currentState = resolveCurrentState(detail.snapshot, detail.transitions);
    const latestTransition = detail.transitions?.items[0] || null;
    const forecast = detail.forecast;
    const metadata = forecast?.analysis_metadata || detail.snapshot?.analysis_metadata;
    const leadingScenario = getLeadingScenario(forecast);
    const primaryAction = forecast?.next_best_actions[0] || null;
    const currentSupport = metadata?.markov_current_state_support;
    const markovActive = metadata?.markov_model_active === true;
    const health = detail.snapshot?.health;
    const diagnosis = diagnosisHeadline(detail.diagnostics);
    const isBusy = portfolio.isRefreshing || portfolio.isPortfolioResyncing || detail.isLoading;
    const healthKpis = detail.snapshot?.kpis || [];
    const overviewKpis = healthKpis.filter((item) => ['A1', 'A2', 'A3', 'A4', 'Q'].includes(item.kpi_code));

    useEffect(() => {
        try {
            window.localStorage.setItem(MARKOV_VISUAL_MODE_STORAGE_KEY, graphVisualMode);
        } catch {
            // The chosen graph mode still works for the current page if storage is unavailable.
        }
    }, [graphVisualMode]);

    const handleRefresh = async () => {
        const tenderId = await portfolio.loadPortfolio(true);
        const targetId = tenderId ?? portfolio.selectedTenderId;
        if (targetId !== null) await detail.load(targetId);
    };

    const handlePortfolioResync = async () => {
        const tenderId = await portfolio.handlePortfolioResync();
        const targetId = tenderId ?? portfolio.selectedTenderId;
        if (targetId !== null) await detail.load(targetId);
    };

    const goToTab = (tab: PageTab) => {
        setActiveTab(tab);
        if (window.innerWidth < 760) {
            pageRef.current?.querySelector('.markov-tabs')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    };

    const tabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
        let nextIndex: number | null = null;
        if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % PAGE_TABS.length;
        if (event.key === 'ArrowLeft') nextIndex = (currentIndex + PAGE_TABS.length - 1) % PAGE_TABS.length;
        if (event.key === 'Home') nextIndex = 0;
        if (event.key === 'End') nextIndex = PAGE_TABS.length - 1;
        if (nextIndex === null) return;
        event.preventDefault();
        const nextTab = PAGE_TABS[nextIndex];
        goToTab(nextTab.id);
        pageRef.current?.querySelector<HTMLButtonElement>(`#markov-tab-${nextTab.id}`)?.focus();
    };

    const portfolioList = portfolio.tenders;

    if (portfolio.isLoading) {
        return (
            <div className="markov-loading" role="status" aria-live="polite">
                <div className="spinner" />
                <span>Loading tenders and model state…</span>
            </div>
        );
    }

    if (portfolio.tenders.length === 0) {
        return (
            <div className="animate-in markov-page" ref={pageRef}>
                <header className="markov-page-heading">
                    <div><h1 className="page-title">Tender state</h1><p className="page-subtitle">Path, forecast and transition reasons.</p></div>
                    <button className="btn btn-secondary" type="button" onClick={() => void portfolio.loadPortfolio(true)} disabled={portfolio.isRefreshing}>
                        <RefreshCcw size={15} aria-hidden="true" /> Refresh tenders
                    </button>
                </header>
                {portfolio.error ? renderError('Unable to load the portfolio', 'Network problem or invalid response. Please try again shortly.', () => void portfolio.loadPortfolio(true)) : (
                    <div className="markov-empty">
                        <GitBranch size={28} aria-hidden="true" />
                        <h2>No tenders available</h2>
                        <p>Once a tender is synchronized, the current phase, history and indicators will appear here.</p>
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className="animate-in markov-page" ref={pageRef}>
            <header className="markov-page-heading">
                <div>
                    <h1 className="page-title">Tender state</h1>
                    <p className="page-subtitle">Where the tender stands, what may happen next, and the signals behind the forecast.</p>
                </div>
                <div className="markov-page-actions">
                    <button className="btn btn-secondary" type="button" onClick={() => void handleRefresh()} disabled={isBusy}>
                        <RefreshCcw size={15} aria-hidden="true" className={isBusy ? 'markov-spin' : undefined} />
                        Refresh data
                    </button>
                    <button className="btn btn-secondary" type="button" onClick={() => void handlePortfolioResync()} disabled={isBusy}>
                        <RefreshCcw size={15} aria-hidden="true" className={portfolio.isPortfolioResyncing ? 'markov-spin' : undefined} />
                        {portfolio.isPortfolioResyncing ? 'Synchronizing…' : 'Sync portfolio'}
                    </button>
                </div>
            </header>

            {portfolio.error && renderError('Portfolio not up to date', 'Network problem or invalid response. Please try again shortly.', () => void portfolio.loadPortfolio(true))}
            {portfolio.actionNotice && <div className="markov-action-notice" role="status"><Check size={16} aria-hidden="true" />{portfolioNoticeIt(portfolio.actionNotice)}</div>}
            <ErrorDisclosure errors={detail.errors} />

            <section className="markov-state-overview" aria-labelledby="markov-current-heading">
                <div className="markov-current-main">
                    <div className="markov-current-state-code" aria-label={currentState ? `State ${currentState}` : 'State unavailable'}>
                        {currentState || '—'}
                    </div>
                    <div className="markov-current-copy">
                        <div className="markov-current-tender">{selectedTender?.title || 'Selected tender'}</div>
                        <div className="markov-current-subline">
                            {selectedTender?.client || 'Client not specified'}
                            {selectedTender && <span> · Tender #{selectedTender.id}</span>}
                        </div>
                        <h2 id="markov-current-heading">{phaseLabelIt(currentState)}</h2>
                        <p>{stateNarrativeIt(currentState)}</p>
                        <div className="markov-status-line">
                            {health && <span className={`markov-badge ${healthClass(health)}`}>{healthLabelIt(health)}</span>}
                            {detail.snapshot?.status === 'not_ready' && <span className="markov-badge is-amber">Partial snapshot</span>}
                            {selectedTender && <span className="markov-badge is-neutral">{tenderStatusIt(selectedTender.status)}</span>}
                            <span className="markov-muted">Last updated: {formatDate(detail.snapshot?.generated_at || detail.forecast?.generated_at)}</span>
                            {latestTransition && <span className="markov-muted">Last transition: {eventLabelIt(latestTransition.source_event_type)} · {formatDate(latestTransition.occurred_at)}</span>}
                        </div>
                    </div>
                </div>
                <aside className="markov-next-decision">
                    <h3>What is needed now</h3>
                    <strong>{actionCopyIt(primaryAction?.code, 'title', primaryAction?.title || 'Collect more path data')}</strong>
                    <p>{actionCopyIt(primaryAction?.code, 'rationale', primaryAction?.rationale || 'No engine-recommended action is available for this phase. Review the transitions and requirement drivers.')}</p>
                    {primaryAction?.expected_impact && <small>Expected impact: {actionCopyIt(primaryAction.code, 'impact', primaryAction.expected_impact)}</small>}
                    <button className="markov-text-action" type="button" onClick={() => goToTab('path')}>
                        Review path and requirements <ArrowRight size={15} aria-hidden="true" />
                    </button>
                </aside>
            </section>

            <div className="markov-tender-picker">
                <button
                    className="markov-picker-toggle"
                    type="button"
                    aria-expanded={isPortfolioOpen}
                    aria-controls="markov-tender-list"
                    onClick={() => setIsPortfolioOpen((open) => !open)}
                >
                    <span><strong>Tender portfolio</strong><small>{portfolio.tenders.length} tenders available · selected #{portfolio.selectedTenderId}</small></span>
                    <ChevronDown size={18} aria-hidden="true" />
                </button>
                {isPortfolioOpen && (
                    <div className="markov-tender-list" id="markov-tender-list" role="listbox" aria-label="Select a tender">
                        {portfolioList.map((tender) => (
                            <button
                                key={tender.id}
                                className={`markov-tender-option ${tender.id === portfolio.selectedTenderId ? 'is-selected' : ''}`}
                                type="button"
                                role="option"
                                aria-selected={tender.id === portfolio.selectedTenderId}
                                onClick={() => {
                                    portfolio.setSelectedTenderId(tender.id);
                                    setIsPortfolioOpen(false);
                                }}
                            >
                                <span><strong>{tender.title}</strong><small>{tender.client || 'Client not specified'} · {tenderStatusIt(tender.status)}</small></span>
                                {tender.id === portfolio.selectedTenderId && <span className="markov-badge is-current">Selected</span>}
                                <span className="markov-muted">#{tender.id}</span>
                            </button>
                        ))}
                    </div>
                )}
            </div>

            <nav className="markov-tabs" role="tablist" aria-label="Tender details">
                {PAGE_TABS.map((tab, index) => (
                    <button
                        key={tab.id}
                        className="markov-tab"
                        id={`markov-tab-${tab.id}`}
                        type="button"
                        role="tab"
                        aria-selected={activeTab === tab.id}
                        aria-controls={`markov-panel-${tab.id}`}
                        tabIndex={activeTab === tab.id ? 0 : -1}
                        onClick={() => goToTab(tab.id)}
                        onKeyDown={(event) => tabKeyDown(event, index)}
                    >
                        {tab.label}
                    </button>
                ))}
            </nav>

            <section className="markov-panel" id="markov-panel-overview" role="tabpanel" aria-labelledby="markov-tab-overview" hidden={activeTab !== 'overview'}>
                <div className="markov-section-heading">
                    <div><h2>What may happen</h2><p>Scenarios for the next outcome, not a delivery-date prediction.</p></div>
                    {forecast && (
                        <span className={`markov-badge ${metadata?.markov_model_active ? 'is-green' : 'is-amber'}`}>
                            {metadata?.markov_model_active ? 'Markov model' : 'Heuristic forecast'}
                            {forecast.overall_confidence !== null && ` · confidence ${confidencePercent(forecast.overall_confidence)}%`}
                        </span>
                    )}
                </div>

                {detail.isLoading && !forecast && <div className="markov-skeleton" role="status">Loading scenarios…</div>}
                {detail.errors.forecast && !forecast && renderError('Forecast unavailable', detail.errors.forecast, () => portfolio.selectedTenderId && void detail.load(portfolio.selectedTenderId))}
                {forecast && (
                    <>
                        <p className="markov-forecast-summary">
                            {forecastSummaryIt(forecast)}
                            {leadingScenario && <> Overall confidence is {confidencePercent(forecast.overall_confidence) ?? 'n/d'}%; it is not the scenario probability.</>}
                        </p>
                        <div className="markov-forecast-layout">
                            <div className="markov-forecast-main">
                                <ScenarioBars forecast={forecast} />
                                <div className={`markov-model-caveat ${metadata?.markov_model_active ? 'is-positive' : 'is-caution'}`}>
                                    <strong>{metadata?.markov_model_active ? 'Markov estimate available.' : 'Read with caution.'}</strong>
                                    <span>
                                        {metadata?.markov_model_active
                                            ? `Supported by ${metadata.markov_transition_samples ?? 0} historical transitions; ${metadata.markov_current_state_support ?? 0} from the current phase.`
                                            : `${fallbackLabelIt(metadata?.forecast_fallback_reason) || 'The Markov model lacks sufficient data'}. The shown value comes from the ${metadata?.forecast_engine_active || 'fallback'} engine, not from a calibrated Markov matrix.`}
                                    </span>
                                </div>
                                <details className="markov-inline-disclosure">
                                    <summary>Why the engine assigns these probabilities</summary>
                                    <div className="markov-details-body">
                                        {forecast.scenarios.map((scenario) => (
                                            <div className="markov-driver-section" key={scenario.name}>
                                                <h4>{scenarioLabelIt(scenario.name)} · {scenarioProbabilityPercent(scenario) === null ? 'n/d' : `${scenarioProbabilityPercent(scenario)?.toLocaleString('en-GB', { maximumFractionDigits: 1 })}%`}</h4>
                                                <p>{scenarioDescriptionIt(scenario.name, scenario.description)}</p>
                                                <p><strong>Associated action:</strong> {actionCopyIt(scenario.name, 'impact', scenario.recommended_action)}</p>
                                                {scenario.drivers.length > 0 && <ul>{scenario.drivers.map((driver, index) => <li key={`${scenario.name}-${index}`}>{forecastDriverIt(driver)}</li>)}</ul>}
                                            </div>
                                        ))}
                                    </div>
                                </details>
                            </div>
                            <aside className="markov-recommendation">
                                <span className="markov-recommendation-priority">{primaryAction?.priority === 'now' ? 'Recommended action · now' : primaryAction?.priority === 'next' ? 'Recommended action · next' : 'Action to monitor'}</span>
                                <h3>{actionCopyIt(primaryAction?.code, 'title', primaryAction?.title || 'No action available')}</h3>
                                <p>{actionCopyIt(primaryAction?.code, 'rationale', primaryAction?.rationale || 'The engine returned no recommended actions for this state.')}</p>
                                {primaryAction?.expected_impact && <small><strong>Expected impact:</strong> {actionCopyIt(primaryAction.code, 'impact', primaryAction.expected_impact)}</small>}
                                {primaryAction?.drivers.length ? <ul>{primaryAction.drivers.map((driver, index) => <li key={`${primaryAction.code}-${index}`}>{forecastDriverIt(driver)}</li>)}</ul> : null}
                                {primaryAction?.confidence !== null && primaryAction?.confidence !== undefined && <span className="markov-muted">Action confidence: {confidencePercent(primaryAction.confidence)}%</span>}
                                {forecast.next_best_actions.length > 1 && (
                                    <details className="markov-inline-disclosure">
                                        <summary>{forecast.next_best_actions.length - 1} more recommended actions</summary>
                                        <div className="markov-details-body">
                                            {forecast.next_best_actions.slice(1).map((action) => (
                                                <div className="markov-driver-section" key={action.code}>
                                                    <h4>{action.priority === 'now' ? 'Now' : action.priority === 'next' ? 'Next' : 'Monitor'} · {actionCopyIt(action.code, 'title', action.title)}</h4>
                                                    <p>{actionCopyIt(action.code, 'rationale', action.rationale)}</p>
                                                    {action.expected_impact && <p><strong>Impact:</strong> {actionCopyIt(action.code, 'impact', action.expected_impact)}</p>}
                                                    {action.drivers.length > 0 && <ul>{action.drivers.map((driver, index) => <li key={`${action.code}-${index}`}>{forecastDriverIt(driver)}</li>)}</ul>}
                                                </div>
                                            ))}
                                        </div>
                                    </details>
                                )}
                            </aside>
                        </div>
                    </>
                )}

                <div className="markov-signal-strip" aria-label="Key signals">
                    <div><span>Requirements in mirror</span><strong>{metadata?.requirements_tracked ?? detail.transitions?.requirement_items.length ?? '—'}</strong><small>{detail.transitions?.requirement_items.filter((item) => item.mapped_section_id).length ?? '—'} linked to a section</small></div>
                    <div><span>Proposal sections</span><strong>{metadata?.sections_tracked ?? '—'}</strong><small>tracked by the KPI engine</small></div>
                    <div><span>Tender transitions</span><strong>{detail.transitions?.items.length ?? '—'}</strong><small>{metadata?.event_count ?? '—'} events in the engine</small></div>
                    <div><span>Snapshot health</span><strong className={healthClass(health)}>{healthLabelIt(health)}</strong><small>{overviewKpis.filter((item) => item.severity === 'critical').length} critical indicators</small></div>
                </div>

                <section className="markov-kpi-section" aria-labelledby="markov-kpi-title">
                    <div className="markov-section-heading compact">
                        <div><h3 id="markov-kpi-title">Indicators guiding the read</h3><p>Values on the engine-provided scale; uncomputed ones remain available in the detail.</p></div>
                    </div>
                    <div className="markov-kpi-row">
                        {overviewKpis.map((kpi) => (
                            <details className={`markov-kpi ${healthClass(kpi.health)}`} key={kpi.kpi_code}>
                                <summary><strong>{kpi.kpi_code}</strong><span>{kpiLabelIt(kpi.kpi_code, kpi.label)}</span><b>{kpi.score === null ? 'n/d' : kpi.score.toLocaleString('en-GB', { maximumFractionDigits: 1 })}</b></summary>
                                <div className="markov-details-body">
                                    <p>{kpiRecommendationIt(kpi.recommendation || kpi.semantic?.recommendations?.[0]) || 'No recommendation recorded.'}</p>
                                    <dl className="markov-fact-grid">
                                        <div><dt>Health</dt><dd>{healthLabelIt(kpi.health)}</dd></div>
                                        <div><dt>Severity</dt><dd>{severityLabelIt(kpi.severity)}</dd></div>
                                        <div><dt>Source</dt><dd>{sourceLabelIt(kpi.source_type)}</dd></div>
                                        <div><dt>Confidence</dt><dd>{formatPercent(kpi.confidence)}</dd></div>
                                        <div><dt>Formula</dt><dd>{kpi.formula_version || 'Not specified'}</dd></div>
                                        <div><dt>Model</dt><dd>{kpi.model_version || 'Not specified'}</dd></div>
                                    </dl>
                                    {kpi.evidences.length > 0 && <ul>{kpi.evidences.map((evidence, index) => <li key={`${kpi.kpi_code}-evidence-${index}`}>{diagnosticTextIt(evidence)}</li>)}</ul>}
                                    {kpi.criticalities.length > 0 && <p><strong>Criticalities:</strong> {kpi.criticalities.map((item) => diagnosticTextIt(item)).join(' · ')}</p>}
                                    {kpi.recommendations.length > 0 && <p><strong>Recommendations:</strong> {kpi.recommendations.map((item) => kpiRecommendationIt(item)).join(' · ')}</p>}
                                    {kpi.semantic && <details><summary>Semantic details</summary><pre>{JSON.stringify(kpi.semantic, null, 2)}</pre></details>}
                                    {kpi.shadow && <details><summary>Shadow details</summary><pre>{JSON.stringify(kpi.shadow, null, 2)}</pre></details>}
                                </div>
                            </details>
                        ))}
                    </div>
                    <details className="markov-inline-disclosure">
                        <summary>Other KPIs and full indicator details</summary>
                        <div className="markov-details-body markov-kpi-full-list">
                            {healthKpis.map((kpi) => (
                                <details key={`full-${kpi.kpi_code}`}>
                                    <summary>{kpi.kpi_code} · {kpiLabelIt(kpi.kpi_code, kpi.label)} · {kpi.score === null ? 'not computed' : kpi.score.toLocaleString('en-GB')}</summary>
                                    <pre>{JSON.stringify(kpi, null, 2)}</pre>
                                </details>
                            ))}
                        </div>
                    </details>
                </section>

                <section className="markov-diagnosis" aria-labelledby="markov-diagnosis-title">
                    <h3 id="markov-diagnosis-title">Why this state needs attention</h3>
                    <p>{diagnosis}</p>
                    {detail.snapshot?.notes.length ? (
                        <details className="markov-inline-disclosure">
                            <summary>Full snapshot notes ({detail.snapshot.notes.length})</summary>
                            <div className="markov-details-body"><ul>{detail.snapshot.notes.map((note, index) => <li key={`snapshot-note-${index}`}>{diagnosticTextIt(note)}</li>)}</ul></div>
                        </details>
                    ) : null}
                    {detail.diagnostics?.findings.length ? (
                        <details className="markov-inline-disclosure">
                            <summary>Full diagnostics ({detail.diagnostics.findings.length} items)</summary>
                            <div className="markov-details-body">
                                <p>{diagnosisHeadline(detail.diagnostics)}</p>
                                <ul>{detail.diagnostics.findings.map((finding, index) => <li key={`diagnostic-${index}`}>{diagnosticTextIt(finding)}</li>)}</ul>
                            </div>
                        </details>
                    ) : null}
                </section>
            </section>

            <section className="markov-panel" id="markov-panel-path" role="tabpanel" aria-labelledby="markov-tab-path" hidden={activeTab !== 'path'}>
                <div className="markov-section-heading">
                    <div><h2>Recorded history</h2><p>Repeated snapshots are retained: an update of the same state is not a new transition.</p></div>
                    <span className="markov-badge is-neutral">{detail.transitions?.history_items.length || 0} snapshot · {detail.transitions?.items.length || 0} transitions</span>
                </div>
                {detail.errors.transitions && renderError('Path and requirements unavailable', detail.errors.transitions, () => portfolio.selectedTenderId && void detail.load(portfolio.selectedTenderId))}
                <div className="markov-path-grid">
                    <section>
                        <h3>Snapshot history</h3>
                        {detail.isLoading && !detail.transitions ? <div className="markov-skeleton">Loading history…</div> : <SnapshotTimeline history={detail.transitions?.history_items || []} />}
                    </section>
                    <section>
                        <h3>Explicit transitions</h3>
                        <TransitionList transitions={detail.transitions?.items || []} />
                    </section>
                </div>
                {detail.transitions && (
                    <details className="markov-inline-disclosure">
                        <summary>Full transitions summary</summary>
                        <div className="markov-details-body">
                            <p>{transitionSummaryIt(detail.transitions)}</p>
                            <p><strong>Original service summary:</strong> {detail.transitions.summary}</p>
                        </div>
                    </details>
                )}
                <section className="markov-requirement-section">
                    <div className="markov-section-heading compact">
                        <div><h2>Signals from requirements</h2><p>Drivers are ordered by the service by path pressure and priority.</p></div>
                        <span className="markov-badge is-neutral">{detail.transitions?.requirement_items.length || 0} requirements</span>
                    </div>
                    <RequirementsList transitions={detail.transitions} />
                </section>
            </section>

            <section className="markov-panel" id="markov-panel-model" role="tabpanel" aria-labelledby="markov-tab-model" hidden={activeTab !== 'model'}>
                <div className="markov-section-heading">
                    <div><h2>How the path is estimated</h2><p>The forecast depends on data coverage: when the sample is insufficient, the service uses a fallback engine and declares it.</p></div>
                    <span className={`markov-badge ${markovActive ? 'is-green' : 'is-amber'}`}>{markovActive ? 'Markov active' : 'Markov not active for this tender'}</span>
                </div>
                <div className="markov-model-stats">
                    <div><span>Transitions in sample</span><strong>{metadata?.markov_transition_samples ?? 'n/d'}</strong><small>minimum required: 6</small></div>
                    <div><span>Exits from current phase</span><strong>{currentSupport ?? 'n/d'}</strong><small>minimum required: 2</small></div>
                    <div><span>State coverage</span><strong>{metadata?.markov_coverage_ratio === null || metadata?.markov_coverage_ratio === undefined ? 'n/d' : `${Math.round(metadata.markov_coverage_ratio * 100)}%`}</strong><small>share of states with transitions</small></div>
                    <div><span>Backtest samples</span><strong>{metadata?.markov_backtest_sample_count ?? 'n/d'}</strong><small>accuracy: {formatPercent(metadata?.markov_backtest_submission_accuracy)}</small></div>
                </div>
                <p className="markov-theory-copy"><strong>In simple terms.</strong> The system collects sequences of observed phases across multiple tenders. For each phase it compares where similar tenders went; from these frequencies it builds a probability row. Linked rows estimate how often outcomes are reached, while KPI indicators and the deadline can adjust the forecast.</p>
                <pre className="markov-formula">P(i → j) = weight of transitions i → j ÷ weight of all exits from i</pre>
                <p className="markov-theory-copy">An observed transition weighs 1; an inferred one 0.75; a reconstructed one 0.55. The row is normalized to 100%. Terminal states: S11 (awarded), S12 (lost), S13 (excluded/withdrawn/stopped). The Markov probability is solved iteratively on the matrix; confidence also depends on support, coverage, backtest, history and the share of reconstructed data.</p>
                {metadata?.forecast_fallback_reason && (
                    <div className="markov-model-caveat is-caution">
                        <strong>For this tender the engine is {metadata.forecast_engine_active || 'fallback'}.</strong>
                        <span> Reason: {fallbackLabelIt(metadata.forecast_fallback_reason)}. The service did not provide an empirical matrix for the current phase; the edges shown here are the canonical ones, not observed probabilities.</span>
                    </div>
                )}
                <div className="markov-process-ribbon" aria-label="Phase groups">
                    {[
                        { ids: 'S0–S1', title: 'Entry and decision', description: 'document · Go/No-Go', phase: ['S0', 'S1'] },
                        { ids: 'S2–S4', title: 'Planning', description: 'plan · contributions · coordination', phase: ['S2', 'S3', 'S4'] },
                        { ids: 'S5–S7', title: 'Drafting and review', description: 'review · rework · draft', phase: ['S5', 'S6', 'S7'] },
                        { ids: 'S8–S10', title: 'Compliance and submission', description: 'gate · submission · clarifications', phase: ['S8', 'S9', 'S10'] },
                        { ids: 'S11–S13', title: 'Outcome', description: 'awarded · lost · stopped', phase: ['S11', 'S12', 'S13'] },
                    ].map((group) => (
                        <div className={`markov-process-step ${currentState && group.phase.includes(currentState) ? 'is-current' : ''}`} key={group.ids}>
                            <span>{group.ids}</span><strong>{group.title}</strong><small>{group.description}</small>
                        </div>
                    ))}
                </div>

                <details className="markov-model-disclosure">
                    <summary>Show definitions of all 14 states</summary>
                    <div className="markov-details-body"><StateDefinitions /></div>
                </details>
                <details className="markov-model-disclosure">
                    <summary>Open the canonical matrix: all edges and events</summary>
                    <div className="markov-details-body">
                        <p>This table describes the transitions allowed by the canonical graph. Empirical probabilities are not exposed by the current API, so they are not inferred from the edges.</p>
                        <MarkovMatrix />
                    </div>
                </details>
                <details className="markov-model-disclosure" onToggle={(event) => setIsGraphExpanded(event.currentTarget.open)}>
                    <summary>View the full state-machine graph</summary>
                    <div className="markov-details-body">
                        <div className="markov-graph-tools">
                            <p>analytical mode shows the entire machine; path mode highlights the states and transitions observed for this tender.</p>
                            <div className="markov-mode-switch" role="group" aria-label="Graph mode">
                                <button type="button" aria-pressed={graphVisualMode === 'presentation'} onClick={() => setGraphVisualMode('presentation')}>Tender path</button>
                                <button type="button" aria-pressed={graphVisualMode === 'analytical'} onClick={() => setGraphVisualMode('analytical')}>Analytical graph</button>
                            </div>
                        </div>
                        <div className="markov-graph-legend" aria-label="Graph legend">
                            <span><i className="legend-dot current" />Current phase</span>
                            <span><i className="legend-dot visited" />Phases traversed</span>
                            <span><i className="legend-dot latest" />Last transition</span>
                            <span><i className="legend-dot won" />Awarded</span>
                            <span><i className="legend-dot lost" />Lost</span>
                            <span><i className="legend-dot stopped" />Excluded or stopped</span>
                        </div>
                        <p className="markov-muted">Each link represents a distinct state pair; alternative events on the same transition are grouped. All codes are available in the canonical matrix.</p>
                        <div className="markov-graph-canvas">
                            {isGraphExpanded && activeTab === 'model'
                                ? <MarkovStateGraph currentState={currentState} transitions={detail.transitions} visualMode={graphVisualMode} />
                                : <p className="markov-muted">Open this section to load the full graph.</p>}
                        </div>
                    </div>
                </details>
                <details className="markov-model-disclosure">
                    <summary>What Markov means and how uncertainty is handled</summary>
                    <div className="markov-details-body">
                        <p>The model uses the current phase and historical transitions; repeated snapshots in the same phase are compressed. S11, S12 and S13 are absorbing states. The probability of reaching a target state is estimated iteratively on the matrix, until convergence or the engine internal limit.</p>
                        <p>The Markov forecast requires at least 6 overall transitions and at least 2 exits from the current phase. Otherwise, if the row is missing or the rollout is not active, the engine falls back to heuristic rules. Confidence is not the probability of a scenario: it combines data volume and support, coverage, backtest, available KPIs, history and the share of reconstructed data.</p>
                        <div className="markov-model-caveat is-caution">
                            <strong>Method note to verify.</strong>
                            <span> In the current engine S12 ("lost") is included among the target states used to compute "on-time submission". A lost tender is not necessarily the same as an on-time submitted one: the statistical meaning should be validated with the model owner.</span>
                        </div>
                    </div>
                </details>
                <details className="markov-model-disclosure">
                    <summary>Full model, forecast and snapshot metadata</summary>
                    <div className="markov-details-body">
                        <h3>Engine metadata</h3>
                        <TechnicalMetadata forecast={detail.forecast} snapshot={detail.snapshot} />
                        {detail.diagnostics && (
                            <>
                                <h3>Full KPI diagnostics</h3>
                                <p>{diagnosisHeadline(detail.diagnostics)}</p>
                                <ul>{detail.diagnostics.findings.map((finding, index) => <li key={`model-finding-${index}`}>{diagnosticTextIt(finding)}</li>)}</ul>
                                <dl className="markov-fact-grid">
                                    <div><dt>Diagnostics status</dt><dd>{detail.diagnostics.status}</dd></div>
                                    <div><dt>External tender ID</dt><dd>{detail.diagnostics.external_tender_id}</dd></div>
                                    <div><dt>Generated at</dt><dd>{formatDate(detail.diagnostics.generated_at)}</dd></div>
                                </dl>
                            </>
                        )}
                        {detail.forecast && (
                            <>
                                <h3>Forecast summary and confidence</h3>
                                <p>{forecastSummaryIt(detail.forecast)} · overall confidence: {formatPercent(detail.forecast.overall_confidence)}</p>
                                {detail.forecast.rehearsal_summary && <pre>{JSON.stringify(detail.forecast.rehearsal_summary, null, 2)}</pre>}
                            </>
                        )}
                        <details className="markov-inline-disclosure">
                            <summary>Full original API payloads (for audit)</summary>
                            <div className="markov-details-body">
                                <p>The original payloads keep all service fields, including codes and technical texts not translated in the summary.</p>
                                {detail.snapshot && <details><summary>Full snapshot</summary><pre>{JSON.stringify(detail.snapshot, null, 2)}</pre></details>}
                                {detail.diagnostics && <details><summary>Full diagnostics</summary><pre>{JSON.stringify(detail.diagnostics, null, 2)}</pre></details>}
                                {detail.transitions && <details><summary>Full transitions and requirements</summary><pre>{JSON.stringify(detail.transitions, null, 2)}</pre></details>}
                                {detail.forecast && <details><summary>Full forecast</summary><pre>{JSON.stringify(detail.forecast, null, 2)}</pre></details>}
                            </div>
                        </details>
                    </div>
                </details>
            </section>

            <footer className="markov-page-footer">
                Data for the selected tender comes from the KPI APIs. Probabilities belong to the indicated engine; canonical edges do not imply observed frequencies.
            </footer>
        </div>
    );
}
