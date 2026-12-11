import type {
    KpiAnalysisJob,
    KpiDiagnostics,
    KpiForecast,
    KpiTenderSnapshot,
    Tender,
} from '../../../api/client';
import {
    analysisJobColors,
    analysisJobLabel,
    forecastFallbackLabel,
    forecastMethodLabel,
    forecastScenarioLabel,
    forecastSignalLabel,
    formatGeneratedAt,
    formatProbability,
    formatScoreValue,
    healthColors,
    isKpiPayloadUnavailable,
    phaseLabel,
} from '../shared';
import { actionCopyIt } from '../../../pages/markovStateProcessModel';

interface OverviewTabProps {
    snapshot: KpiTenderSnapshot | null;
    forecast: KpiForecast | null;
    diagnostics?: KpiDiagnostics | null;
    analysisJob: KpiAnalysisJob | null;
    tender: Tender | null;
    selectedHealth: string;
}

export default function OverviewTab({
    snapshot,
    forecast,
    analysisJob,
    tender,
    selectedHealth,
}: OverviewTabProps) {
    const healthPalette = healthColors(selectedHealth);
    const jobPalette = analysisJobColors(analysisJob?.job_status);
    const jobStatus = analysisJobLabel(analysisJob?.job_status);
    const forecastUnavailable = isKpiPayloadUnavailable(forecast);
    const forecastMetadata = forecast?.analysis_metadata;
    const leadingScenario = forecast?.scenarios
        .filter((scenario) => scenario.probability !== null)
        .sort((left, right) => (right.probability || 0) - (left.probability || 0))[0];
    const forecastName = forecastScenarioLabel(leadingScenario?.name)
        || (forecastUnavailable ? 'Dato non disponibile' : forecastSignalLabel(forecastMetadata?.forecast_signal_type));
    const forecastMethod = forecastUnavailable ? 'Metodo non disponibile' : forecastMethodLabel(forecastMetadata);
    const forecastFallback = forecastUnavailable
        ? null
        : forecastFallbackLabel(forecastMetadata?.forecast_fallback_reason);

    const keyIndicators = [
        {
            code: 'Q',
            title: 'Qualità complessiva',
            score: snapshot?.kpis.find((item) => item.kpi_code === 'Q') || null,
            meaning: 'Indice qualitativo della gara.',
        },
        {
            code: 'E',
            title: 'Efficienza operativa',
            score: snapshot?.kpis.find((item) => item.kpi_code === 'E') || null,
            meaning: 'Efficienza del processo di gara.',
        },
        {
            code: 'A1',
            title: 'Copertura requisiti',
            score: snapshot?.kpis.find((item) => item.kpi_code === 'A1') || null,
            meaning: 'Punteggio di copertura, non conteggio documenti.',
        },
    ];

    return (
        <div className="observability-overview">
            <section className="observability-summary" aria-labelledby="observability-summary-title">
                <div className="observability-summary-state">
                    <div className="observability-summary-heading">
                        <div>
                            <h2 id="observability-summary-title">{tender?.title || 'Seleziona una gara'}</h2>
                            <p>{tender?.client || 'Cliente non disponibile'}</p>
                        </div>
                        <span
                            className="observability-health-badge"
                            style={{ color: healthPalette.accent, background: healthPalette.soft }}
                        >
                            Salute {selectedHealth}
                        </span>
                    </div>
                    <dl className="observability-summary-facts">
                        <div><dt>Fase</dt><dd>{phaseLabel(snapshot?.analytical_phase || null)}</dd></div>
                        <div><dt>Stato gara</dt><dd>{tender?.status.replace(/_/g, ' ') || 'Non disponibile'}</dd></div>
                        <div><dt>Ultimo snapshot</dt><dd>{snapshot?.generated_at ? formatGeneratedAt(snapshot.generated_at) : 'Non generato'}</dd></div>
                        <div>
                            <dt>Ultimo job</dt>
                            <dd style={{ color: jobPalette.accent }}>{jobStatus}</dd>
                        </div>
                    </dl>
                </div>

                <aside className="observability-primary-action" aria-labelledby="observability-primary-action-title">
                    <h3 id="observability-primary-action-title">Azione consigliata</h3>
                    {forecastUnavailable ? (
                        <p>La raccomandazione non è disponibile finché il forecast non è aggiornato.</p>
                    ) : forecast?.next_best_actions[0] ? (
                        <>
                            <strong>
                                {actionCopyIt(
                                    forecast.next_best_actions[0].code,
                                    'title',
                                    forecast.next_best_actions[0].title,
                                )}
                            </strong>
                            <p>
                                {actionCopyIt(
                                    forecast.next_best_actions[0].code,
                                    'rationale',
                                    forecast.next_best_actions[0].rationale,
                                )}
                            </p>
                            <span>
                                {forecast.next_best_actions[0].priority === 'now'
                                    ? 'Priorità: adesso'
                                    : forecast.next_best_actions[0].priority === 'next'
                                        ? 'Priorità: successiva'
                                        : 'Priorità: da monitorare'}
                                {forecast.next_best_actions[0].expected_impact
                                    ? ` · Impatto: ${actionCopyIt(
                                        forecast.next_best_actions[0].code,
                                        'impact',
                                        forecast.next_best_actions[0].expected_impact,
                                    )}`
                                    : ''}
                            </span>
                        </>
                    ) : (
                        <p>Il motore non ha restituito un’azione specifica per questa gara.</p>
                    )}
                </aside>
            </section>

            <section className="observability-key-section" aria-labelledby="observability-key-title">
                <div className="observability-section-heading compact">
                    <div>
                        <h2 id="observability-key-title">Indicatori principali</h2>
                        <p>Valori KPI sulla scala 0–100; un dato mancante non equivale a zero.</p>
                    </div>
                </div>
                <div className="observability-key-metrics">
                    {keyIndicators.map(({ code, title, score, meaning }) => {
                        const value = score?.value;
                        const scoreHealth = score?.health || 'unknown';
                        const palette = healthColors(scoreHealth);
                        return (
                            <article className="observability-key-metric" key={code} data-health={scoreHealth}>
                                <h3>{title} <span>({code})</span></h3>
                                <strong data-testid={`summary-score-${code}`} style={{ color: palette.accent }}>
                                    {value === null || value === undefined ? '—' : `${formatScoreValue(value)} / 100`}
                                </strong>
                                <p>{meaning}</p>
                                <small>
                                    {value === null || value === undefined
                                        ? `Stato ${scoreHealth === 'unknown' ? 'sconosciuto' : scoreHealth} · dato non disponibile`
                                        : `Stato ${scoreHealth === 'unknown' ? 'sconosciuto' : scoreHealth}`}
                                </small>
                            </article>
                        );
                    })}

                    <article className="observability-key-metric observability-forecast-metric">
                        <h3>Previsione</h3>
                        <strong>{forecastName}</strong>
                        <p>{forecastMethod}</p>
                        <small>
                            {forecastUnavailable
                                ? 'Confidenza non disponibile'
                                : `Confidenza ${formatProbability(forecast?.overall_confidence)}`}
                            {forecastFallback ? ` · ${forecastFallback}` : ''}
                        </small>
                    </article>
                </div>
            </section>
        </div>
    );
}
