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
        || (forecastUnavailable ? 'Data unavailable' : forecastSignalLabel(forecastMetadata?.forecast_signal_type));
    const forecastMethod = forecastUnavailable ? 'Method unavailable' : forecastMethodLabel(forecastMetadata);
    const forecastFallback = forecastUnavailable
        ? null
        : forecastFallbackLabel(forecastMetadata?.forecast_fallback_reason);

    const keyIndicators = [
        {
            code: 'Q',
            title: 'Overall quality',
            score: snapshot?.kpis.find((item) => item.kpi_code === 'Q') || null,
            meaning: 'Qualitative index for the tender.',
        },
        {
            code: 'E',
            title: 'Operational efficiency',
            score: snapshot?.kpis.find((item) => item.kpi_code === 'E') || null,
            meaning: 'Efficiency of the tender process.',
        },
        {
            code: 'A1',
            title: 'Requirements coverage',
            score: snapshot?.kpis.find((item) => item.kpi_code === 'A1') || null,
            meaning: 'Coverage score, not a document count.',
        },
    ];

    return (
        <div className="observability-overview">
            <section className="observability-summary" aria-labelledby="observability-summary-title">
                <div className="observability-summary-state">
                    <div className="observability-summary-heading">
                        <div>
                            <h2 id="observability-summary-title">{tender?.title || 'Select a tender'}</h2>
                            <p>{tender?.client || 'Client unavailable'}</p>
                        </div>
                        <span
                            className="observability-health-badge"
                            style={{ color: healthPalette.accent, background: healthPalette.soft }}
                        >
                            Health {selectedHealth}
                        </span>
                    </div>
                    <dl className="observability-summary-facts">
                        <div><dt>Phase</dt><dd>{phaseLabel(snapshot?.analytical_phase || null)}</dd></div>
                        <div><dt>Tender status</dt><dd>{tender?.status.replace(/_/g, ' ') || 'Unavailable'}</dd></div>
                        <div><dt>Latest snapshot</dt><dd>{snapshot?.generated_at ? formatGeneratedAt(snapshot.generated_at) : 'Not generated'}</dd></div>
                        <div>
                            <dt>Latest job</dt>
                            <dd style={{ color: jobPalette.accent }}>{jobStatus}</dd>
                        </div>
                    </dl>
                </div>

                <aside className="observability-primary-action" aria-labelledby="observability-primary-action-title">
                    <h3 id="observability-primary-action-title">Recommended action</h3>
                    {forecastUnavailable ? (
                        <p>The recommendation is unavailable until the forecast is refreshed.</p>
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
                                    ? 'Priority: now'
                                    : forecast.next_best_actions[0].priority === 'next'
                                        ? 'Priority: next'
                                        : 'Priority: monitor'}
                                {forecast.next_best_actions[0].expected_impact
                                    ? ` · Impact: ${actionCopyIt(
                                        forecast.next_best_actions[0].code,
                                        'impact',
                                        forecast.next_best_actions[0].expected_impact,
                                    )}`
                                    : ''}
                            </span>
                        </>
                    ) : (
                        <p>The engine returned no specific action for this tender.</p>
                    )}
                </aside>
            </section>

            <section className="observability-key-section" aria-labelledby="observability-key-title">
                <div className="observability-section-heading compact">
                    <div>
                        <h2 id="observability-key-title">Key indicators</h2>
                        <p>KPI values on a 0–100 scale; a missing value does not mean zero.</p>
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
                                        ? `Status ${scoreHealth === 'unknown' ? 'unknown' : scoreHealth} · data unavailable`
                                        : `Status ${scoreHealth === 'unknown' ? 'unknown' : scoreHealth}`}
                                </small>
                            </article>
                        );
                    })}

                    <article className="observability-key-metric observability-forecast-metric">
                        <h3>Forecast</h3>
                        <strong>{forecastName}</strong>
                        <p>{forecastMethod}</p>
                        <small>
                            {forecastUnavailable
                                ? 'Confidence unavailable'
                                : `Confidence ${formatProbability(forecast?.overall_confidence)}`}
                            {forecastFallback ? ` · ${forecastFallback}` : ''}
                        </small>
                    </article>
                </div>
            </section>
        </div>
    );
}
