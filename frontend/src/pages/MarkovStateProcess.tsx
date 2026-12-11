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
    { id: 'overview', label: 'In breve' },
    { id: 'path', label: 'Percorso e requisiti' },
    { id: 'model', label: 'Come funziona la previsione' },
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
        ? `La richiesta non è riuscita (HTTP ${status[1]}). Riprova tra poco.`
        : 'Problema di rete o risposta non valida. Riprova tra poco.';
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
    if (!value) return 'Data non disponibile';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat('it-IT', {
        dateStyle: 'medium',
        timeStyle: 'short',
    }).format(date);
}

function formatValue(value: unknown): string {
    if (value === null || value === undefined || value === '') return 'Non disponibile';
    if (typeof value === 'boolean') return value ? 'Sì' : 'No';
    if (Array.isArray(value)) return value.length ? value.map(formatValue).join(', ') : 'Nessuno';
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
        case 'high': return 'Alta';
        case 'medium': return 'Media';
        case 'low': return 'Bassa';
        default: return 'Non indicata';
    }
}

function diagnosisHeadline(diagnostics: KpiDiagnostics | null): string {
    if (!diagnostics) return 'La diagnostica non è disponibile.';
    const findings = diagnostics.findings || [];
    const unresolved = findings.find((finding) => /Semantic unresolved requirements:\s*(\d+)\/(\d+)/i.test(finding));
    const noSections = findings.some((finding) => /No proposal sections are available/i.test(finding));
    const unresolvedMatch = unresolved?.match(/(\d+)\/(\d+)/);
    if (unresolvedMatch && noSections) {
        return `La salute è critica: ${unresolvedMatch[1]} requisiti su ${unresolvedMatch[2]} risultano ancora scoperti e non sono registrate sezioni dell’offerta.`;
    }
    return 'La diagnostica del motore è disponibile; consulta i riscontri dettagliati e i driver dei KPI.';
}

function renderError(label: string, message: string, onRetry?: () => void) {
    return (
        <div className="markov-inline-error" role="alert">
            <AlertTriangle size={17} aria-hidden="true" />
            <div>
                <strong>{label}</strong>
                <p>{message}</p>
            </div>
            {onRetry && <button className="btn btn-secondary btn-sm" type="button" onClick={onRetry}>Riprova</button>}
        </div>
    );
}

function ScenarioBars({ forecast }: { forecast: KpiForecast }) {
    if (forecast.scenarios.length === 0) {
        return <p className="markov-muted">Il motore non ha restituito scenari previsionali.</p>;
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
                                aria-label={`Probabilità: ${scenarioLabelIt(scenario.name)}`}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={percent ?? 0}
                            >
                                <span className={`markov-meter-fill ${kind}`} style={{ width: `${percent ?? 0}%` }} />
                            </span>
                            <strong className="markov-scenario-value">{percent === null ? 'n/d' : `${percent.toLocaleString('it-IT', { maximumFractionDigits: 1 })}%`}</strong>
                            <ChevronDown size={15} aria-hidden="true" />
                        </summary>
                        <div className="markov-scenario-detail">
                            <p>{scenarioDescriptionIt(scenario.name, scenario.description)}</p>
                            <p><strong>Confidenza dello scenario:</strong> {formatPercent(scenario.confidence)}</p>
                            {scenario.recommended_action && <p><strong>Azione associata:</strong> {actionCopyIt(scenario.name, 'impact', scenario.recommended_action)}</p>}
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
    if (!history.length) return <p className="markov-muted">Non sono disponibili snapshot storici per questa gara.</p>;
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
                        {group.items.length > 1 && <> · intervallo {formatDate(oldest.generated_at)} — {formatDate(latest.generated_at)}</>}
                    </time>
                    <div className="markov-timeline-heading">
                        <strong>{phaseLabelIt(group.phase)}</strong>
                        <span className={`markov-badge ${healthClass(latest.health)}`}>{healthLabelIt(latest.health)}</span>
                        {group.items.length > 1 && <span className="markov-badge is-neutral">{group.items.length} snapshot</span>}
                        {latest.reconstructed && <span className="markov-badge is-amber">Ricostruito</span>}
                    </div>
                    <p>{snapshotSummaryIt(latest.summary)}</p>
                    {group.items.length === 1 ? (
                        <div className="markov-inline-meta">
                            <span>Snapshot #{latest.snapshot_id}</span>
                            <span>Fonte: {sourceLabelIt(latest.source_type)}</span>
                            {latest.source_job_type && <span>Analisi: {latest.source_job_type}</span>}
                            {latest.replay_until && <span>Replay fino al {formatDate(latest.replay_until)}</span>}
                            {latest.replay_source_event_type && <span>Evento replay: {eventLabelIt(latest.replay_source_event_type)}</span>}
                        </div>
                    ) : (
                        <details className="markov-snapshot-details">
                            <summary>Mostra i {group.items.length} snapshot conservati</summary>
                            <div className="markov-snapshot-records">
                                {group.items.map((item) => (
                                    <div key={item.snapshot_id}>
                                        <strong>Snapshot #{item.snapshot_id}</strong>
                                        <span>{formatDate(item.generated_at)} · salute: {healthLabelIt(item.health)} · fonte: {sourceLabelIt(item.source_type)}</span>
                                        <p>{snapshotSummaryIt(item.summary)}</p>
                                        {item.source_job_type && <span>Attività: {item.source_job_type}</span>}
                                        {item.replay_until && <span>Replay fino al {formatDate(item.replay_until)}</span>}
                                        {item.replay_source_event_type && <span>Evento replay: {eventLabelIt(item.replay_source_event_type)}</span>}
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
    if (!transitions.length) return <p className="markov-muted">Non risultano transizioni esplicite per questa gara.</p>;
    const groups = groupObservedTransitions(transitions);
    return (
        <div className="markov-transition-list">
            {groups.map((group) => (
                <details className="markov-transition" key={`${group.from_state}->${group.to_state}`}>
                    <summary>
                        <span className="markov-route">{group.from_state} <ArrowRight size={14} aria-hidden="true" /> {group.to_state}</span>
                        <span className="markov-transition-title">
                            {[...new Set(group.items.map((item) => item.source_event_type).filter((event): event is string => Boolean(event)))].map(eventLabelIt).join(' · ') || 'Passaggio registrato'}
                        </span>
                        <span className="markov-badge is-neutral">{group.items.length} {group.items.length === 1 ? 'evento' : 'eventi'}</span>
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
                                    <div><dt>Confidenza del driver</dt><dd>{formatPercent(item.confidence)}</dd></div>
                                    <div><dt>Origine</dt><dd>{sourceLabelIt(item.source_type)}</dd></div>
                                    <div><dt>Codice evento</dt><dd><code>{item.source_event_type || 'Non specificato'}</code></dd></div>
                                    <div><dt>Entità collegata</dt><dd>{item.related_entity_id || 'Nessuna'}</dd></div>
                                </dl>
                                {item.cause && <details><summary>Testo originale della causa</summary><p>{item.cause}</p></details>}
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
    if (!items.length) return <p className="markov-muted">La sincronizzazione non ha restituito driver collegati ai requisiti.</p>;
    return (
        <div className="markov-requirements">
            <p className="markov-muted">{items.length} requisiti monitorati. Sono ordinati per pressione sul percorso e priorità; nessuno viene escluso dall’elenco.</p>
            {items.map((item) => (
                <details className="markov-requirement" key={item.external_requirement_id}>
                    <summary>
                        <span className={`markov-priority ${item.priority === 'high' ? 'is-high' : ''}`}>{normalizePriority(item.priority)}</span>
                        <span className="markov-requirement-summary">{item.summary || 'Requisito senza descrizione'}</span>
                        <span className="markov-badge is-unknown">{complianceStatusIt(item.compliance_status)}</span>
                        <ChevronDown size={15} aria-hidden="true" />
                    </summary>
                    <div className="markov-details-body">
                        <p>{requirementDriverIt(item.driver)}</p>
                        <dl className="markov-fact-grid">
                            <div><dt>ID requisito</dt><dd>{item.external_requirement_id}</dd></div>
                            <div><dt>Fase driver</dt><dd>{item.driver_phase ? `${item.driver_phase} · ${phaseLabelIt(item.driver_phase)}` : 'Non specificata'}</dd></div>
                            <div><dt>Sezione collegata</dt><dd>{item.mapped_section_title || item.mapped_section_id || 'Nessuna'}</dd></div>
                            <div><dt>Stato sezione</dt><dd>{item.section_status || 'Non disponibile'}</dd></div>
                            <div><dt>Ultimo evento</dt><dd>{eventLabelIt(item.last_event_type)}</dd></div>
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
    if (!entries.length) return <p className="markov-muted">Metadati tecnici non disponibili.</p>;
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
    S0: 'Opportunità presente; il documento di gara non è ancora stato acquisito.',
    S1: 'Si valuta se partecipare (Go) o non presentare un’offerta (No-Go).',
    S2: 'Il piano dell’offerta viene creato e approvato.',
    S3: 'Si assegnano e si raccolgono i contributi richiesti.',
    S4: 'I contributi vengono coordinati; può emergere un rischio di coordinamento.',
    S5: 'La revisione può approvare il contributo o chiedere modifiche.',
    S6: 'La rilavorazione torna alla revisione o viene riportata al coordinamento.',
    S7: 'La bozza è integrata e pronta per la verifica di conformità.',
    S8: 'Il gate può passare, fallire, aprire rilavorazioni o fermare la gara.',
    S9: 'Invio registrato; può essere confermato, fallire o generare chiarimenti.',
    S10: 'I chiarimenti post-invio vengono preparati, inviati e poi chiusi.',
    S11: 'Esito terminale: gara aggiudicata.',
    S12: 'Esito terminale: gara persa.',
    S13: 'Esito terminale: gara esclusa, ritirata o interrotta.',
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
            <div className="markov-matrix-counts" aria-label="Riepilogo del modello canonico">
                <span><strong>{counts.states}</strong><small>stati</small></span>
                <span><strong>{counts.transitions}</strong><small>passaggi distinti</small></span>
                <span><strong>{counts.events}</strong><small>eventi definiti</small></span>
            </div>
            <p className="markov-muted">I collegamenti strutturali “Inizio” e “Fine” completano il disegno e non sono conteggiati fra i passaggi tra stati.</p>
            {[...byOrigin.entries()].map(([from, originGroups]) => (
                <section className="markov-matrix-origin" key={from}>
                    <h4>
                        Da {from === 'START' ? 'Inizio del percorso' : `${from} · ${phaseLabelIt(from)}`}
                    </h4>
                    <div className="markov-matrix-wrap">
                        <table className="markov-matrix">
                            <thead><tr><th>Destinazione</th><th>Eventi che causano il passaggio</th></tr></thead>
                            <tbody>
                                {originGroups.map((group) => (
                                    <tr className={`${group.isSelfLoop ? 'is-self-loop' : ''} ${group.isStructural ? 'is-structural' : ''}`} key={`${group.from}-${group.to}`}>
                                        <td>
                                            {group.isSelfLoop
                                                ? <span className="markov-self-loop"><span aria-hidden="true">↻</span> Resta nello stato ({group.from})</span>
                                                : group.to === 'FIN'
                                                    ? 'Fine del percorso'
                                                    : phaseLabelIt(group.to)}
                                        </td>
                                        <td>
                                            {group.events.length ? (
                                                <div className="markov-event-chips">
                                                    {group.events.map((event) => (
                                                        <span className="markov-event-chip" key={event} title={`Codice evento: ${event}`}>
                                                            <span>{eventLabelIt(event)}</span>
                                                            <code>{event}</code>
                                                        </span>
                                                    ))}
                                                </div>
                                            ) : (
                                                <span className="markov-muted">Collegamento strutturale</span>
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
        snapshot: 'Stato e indicatori',
        diagnostics: 'Diagnostica',
        transitions: 'Percorso e requisiti',
        forecast: 'Previsione',
    };
    return (
        <div className="markov-endpoint-errors" role="status" aria-live="polite">
            <AlertTriangle size={17} aria-hidden="true" />
            <div>
                <strong>Alcune informazioni non sono state caricate.</strong>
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
                <span>Caricamento delle gare e dello stato del modello…</span>
            </div>
        );
    }

    if (portfolio.tenders.length === 0) {
        return (
            <div className="animate-in markov-page" ref={pageRef}>
                <header className="markov-page-heading">
                    <div><h1 className="page-title">Stato della gara</h1><p className="page-subtitle">Percorso, previsione e motivi delle transizioni.</p></div>
                    <button className="btn btn-secondary" type="button" onClick={() => void portfolio.loadPortfolio(true)} disabled={portfolio.isRefreshing}>
                        <RefreshCcw size={15} aria-hidden="true" /> Aggiorna gare
                    </button>
                </header>
                {portfolio.error ? renderError('Impossibile caricare il portfolio', 'Problema di rete o risposta non valida. Riprova tra poco.', () => void portfolio.loadPortfolio(true)) : (
                    <div className="markov-empty">
                        <GitBranch size={28} aria-hidden="true" />
                        <h2>Nessuna gara disponibile</h2>
                        <p>Quando una gara viene sincronizzata, qui appariranno la fase attuale, la cronologia e gli indicatori.</p>
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className="animate-in markov-page" ref={pageRef}>
            <header className="markov-page-heading">
                <div>
                    <h1 className="page-title">Stato della gara</h1>
                    <p className="page-subtitle">Dove si trova la gara, che cosa potrebbe succedere e quali sono i segnali alla base della previsione.</p>
                </div>
                <div className="markov-page-actions">
                    <button className="btn btn-secondary" type="button" onClick={() => void handleRefresh()} disabled={isBusy}>
                        <RefreshCcw size={15} aria-hidden="true" className={isBusy ? 'markov-spin' : undefined} />
                        Aggiorna dati
                    </button>
                    <button className="btn btn-secondary" type="button" onClick={() => void handlePortfolioResync()} disabled={isBusy}>
                        <RefreshCcw size={15} aria-hidden="true" className={portfolio.isPortfolioResyncing ? 'markov-spin' : undefined} />
                        {portfolio.isPortfolioResyncing ? 'Sincronizzazione…' : 'Sincronizza portfolio'}
                    </button>
                </div>
            </header>

            {portfolio.error && renderError('Il portfolio non è aggiornato', 'Problema di rete o risposta non valida. Riprova tra poco.', () => void portfolio.loadPortfolio(true))}
            {portfolio.actionNotice && <div className="markov-action-notice" role="status"><Check size={16} aria-hidden="true" />{portfolioNoticeIt(portfolio.actionNotice)}</div>}
            <ErrorDisclosure errors={detail.errors} />

            <section className="markov-state-overview" aria-labelledby="markov-current-heading">
                <div className="markov-current-main">
                    <div className="markov-current-state-code" aria-label={currentState ? `Stato ${currentState}` : 'Stato non disponibile'}>
                        {currentState || '—'}
                    </div>
                    <div className="markov-current-copy">
                        <div className="markov-current-tender">{selectedTender?.title || 'Gara selezionata'}</div>
                        <div className="markov-current-subline">
                            {selectedTender?.client || 'Cliente non specificato'}
                            {selectedTender && <span> · Gara #{selectedTender.id}</span>}
                        </div>
                        <h2 id="markov-current-heading">{phaseLabelIt(currentState)}</h2>
                        <p>{stateNarrativeIt(currentState)}</p>
                        <div className="markov-status-line">
                            {health && <span className={`markov-badge ${healthClass(health)}`}>{healthLabelIt(health)}</span>}
                            {detail.snapshot?.status === 'not_ready' && <span className="markov-badge is-amber">Snapshot parziale</span>}
                            {selectedTender && <span className="markov-badge is-neutral">{tenderStatusIt(selectedTender.status)}</span>}
                            <span className="markov-muted">Ultimo aggiornamento: {formatDate(detail.snapshot?.generated_at || detail.forecast?.generated_at)}</span>
                            {latestTransition && <span className="markov-muted">Ultimo passaggio: {eventLabelIt(latestTransition.source_event_type)} · {formatDate(latestTransition.occurred_at)}</span>}
                        </div>
                    </div>
                </div>
                <aside className="markov-next-decision">
                    <h3>Che cosa serve adesso</h3>
                    <strong>{actionCopyIt(primaryAction?.code, 'title', primaryAction?.title || 'Raccogliere altri dati di percorso')}</strong>
                    <p>{actionCopyIt(primaryAction?.code, 'rationale', primaryAction?.rationale || 'Per questa fase non è disponibile un’azione raccomandata dal motore. Consulta le transizioni e i driver dei requisiti.')}</p>
                    {primaryAction?.expected_impact && <small>Impatto atteso: {actionCopyIt(primaryAction.code, 'impact', primaryAction.expected_impact)}</small>}
                    <button className="markov-text-action" type="button" onClick={() => goToTab('path')}>
                        Esamina percorso e requisiti <ArrowRight size={15} aria-hidden="true" />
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
                    <span><strong>Portfolio gare</strong><small>{portfolio.tenders.length} gare disponibili · selezionata #{portfolio.selectedTenderId}</small></span>
                    <ChevronDown size={18} aria-hidden="true" />
                </button>
                {isPortfolioOpen && (
                    <div className="markov-tender-list" id="markov-tender-list" role="listbox" aria-label="Seleziona una gara">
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
                                <span><strong>{tender.title}</strong><small>{tender.client || 'Cliente non specificato'} · {tenderStatusIt(tender.status)}</small></span>
                                {tender.id === portfolio.selectedTenderId && <span className="markov-badge is-current">Selezionata</span>}
                                <span className="markov-muted">#{tender.id}</span>
                            </button>
                        ))}
                    </div>
                )}
            </div>

            <nav className="markov-tabs" role="tablist" aria-label="Dettagli della gara">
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
                    <div><h2>Che cosa potrebbe succedere</h2><p>Scenari sul prossimo esito, non una previsione della data di consegna.</p></div>
                    {forecast && (
                        <span className={`markov-badge ${metadata?.markov_model_active ? 'is-green' : 'is-amber'}`}>
                            {metadata?.markov_model_active ? 'Modello Markov' : 'Previsione euristica'}
                            {forecast.overall_confidence !== null && ` · confidenza ${confidencePercent(forecast.overall_confidence)}%`}
                        </span>
                    )}
                </div>

                {detail.isLoading && !forecast && <div className="markov-skeleton" role="status">Caricamento degli scenari…</div>}
                {detail.errors.forecast && !forecast && renderError('Previsione non disponibile', detail.errors.forecast, () => portfolio.selectedTenderId && void detail.load(portfolio.selectedTenderId))}
                {forecast && (
                    <>
                        <p className="markov-forecast-summary">
                            {forecastSummaryIt(forecast)}
                            {leadingScenario && <> La confidenza complessiva è {confidencePercent(forecast.overall_confidence) ?? 'n/d'}%; non è la probabilità dello scenario.</>}
                        </p>
                        <div className="markov-forecast-layout">
                            <div className="markov-forecast-main">
                                <ScenarioBars forecast={forecast} />
                                <div className={`markov-model-caveat ${metadata?.markov_model_active ? 'is-positive' : 'is-caution'}`}>
                                    <strong>{metadata?.markov_model_active ? 'Stima Markov disponibile.' : 'Da leggere con cautela.'}</strong>
                                    <span>
                                        {metadata?.markov_model_active
                                            ? `Supportata da ${metadata.markov_transition_samples ?? 0} transizioni storiche; ${metadata.markov_current_state_support ?? 0} dalla fase corrente.`
                                            : `${fallbackLabelIt(metadata?.forecast_fallback_reason) || 'Il modello Markov non ha dati sufficienti'}. Il valore mostrato proviene dal motore ${metadata?.forecast_engine_active || 'di fallback'}, non da una matrice Markov calibrata.`}
                                    </span>
                                </div>
                                <details className="markov-inline-disclosure">
                                    <summary>Perché il motore assegna queste probabilità</summary>
                                    <div className="markov-details-body">
                                        {forecast.scenarios.map((scenario) => (
                                            <div className="markov-driver-section" key={scenario.name}>
                                                <h4>{scenarioLabelIt(scenario.name)} · {scenarioProbabilityPercent(scenario) === null ? 'n/d' : `${scenarioProbabilityPercent(scenario)?.toLocaleString('it-IT', { maximumFractionDigits: 1 })}%`}</h4>
                                                <p>{scenarioDescriptionIt(scenario.name, scenario.description)}</p>
                                                <p><strong>Azione associata:</strong> {actionCopyIt(scenario.name, 'impact', scenario.recommended_action)}</p>
                                                {scenario.drivers.length > 0 && <ul>{scenario.drivers.map((driver, index) => <li key={`${scenario.name}-${index}`}>{forecastDriverIt(driver)}</li>)}</ul>}
                                            </div>
                                        ))}
                                    </div>
                                </details>
                            </div>
                            <aside className="markov-recommendation">
                                <span className="markov-recommendation-priority">{primaryAction?.priority === 'now' ? 'Azione consigliata · adesso' : primaryAction?.priority === 'next' ? 'Azione consigliata · successiva' : 'Azione da monitorare'}</span>
                                <h3>{actionCopyIt(primaryAction?.code, 'title', primaryAction?.title || 'Nessuna azione disponibile')}</h3>
                                <p>{actionCopyIt(primaryAction?.code, 'rationale', primaryAction?.rationale || 'Il motore non ha restituito azioni consigliate per questo stato.')}</p>
                                {primaryAction?.expected_impact && <small><strong>Impatto atteso:</strong> {actionCopyIt(primaryAction.code, 'impact', primaryAction.expected_impact)}</small>}
                                {primaryAction?.drivers.length ? <ul>{primaryAction.drivers.map((driver, index) => <li key={`${primaryAction.code}-${index}`}>{forecastDriverIt(driver)}</li>)}</ul> : null}
                                {primaryAction?.confidence !== null && primaryAction?.confidence !== undefined && <span className="markov-muted">Confidenza azione: {confidencePercent(primaryAction.confidence)}%</span>}
                                {forecast.next_best_actions.length > 1 && (
                                    <details className="markov-inline-disclosure">
                                        <summary>Altre {forecast.next_best_actions.length - 1} azioni raccomandate</summary>
                                        <div className="markov-details-body">
                                            {forecast.next_best_actions.slice(1).map((action) => (
                                                <div className="markov-driver-section" key={action.code}>
                                                    <h4>{action.priority === 'now' ? 'Adesso' : action.priority === 'next' ? 'Successivamente' : 'Da monitorare'} · {actionCopyIt(action.code, 'title', action.title)}</h4>
                                                    <p>{actionCopyIt(action.code, 'rationale', action.rationale)}</p>
                                                    {action.expected_impact && <p><strong>Impatto:</strong> {actionCopyIt(action.code, 'impact', action.expected_impact)}</p>}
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

                <div className="markov-signal-strip" aria-label="Segnali principali">
                    <div><span>Requisiti nel mirror</span><strong>{metadata?.requirements_tracked ?? detail.transitions?.requirement_items.length ?? '—'}</strong><small>{detail.transitions?.requirement_items.filter((item) => item.mapped_section_id).length ?? '—'} associati a una sezione</small></div>
                    <div><span>Sezioni dell’offerta</span><strong>{metadata?.sections_tracked ?? '—'}</strong><small>tracciate dal motore KPI</small></div>
                    <div><span>Transizioni della gara</span><strong>{detail.transitions?.items.length ?? '—'}</strong><small>{metadata?.event_count ?? '—'} eventi nel motore</small></div>
                    <div><span>Salute dello snapshot</span><strong className={healthClass(health)}>{healthLabelIt(health)}</strong><small>{overviewKpis.filter((item) => item.severity === 'critical').length} indicatori critici</small></div>
                </div>

                <section className="markov-kpi-section" aria-labelledby="markov-kpi-title">
                    <div className="markov-section-heading compact">
                        <div><h3 id="markov-kpi-title">Indicatori che guidano la lettura</h3><p>Valori sulla scala restituita dal motore; quelli non calcolati restano disponibili nel dettaglio.</p></div>
                    </div>
                    <div className="markov-kpi-row">
                        {overviewKpis.map((kpi) => (
                            <details className={`markov-kpi ${healthClass(kpi.health)}`} key={kpi.kpi_code}>
                                <summary><strong>{kpi.kpi_code}</strong><span>{kpiLabelIt(kpi.kpi_code, kpi.label)}</span><b>{kpi.score === null ? 'n/d' : kpi.score.toLocaleString('it-IT', { maximumFractionDigits: 1 })}</b></summary>
                                <div className="markov-details-body">
                                    <p>{kpiRecommendationIt(kpi.recommendation || kpi.semantic?.recommendations?.[0]) || 'Nessuna raccomandazione registrata.'}</p>
                                    <dl className="markov-fact-grid">
                                        <div><dt>Salute</dt><dd>{healthLabelIt(kpi.health)}</dd></div>
                                        <div><dt>Gravità</dt><dd>{severityLabelIt(kpi.severity)}</dd></div>
                                        <div><dt>Origine</dt><dd>{sourceLabelIt(kpi.source_type)}</dd></div>
                                        <div><dt>Confidenza</dt><dd>{formatPercent(kpi.confidence)}</dd></div>
                                        <div><dt>Formula</dt><dd>{kpi.formula_version || 'Non specificata'}</dd></div>
                                        <div><dt>Modello</dt><dd>{kpi.model_version || 'Non specificato'}</dd></div>
                                    </dl>
                                    {kpi.evidences.length > 0 && <ul>{kpi.evidences.map((evidence, index) => <li key={`${kpi.kpi_code}-evidence-${index}`}>{diagnosticTextIt(evidence)}</li>)}</ul>}
                                    {kpi.criticalities.length > 0 && <p><strong>Criticità:</strong> {kpi.criticalities.map((item) => diagnosticTextIt(item)).join(' · ')}</p>}
                                    {kpi.recommendations.length > 0 && <p><strong>Raccomandazioni:</strong> {kpi.recommendations.map((item) => kpiRecommendationIt(item)).join(' · ')}</p>}
                                    {kpi.semantic && <details><summary>Dettagli semantic</summary><pre>{JSON.stringify(kpi.semantic, null, 2)}</pre></details>}
                                    {kpi.shadow && <details><summary>Dettagli shadow</summary><pre>{JSON.stringify(kpi.shadow, null, 2)}</pre></details>}
                                </div>
                            </details>
                        ))}
                    </div>
                    <details className="markov-inline-disclosure">
                        <summary>Altri KPI e dettagli completi degli indicatori</summary>
                        <div className="markov-details-body markov-kpi-full-list">
                            {healthKpis.map((kpi) => (
                                <details key={`full-${kpi.kpi_code}`}>
                                    <summary>{kpi.kpi_code} · {kpiLabelIt(kpi.kpi_code, kpi.label)} · {kpi.score === null ? 'non calcolato' : kpi.score.toLocaleString('it-IT')}</summary>
                                    <pre>{JSON.stringify(kpi, null, 2)}</pre>
                                </details>
                            ))}
                        </div>
                    </details>
                </section>

                <section className="markov-diagnosis" aria-labelledby="markov-diagnosis-title">
                    <h3 id="markov-diagnosis-title">Perché questo stato richiede attenzione</h3>
                    <p>{diagnosis}</p>
                    {detail.snapshot?.notes.length ? (
                        <details className="markov-inline-disclosure">
                            <summary>Note complete dello snapshot ({detail.snapshot.notes.length})</summary>
                            <div className="markov-details-body"><ul>{detail.snapshot.notes.map((note, index) => <li key={`snapshot-note-${index}`}>{diagnosticTextIt(note)}</li>)}</ul></div>
                        </details>
                    ) : null}
                    {detail.diagnostics?.findings.length ? (
                        <details className="markov-inline-disclosure">
                            <summary>Diagnostica completa ({detail.diagnostics.findings.length} elementi)</summary>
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
                    <div><h2>La storia registrata</h2><p>Gli snapshot ripetuti sono conservati: un aggiornamento dello stesso stato non equivale a una nuova transizione.</p></div>
                    <span className="markov-badge is-neutral">{detail.transitions?.history_items.length || 0} snapshot · {detail.transitions?.items.length || 0} transizioni</span>
                </div>
                {detail.errors.transitions && renderError('Percorso e requisiti non disponibili', detail.errors.transitions, () => portfolio.selectedTenderId && void detail.load(portfolio.selectedTenderId))}
                <div className="markov-path-grid">
                    <section>
                        <h3>Cronologia degli snapshot</h3>
                        {detail.isLoading && !detail.transitions ? <div className="markov-skeleton">Caricamento della cronologia…</div> : <SnapshotTimeline history={detail.transitions?.history_items || []} />}
                    </section>
                    <section>
                        <h3>Transizioni esplicite</h3>
                        <TransitionList transitions={detail.transitions?.items || []} />
                    </section>
                </div>
                {detail.transitions && (
                    <details className="markov-inline-disclosure">
                        <summary>Riepilogo completo delle transizioni</summary>
                        <div className="markov-details-body">
                            <p>{transitionSummaryIt(detail.transitions)}</p>
                            <p><strong>Riepilogo originale del servizio:</strong> {detail.transitions.summary}</p>
                        </div>
                    </details>
                )}
                <section className="markov-requirement-section">
                    <div className="markov-section-heading compact">
                        <div><h2>Segnali dai requisiti</h2><p>I driver sono ordinati dal servizio per pressione sul percorso e priorità.</p></div>
                        <span className="markov-badge is-neutral">{detail.transitions?.requirement_items.length || 0} requisiti</span>
                    </div>
                    <RequirementsList transitions={detail.transitions} />
                </section>
            </section>

            <section className="markov-panel" id="markov-panel-model" role="tabpanel" aria-labelledby="markov-tab-model" hidden={activeTab !== 'model'}>
                <div className="markov-section-heading">
                    <div><h2>Come viene stimato il percorso</h2><p>La previsione dipende dalla copertura dei dati: quando il campione non basta, il servizio usa un motore di fallback e lo dichiara.</p></div>
                    <span className={`markov-badge ${markovActive ? 'is-green' : 'is-amber'}`}>{markovActive ? 'Markov attivo' : 'Markov non attivo per questa gara'}</span>
                </div>
                <div className="markov-model-stats">
                    <div><span>Transizioni nel campione</span><strong>{metadata?.markov_transition_samples ?? 'n/d'}</strong><small>minimo richiesto: 6</small></div>
                    <div><span>Uscite dalla fase attuale</span><strong>{currentSupport ?? 'n/d'}</strong><small>minimo richiesto: 2</small></div>
                    <div><span>Copertura degli stati</span><strong>{metadata?.markov_coverage_ratio === null || metadata?.markov_coverage_ratio === undefined ? 'n/d' : `${Math.round(metadata.markov_coverage_ratio * 100)}%`}</strong><small>quota degli stati con transizioni</small></div>
                    <div><span>Campioni di backtest</span><strong>{metadata?.markov_backtest_sample_count ?? 'n/d'}</strong><small>accuratezza: {formatPercent(metadata?.markov_backtest_submission_accuracy)}</small></div>
                </div>
                <p className="markov-theory-copy"><strong>In parole semplici.</strong> Il sistema raccoglie sequenze di fasi osservate in più gare. Per ogni fase confronta dove sono andate le gare simili; da queste frequenze costruisce una riga di probabilità. Le righe collegate stimano quanto spesso si raggiungono gli esiti, mentre gli indicatori KPI e la scadenza possono correggere il forecast.</p>
                <pre className="markov-formula">P(i → j) = peso delle transizioni i → j ÷ peso di tutte le uscite da i</pre>
                <p className="markov-theory-copy">Una transizione osservata pesa 1; una inferita 0,75; una ricostruita 0,55. La riga è normalizzata a 100%. Stati terminali: S11 (aggiudicata), S12 (persa), S13 (esclusa/ritirata/interrotta). La probabilità Markov si risolve iterativamente sulla matrice; la confidenza dipende anche da supporto, copertura, backtest, cronologia e quota di dati ricostruiti.</p>
                {metadata?.forecast_fallback_reason && (
                    <div className="markov-model-caveat is-caution">
                        <strong>Per questa gara il motore è {metadata.forecast_engine_active || 'di fallback'}.</strong>
                        <span> Motivo: {fallbackLabelIt(metadata.forecast_fallback_reason)}. Il servizio non ha fornito una matrice empirica per la fase corrente; gli archi mostrati qui sono quelli canonici, non probabilità osservate.</span>
                    </div>
                )}
                <div className="markov-process-ribbon" aria-label="Gruppi di fasi">
                    {[
                        { ids: 'S0–S1', title: 'Ingresso e decisione', description: 'documento · Go/No-Go', phase: ['S0', 'S1'] },
                        { ids: 'S2–S4', title: 'Pianificazione', description: 'piano · contributi · coordinamento', phase: ['S2', 'S3', 'S4'] },
                        { ids: 'S5–S7', title: 'Stesura e revisione', description: 'controllo · rilavorazione · bozza', phase: ['S5', 'S6', 'S7'] },
                        { ids: 'S8–S10', title: 'Conformità e invio', description: 'gate · invio · chiarimenti', phase: ['S8', 'S9', 'S10'] },
                        { ids: 'S11–S13', title: 'Esito', description: 'aggiudicata · persa · fermata', phase: ['S11', 'S12', 'S13'] },
                    ].map((group) => (
                        <div className={`markov-process-step ${currentState && group.phase.includes(currentState) ? 'is-current' : ''}`} key={group.ids}>
                            <span>{group.ids}</span><strong>{group.title}</strong><small>{group.description}</small>
                        </div>
                    ))}
                </div>

                <details className="markov-model-disclosure">
                    <summary>Mostra le definizioni di tutti i 14 stati</summary>
                    <div className="markov-details-body"><StateDefinitions /></div>
                </details>
                <details className="markov-model-disclosure">
                    <summary>Apri la matrice canonica: tutti gli archi e gli eventi</summary>
                    <div className="markov-details-body">
                        <p>Questa tabella descrive le transizioni ammesse dal grafo canonico. Le probabilità empiriche non sono esposte dall’API corrente, quindi non vengono dedotte dagli archi.</p>
                        <MarkovMatrix />
                    </div>
                </details>
                <details className="markov-model-disclosure" onToggle={(event) => setIsGraphExpanded(event.currentTarget.open)}>
                    <summary>Visualizza il grafo completo della macchina a stati</summary>
                    <div className="markov-details-body">
                        <div className="markov-graph-tools">
                            <p>Modalità analitica mostra l’intera macchina; modalità percorso mette in evidenza gli stati e i passaggi osservati per questa gara.</p>
                            <div className="markov-mode-switch" role="group" aria-label="Modalità del grafo">
                                <button type="button" aria-pressed={graphVisualMode === 'presentation'} onClick={() => setGraphVisualMode('presentation')}>Percorso della gara</button>
                                <button type="button" aria-pressed={graphVisualMode === 'analytical'} onClick={() => setGraphVisualMode('analytical')}>Grafo analitico</button>
                            </div>
                        </div>
                        <div className="markov-graph-legend" aria-label="Legenda del grafo">
                            <span><i className="legend-dot current" />Fase attuale</span>
                            <span><i className="legend-dot visited" />Fasi attraversate</span>
                            <span><i className="legend-dot latest" />Ultimo passaggio</span>
                            <span><i className="legend-dot won" />Aggiudicata</span>
                            <span><i className="legend-dot lost" />Persa</span>
                            <span><i className="legend-dot stopped" />Esclusa o interrotta</span>
                        </div>
                        <p className="markov-muted">Ogni collegamento rappresenta una coppia di stati distinta; gli eventi alternativi sullo stesso passaggio sono raggruppati. Tutti i codici sono disponibili nella matrice canonica.</p>
                        <div className="markov-graph-canvas">
                            {isGraphExpanded && activeTab === 'model'
                                ? <MarkovStateGraph currentState={currentState} transitions={detail.transitions} visualMode={graphVisualMode} />
                                : <p className="markov-muted">Apri questa sezione per caricare il grafo completo.</p>}
                        </div>
                    </div>
                </details>
                <details className="markov-model-disclosure">
                    <summary>Che cosa significa Markov e come vengono gestite le incertezze</summary>
                    <div className="markov-details-body">
                        <p>Il modello usa la fase corrente e le transizioni storiche; snapshot ripetuti nella stessa fase vengono compressi. S11, S12 e S13 sono stati assorbenti. La probabilità di raggiungere uno stato obiettivo si stima iterativamente sulla matrice, fino alla convergenza o al limite interno del motore.</p>
                        <p>La previsione Markov richiede almeno 6 transizioni complessive e almeno 2 uscite dalla fase corrente. In caso contrario, se la riga manca o il rollout non è attivo, il motore passa alle regole euristiche. La confidenza non è la probabilità di uno scenario: combina volume e supporto dei dati, copertura, backtest, KPI disponibili, cronologia e quota ricostruita.</p>
                        <div className="markov-model-caveat is-caution">
                            <strong>Nota di metodo da verificare.</strong>
                            <span> Nel motore attuale S12 (“persa”) è incluso tra gli stati obiettivo usati per calcolare “invio nei tempi”. Una gara persa non equivale necessariamente a una gara inviata nei tempi: il significato statistico va validato con il proprietario del modello.</span>
                        </div>
                    </div>
                </details>
                <details className="markov-model-disclosure">
                    <summary>Metadati completi di modello, forecast e snapshot</summary>
                    <div className="markov-details-body">
                        <h3>Metadati del motore</h3>
                        <TechnicalMetadata forecast={detail.forecast} snapshot={detail.snapshot} />
                        {detail.diagnostics && (
                            <>
                                <h3>Diagnostica KPI completa</h3>
                                <p>{diagnosisHeadline(detail.diagnostics)}</p>
                                <ul>{detail.diagnostics.findings.map((finding, index) => <li key={`model-finding-${index}`}>{diagnosticTextIt(finding)}</li>)}</ul>
                                <dl className="markov-fact-grid">
                                    <div><dt>Stato diagnostica</dt><dd>{detail.diagnostics.status}</dd></div>
                                    <div><dt>ID gara esterno</dt><dd>{detail.diagnostics.external_tender_id}</dd></div>
                                    <div><dt>Generata il</dt><dd>{formatDate(detail.diagnostics.generated_at)}</dd></div>
                                </dl>
                            </>
                        )}
                        {detail.forecast && (
                            <>
                                <h3>Riepilogo e confidenza forecast</h3>
                                <p>{forecastSummaryIt(detail.forecast)} · confidenza complessiva: {formatPercent(detail.forecast.overall_confidence)}</p>
                                {detail.forecast.rehearsal_summary && <pre>{JSON.stringify(detail.forecast.rehearsal_summary, null, 2)}</pre>}
                            </>
                        )}
                        <details className="markov-inline-disclosure">
                            <summary>Payload originali completi delle API (per audit)</summary>
                            <div className="markov-details-body">
                                <p>I payload originali conservano tutti i campi del servizio, inclusi codici e testi tecnici non tradotti nella sintesi.</p>
                                {detail.snapshot && <details><summary>Snapshot completo</summary><pre>{JSON.stringify(detail.snapshot, null, 2)}</pre></details>}
                                {detail.diagnostics && <details><summary>Diagnostica completa</summary><pre>{JSON.stringify(detail.diagnostics, null, 2)}</pre></details>}
                                {detail.transitions && <details><summary>Transizioni e requisiti completi</summary><pre>{JSON.stringify(detail.transitions, null, 2)}</pre></details>}
                                {detail.forecast && <details><summary>Previsione completa</summary><pre>{JSON.stringify(detail.forecast, null, 2)}</pre></details>}
                            </div>
                        </details>
                    </div>
                </details>
            </section>

            <footer className="markov-page-footer">
                Dati della gara selezionata provenienti dalle API KPI. Le probabilità sono del motore indicato; gli archi canonici non implicano frequenze osservate.
            </footer>
        </div>
    );
}
