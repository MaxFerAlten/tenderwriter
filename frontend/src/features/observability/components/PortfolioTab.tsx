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
                    <h2>Portafoglio gare</h2>
                    <p>Seleziona una gara o consulta i segnali aggregati del portfolio.</p>
                </div>
                <button
                    className="btn btn-secondary btn-sm"
                    type="button"
                    onClick={onResync}
                    disabled={isResyncing}
                >
                    <RefreshCcw size={14} aria-hidden="true" />
                    {isResyncing ? 'Sincronizzazione…' : 'Sincronizza gare'}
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
                        <h3 id="observability-tender-list-title">Gare monitorate</h3>
                        <p>{tenders.length} gare disponibili nel portfolio.</p>
                    </div>
                </div>
                {tenders.length === 0 ? (
                    <p className="observability-empty">Non ci sono gare sincronizzate.</p>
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
                                        <span>{tender.client || 'Cliente non specificato'}</span>
                                        <span>{tender.status.replace(/_/g, ' ')} · Scadenza {tender.deadline ? new Date(tender.deadline).toLocaleDateString('it-IT') : 'non disponibile'}</span>
                                    </span>
                                    <span className="observability-health-badge" style={{ color: tone.accent, background: tone.soft }}>
                                        {bottlenecks.find((item) => item.external_tender_id === String(tender.id))?.health || 'non disponibile'}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                )}
            </section>

            <details className="observability-disclosure">
                <summary>Rischi, fasi e watchlist</summary>
                {!portfolioIntelligence && bottlenecks.length === 0 ? (
                    <p className="observability-empty">I segnali aggregati non sono disponibili.</p>
                ) : (
                    <div className="observability-portfolio-signals">
                        <section>
                            <h3>Colli di bottiglia</h3>
                            {!bottlenecksAvailable ? (
                                <p className="observability-empty">Dato non disponibile.</p>
                            ) : bottlenecks.length === 0 ? (
                                <p className="observability-empty">Nessun collo di bottiglia rilevato.</p>
                            ) : (
                                <ul>
                                    {bottlenecks.map((item) => (
                                        <li key={`${item.external_tender_id}-${item.bottleneck_type}`}>
                                            <strong>{item.bottleneck_type.replace(/_/g, ' ')}</strong>
                                            <span>{item.summary}</span>
                                            <small>{item.health} · {item.severity || 'gravità non disponibile'}</small>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </section>

                        <section>
                            <h3>Fasi e rischi ricorrenti</h3>
                            {portfolioIntelligence?.phase_hotspots.length ? (
                                <ul>
                                    {portfolioIntelligence.phase_hotspots.map((item) => (
                                        <li key={`phase-${item.phase}`}>
                                            <strong>{phaseLabel(item.phase)} · {item.count}</strong>
                                            <span>{item.summary}</span>
                                        </li>
                                    ))}
                                </ul>
                            ) : <p className="observability-empty">Nessun hotspot di fase disponibile.</p>}
                            {portfolioIntelligence?.risk_hotspots.length ? (
                                <ul>
                                    {portfolioIntelligence.risk_hotspots.map((item) => {
                                        const tone = healthColors(signalToneForSeverity(item.severity));
                                        return (
                                            <li key={`risk-${item.code}`}>
                                                <strong style={{ color: tone.accent }}>{item.code} · {item.count}</strong>
                                                <span>{item.summary}</span>
                                                <small>Gravità: {item.severity}</small>
                                            </li>
                                        );
                                    })}
                                </ul>
                            ) : null}
                        </section>

                        <section>
                            <h3>Watchlist amministrativa</h3>
                            {!watchlistAvailable ? (
                                <p className="observability-empty">Dato non disponibile.</p>
                            ) : portfolioIntelligence?.watchlist.length ? (
                                <ul>
                                    {portfolioIntelligence.watchlist.map((item) => (
                                        <li key={`watch-${item.external_tender_id}`}>
                                            <strong>{item.title} · {item.health}</strong>
                                            <span>{phaseLabel(item.analytical_phase)} · {item.summary}</span>
                                            <small>Gara #{item.external_tender_id}</small>
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="observability-empty">La watchlist è vuota.</p>
                            )}
                        </section>

                        {overviewAvailable && overview && (
                            <details className="observability-inline-disclosure">
                                <summary>Distribuzione salute, fasi ed esiti</summary>
                                <dl className="observability-distribution">
                                    <div><dt>Salute</dt><dd>{JSON.stringify(overview.tenders_by_health)}</dd></div>
                                    <div><dt>Fasi analitiche</dt><dd>{JSON.stringify(overview.analytical_phases)}</dd></div>
                                    <div><dt>Gare critiche</dt><dd>{overview.critical_tenders.length ? overview.critical_tenders.join(', ') : 'Nessuna'}</dd></div>
                                    <div><dt>Esiti</dt><dd>{JSON.stringify(portfolioIntelligence?.outcome_trends || {})}</dd></div>
                                </dl>
                            </details>
                        )}
                        {portfolioIntelligence?.notes.length ? (
                            <details className="observability-inline-disclosure">
                                <summary>Note del portfolio ({portfolioIntelligence.notes.length})</summary>
                                <ul>{portfolioIntelligence.notes.map((note, index) => <li key={`note-${index}`}>{note}</li>)}</ul>
                            </details>
                        ) : null}
                    </div>
                )}
            </details>
        </div>
    );
}
