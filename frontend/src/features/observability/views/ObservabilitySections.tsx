import { lazy, Suspense } from 'react';

import type {
    KpiAnalysisJob,
    KpiBottleneckItem,
    KpiDiagnostics,
    KpiForecast,
    KpiPortfolioIntelligence,
    KpiPortfolioOverview,
    KpiTenderSnapshot,
    KpiTransitions,
    OperationalWorkspace,
    Tender,
    TenderDetail,
} from '../../../api/client';
import PortfolioTab from '../components/PortfolioTab';
import type { ObservabilitySection } from '../shared/routes';
import KpiDetailTab from './KpiDetailTab';
import OperationsTab from './OperationsTab';
import OverviewTab from './OverviewTab';
import ForecastTab from './ForecastTab';

const ComplianceDrilldownPanel = lazy(() => import('../../../components/observability/ComplianceDrilldownPanel'));
const LifecycleControlPanel = lazy(() => import('../../../components/observability/LifecycleControlPanel'));
const TransitionTimelinePanel = lazy(() => import('../../../components/observability/TransitionTimelinePanel'));

interface ObservabilitySectionsProps {
    snapshot: KpiTenderSnapshot | null;
    forecast: KpiForecast | null;
    diagnostics: KpiDiagnostics | null;
    transitions: KpiTransitions | null;
    analysisJob: KpiAnalysisJob | null;
    tender: Tender | null;
    tenderDetail: TenderDetail | null;
    workspace: OperationalWorkspace | null;
    selectedHealth: string;
    bottlenecks: KpiBottleneckItem[];
    overview: KpiPortfolioOverview | null;
    portfolioIntelligence: KpiPortfolioIntelligence | null;
    tenders: Tender[];
    selectedTenderId: number | null;
    redCount: number;
    amberCount: number;
    watchlistCount: number;
    overviewAvailable: boolean;
    bottlenecksAvailable: boolean;
    watchlistAvailable: boolean;
    isPortfolioResyncing: boolean;
    isRecomputing: boolean;
    isBackfilling: boolean;
    activeSection: ObservabilitySection;
    onSectionChange: (section: ObservabilitySection) => void;
    onSelectTender: (tenderId: number) => void;
    onRefresh: () => void;
    onRecompute: () => void;
    onHistoryBackfill: () => void;
    onPortfolioResync: () => void;
}

const SECTIONS: { id: ObservabilitySection; label: string }[] = [
    { id: 'overview', label: 'In breve' },
    { id: 'analysis', label: 'Analisi' },
    { id: 'timeline', label: 'Percorso' },
    { id: 'operations', label: 'Operazioni' },
    { id: 'portfolio', label: 'Portafoglio' },
];

export default function ObservabilitySections({
    snapshot,
    forecast,
    diagnostics,
    transitions,
    analysisJob,
    tender,
    tenderDetail,
    workspace,
    selectedHealth,
    bottlenecks,
    overview,
    portfolioIntelligence,
    tenders,
    selectedTenderId,
    redCount,
    amberCount,
    watchlistCount,
    overviewAvailable,
    bottlenecksAvailable,
    watchlistAvailable,
    isPortfolioResyncing,
    isRecomputing,
    isBackfilling,
    activeSection,
    onSectionChange,
    onSelectTender,
    onRefresh,
    onRecompute,
    onHistoryBackfill,
    onPortfolioResync,
}: ObservabilitySectionsProps) {
    return (
        <div className="observability-sections">
            <nav className="observability-tabs" aria-label="Sezioni della gara">
                {SECTIONS.map((section) => (
                    <button
                        key={section.id}
                        type="button"
                        aria-current={activeSection === section.id ? 'page' : undefined}
                        onClick={() => onSectionChange(section.id)}
                    >
                        {section.label}
                    </button>
                ))}
            </nav>

            <section className="observability-section-panel" aria-label={SECTIONS.find((item) => item.id === activeSection)?.label}>
                {activeSection === 'overview' && (
                    <OverviewTab
                        snapshot={snapshot}
                        forecast={forecast}
                        analysisJob={analysisJob}
                        tender={tender}
                        selectedHealth={selectedHealth}
                    />
                )}

                {activeSection === 'analysis' && (
                    <div className="observability-analysis">
                        <KpiDetailTab
                            snapshot={snapshot}
                            analysisJob={analysisJob}
                            tender={tender}
                            selectedHealth={selectedHealth}
                        />
                        <details className="observability-disclosure">
                            <summary>Previsione e azioni raccomandate</summary>
                            <div className="observability-disclosure-body">
                                <ForecastTab forecast={forecast} analysisJob={analysisJob} tender={tender} />
                            </div>
                        </details>
                        <details className="observability-disclosure">
                            <summary>Conformità e requisiti</summary>
                            <div className="observability-disclosure-body">
                                <Suspense fallback={<p className="observability-empty">Caricamento requisiti…</p>}>
                                    <ComplianceDrilldownPanel
                                        tenderDetail={tenderDetail}
                                        workspace={workspace}
                                        analyticalPhase={snapshot?.analytical_phase || null}
                                    />
                                </Suspense>
                            </div>
                        </details>
                        <details className="observability-disclosure">
                            <summary>Diagnostica e metadati</summary>
                            <div className="observability-disclosure-body">
                                {diagnostics ? (
                                    <>
                                        <p>{diagnostics.summary}</p>
                                        {diagnostics.findings.length > 0
                                            ? <ul>{diagnostics.findings.map((finding, index) => <li key={`finding-${index}`}>{finding}</li>)}</ul>
                                            : <p className="observability-empty">Nessun riscontro diagnostico.</p>}
                                        <details className="observability-inline-disclosure">
                                            <summary>Metadati tecnici completi</summary>
                                            <pre>{JSON.stringify(diagnostics.analysis_metadata, null, 2)}</pre>
                                        </details>
                                        <details className="observability-inline-disclosure">
                                            <summary>Payload diagnostica completo (audit)</summary>
                                            <pre>{JSON.stringify(diagnostics, null, 2)}</pre>
                                        </details>
                                    </>
                                ) : <p className="observability-empty">Diagnostica non disponibile.</p>}
                                {forecast && (
                                    <details className="observability-inline-disclosure">
                                        <summary>Payload forecast completo (audit)</summary>
                                        <pre>{JSON.stringify(forecast, null, 2)}</pre>
                                    </details>
                                )}
                            </div>
                        </details>
                    </div>
                )}

                {activeSection === 'timeline' && (
                    <div className="observability-timeline">
                        <details className="observability-disclosure">
                            <summary>Controlli del ciclo di vita</summary>
                            <div className="observability-disclosure-body">
                                <Suspense fallback={<p className="observability-empty">Caricamento dei controlli…</p>}>
                                    <LifecycleControlPanel
                                        tender={tender}
                                        tenderDetail={tenderDetail}
                                        analyticalPhase={snapshot?.analytical_phase || null}
                                        onDataChanged={onRefresh}
                                    />
                                </Suspense>
                            </div>
                        </details>
                        <details className="observability-disclosure">
                            <summary>Cronologia e transizioni ({transitions?.history_items.length ?? 0} snapshot · {transitions?.items.length ?? 0} passaggi)</summary>
                            <div className="observability-disclosure-body">
                                <Suspense fallback={<p className="observability-empty">Caricamento del percorso…</p>}>
                                    <TransitionTimelinePanel transitions={transitions} />
                                </Suspense>
                                {transitions && (
                                    <details className="observability-inline-disclosure">
                                        <summary>Payload transizioni e requisiti (audit)</summary>
                                        <pre>{JSON.stringify(transitions, null, 2)}</pre>
                                    </details>
                                )}
                            </div>
                        </details>
                    </div>
                )}

                {activeSection === 'operations' && (
                    <OperationsTab
                        analysisJob={analysisJob}
                        tender={tender}
                        onRefresh={onRefresh}
                        onRecompute={onRecompute}
                        onHistoryBackfill={onHistoryBackfill}
                        isRecomputing={isRecomputing}
                        isBackfilling={isBackfilling}
                    />
                )}

                {activeSection === 'portfolio' && (
                    <PortfolioTab
                        tenders={tenders}
                        overview={overview}
                        overviewAvailable={overviewAvailable}
                        bottlenecks={bottlenecks}
                        bottlenecksAvailable={bottlenecksAvailable}
                        portfolioIntelligence={portfolioIntelligence}
                        watchlistAvailable={watchlistAvailable}
                        selectedTenderId={selectedTenderId}
                        redCount={redCount}
                        amberCount={amberCount}
                        watchlistCount={watchlistCount}
                        onSelectTender={onSelectTender}
                        onResync={onPortfolioResync}
                        isResyncing={isPortfolioResyncing}
                    />
                )}
            </section>
        </div>
    );
}
