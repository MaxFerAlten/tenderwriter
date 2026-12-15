import { RefreshCcw } from 'lucide-react';

import type {
    KpiBottleneckItem,
    KpiPortfolioIntelligence,
    KpiPortfolioOverview,
    Tender,
} from '../../../api/client';
import { healthColors, phaseLabel } from '../shared';
import PortfolioStatsGrid from './PortfolioStatsGrid';

interface PortfolioTabProps {
    tenders: Tender[];
    overview: KpiPortfolioOverview | null;
    overviewAvailable: boolean;
    bottlenecks: KpiBottleneckItem[];
    bottlenecksAvailable: boolean;
    portfolioIntelligence: KpiPortfolioIntelligence | null;
    watchlistAvailable: boolean;
    selectedTenderId: number | null;
    redCount: number;
    amberCount: number;
    onSelectTender: (tenderId: number) => void;
    onResync: () => void;
    isResyncing: boolean;
    watchlistCount: number;
}

function signalToneForSeverity(severity: string): string {
    switch (severity.toLowerCase()) {
        case 'critical':
        case 'high':
            return 'red';
        case 'medium':
            return 'amber';
        default:
            return 'unknown';
    }
}

export default function PortfolioTab({
    tenders,
    overview,
    overviewAvailable,
    bottlenecks,
    bottlenecksAvailable,
    portfolioIntelligence,
    watchlistAvailable,
    selectedTenderId,
    redCount,
    amberCount,
    onSelectTender,
    onResync,
    isResyncing,
    watchlistCount,
}: PortfolioTabProps) {
    return (
        <div className="observability-portfolio">
            <header className="observability-section-heading">
                <div>
                    <h2>Tender portfolio</h2>
                    <p>Select a tender or review the aggregated portfolio signals.</p>
                </div>
                <button
                    className="btn btn-secondary btn-sm"
                    type="button"
                    onClick={onResync}
                    disabled={isResyncing}
                >
                    <RefreshCcw size={14} aria-hidden="true" />
                    {isResyncing ? 'Synchronizing…' : 'Sync tenders'}
                </button>
            </header>

            <PortfolioStatsGrid
                overview={overview}
                redCount={redCount}
                amberCount={amberCount}
                watchlistCount={watchlistCount}
                overviewAvailable={overviewAvailable}
                bottlenecksAvailable={bottlenecksAvailable}
                watchlistAvailable={watchlistAvailable}
            />

            <section className="observability-portfolio-section" aria-labelledby="observability-tender-list-title">
                <div className="observability-section-heading compact">
                    <div>
                        <h3 id="observability-tender-list-title">Monitored tenders</h3>
                        <p>{tenders.length} tenders available in the portfolio.</p>
                    </div>
                </div>
                {tenders.length === 0 ? (
                    <p className="observability-empty">No synchronized tenders.</p>
                ) : (
                    <div className="observability-tender-list">
                        {tenders.map((tender) => {
                            const selected = tender.id === selectedTenderId;
                            const tone = healthColors(
                                bottlenecks.find((item) => item.external_tender_id === String(tender.id))?.health || 'unknown',
                            );
                            return (
                                <button
                                    className={`observability-tender-row${selected ? ' is-selected' : ''}`}
                                    key={tender.id}
                                    type="button"
                                    aria-current={selected ? 'true' : undefined}
                                    onClick={() => onSelectTender(tender.id)}
                                >
                                    <span className="observability-tender-row-copy">
                                        <strong>{tender.title}</strong>
                                        <span>{tender.client || 'Client not specified'}</span>
                                        <span>{tender.status.replace(/_/g, ' ')} · Deadline {tender.deadline ? new Date(tender.deadline).toLocaleDateString() : 'unavailable'}</span>
                                    </span>
                                    <span className="observability-health-badge" style={{ color: tone.accent, background: tone.soft }}>
                                        {bottlenecks.find((item) => item.external_tender_id === String(tender.id))?.health || 'unavailable'}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                )}
            </section>

            <details className="observability-disclosure">
                <summary>Risks, phases and watchlist</summary>
                {!portfolioIntelligence && bottlenecks.length === 0 ? (
                    <p className="observability-empty">Aggregated signals are unavailable.</p>
                ) : (
                    <div className="observability-portfolio-signals">
                        <section>
                            <h3>Bottlenecks</h3>
                            {!bottlenecksAvailable ? (
                                <p className="observability-empty">Data unavailable.</p>
                            ) : bottlenecks.length === 0 ? (
                                <p className="observability-empty">No bottlenecks detected.</p>
                            ) : (
                                <ul>
                                    {bottlenecks.map((item) => (
                                        <li key={`${item.external_tender_id}-${item.bottleneck_type}`}>
                                            <strong>{item.bottleneck_type.replace(/_/g, ' ')}</strong>
                                            <span>{item.summary}</span>
                                            <small>{item.health} · {item.severity || 'severity unavailable'}</small>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </section>

                        <section>
                            <h3>Recurring phases and risks</h3>
                            {portfolioIntelligence?.phase_hotspots.length ? (
                                <ul>
                                    {portfolioIntelligence.phase_hotspots.map((item) => (
                                        <li key={`phase-${item.phase}`}>
                                            <strong>{phaseLabel(item.phase)} · {item.count}</strong>
                                            <span>{item.summary}</span>
                                        </li>
                                    ))}
                                </ul>
                            ) : <p className="observability-empty">No phase hotspots available.</p>}
                            {portfolioIntelligence?.risk_hotspots.length ? (
                                <ul>
                                    {portfolioIntelligence.risk_hotspots.map((item) => {
                                        const tone = healthColors(signalToneForSeverity(item.severity));
                                        return (
                                            <li key={`risk-${item.code}`}>
                                                <strong style={{ color: tone.accent }}>{item.code} · {item.count}</strong>
                                                <span>{item.summary}</span>
                                                <small>Severity: {item.severity}</small>
                                            </li>
                                        );
                                    })}
                                </ul>
                            ) : null}
                        </section>

                        <section>
                            <h3>Administrative watchlist</h3>
                            {!watchlistAvailable ? (
                                <p className="observability-empty">Data unavailable.</p>
                            ) : portfolioIntelligence?.watchlist.length ? (
                                <ul>
                                    {portfolioIntelligence.watchlist.map((item) => (
                                        <li key={`watch-${item.external_tender_id}`}>
                                            <strong>{item.title} · {item.health}</strong>
                                            <span>{phaseLabel(item.analytical_phase)} · {item.summary}</span>
                                            <small>Tender #{item.external_tender_id}</small>
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="observability-empty">The watchlist is empty.</p>
                            )}
                        </section>

                        {overviewAvailable && overview && (
                            <details className="observability-inline-disclosure">
                                <summary>Health, phase and outcome distribution</summary>
                                <dl className="observability-distribution">
                                    <div><dt>Health</dt><dd>{JSON.stringify(overview.tenders_by_health)}</dd></div>
                                    <div><dt>Analytical phases</dt><dd>{JSON.stringify(overview.analytical_phases)}</dd></div>
                                    <div><dt>Critical tenders</dt><dd>{overview.critical_tenders.length ? overview.critical_tenders.join(', ') : 'None'}</dd></div>
                                    <div><dt>Outcomes</dt><dd>{JSON.stringify(portfolioIntelligence?.outcome_trends || {})}</dd></div>
                                </dl>
                            </details>
                        )}
                        {portfolioIntelligence?.notes.length ? (
                            <details className="observability-inline-disclosure">
                                <summary>Portfolio notes ({portfolioIntelligence.notes.length})</summary>
                                <ul>{portfolioIntelligence.notes.map((note, index) => <li key={`note-${index}`}>{note}</li>)}</ul>
                            </details>
                        ) : null}
                    </div>
                )}
            </details>
        </div>
    );
}
