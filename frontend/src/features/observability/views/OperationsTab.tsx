import { lazy, Suspense } from 'react';
import { AlertTriangle, FileSearch, RefreshCcw } from 'lucide-react';
import { Link } from 'react-router-dom';

import type { KpiAnalysisJob, Tender } from '../../../api/client';
import { analysisJobColors, analysisJobLabel, formatGeneratedAt } from '../shared';

const OperationalWorkspacePanel = lazy(() => import('../../../components/observability/OperationalWorkspacePanel'));

interface OperationsTabProps {
    analysisJob: KpiAnalysisJob | null;
    tender: Tender | null;
    onRefresh: () => void;
    onRecompute: () => void;
    onHistoryBackfill: () => void;
    isRecomputing: boolean;
    isBackfilling: boolean;
}

export default function OperationsTab({
    analysisJob,
    tender,
    onRefresh,
    onRecompute,
    onHistoryBackfill,
    isRecomputing,
    isBackfilling,
}: OperationsTabProps) {
    const palette = analysisJobColors(analysisJob?.job_status);
    const status = analysisJobLabel(analysisJob?.job_status);

    return (
        <div className="observability-operations">
            <section className="observability-operations-summary" aria-labelledby="observability-operations-title">
                <div className="observability-section-heading">
                    <div>
                        <h2 id="observability-operations-title">Azioni e stato dei job</h2>
                        <p>Ricalcolo e ricostruzione della cronologia sono azioni distinte; il workspace è disponibile qui sotto.</p>
                    </div>
                    <span className="observability-health-badge" style={{ color: palette.accent, background: palette.soft }}>
                        {status}
                    </span>
                </div>
                <div className="observability-operation-actions">
                    <button
                        className="btn btn-primary"
                        type="button"
                        onClick={onRecompute}
                        disabled={isRecomputing}
                    >
                        <RefreshCcw size={15} aria-hidden="true" />
                        {isRecomputing && !isBackfilling ? 'Ricalcolo…' : 'Ricalcola KPI'}
                    </button>
                    <button
                        className="btn btn-secondary"
                        type="button"
                        onClick={onHistoryBackfill}
                        disabled={isBackfilling}
                    >
                        <FileSearch size={15} aria-hidden="true" />
                        {isBackfilling ? 'Ricostruzione…' : 'Ricostruisci cronologia'}
                    </button>
                    <button
                        className="btn btn-secondary"
                        type="button"
                        onClick={onRefresh}
                        disabled={isRecomputing}
                    >
                        <RefreshCcw size={15} aria-hidden="true" />
                        Aggiorna dati
                    </button>
                    {tender && (
                        <Link className="btn btn-secondary" to={`/observability-kpi/${tender.id}/operational-workspace`}>
                            Apri workspace completo
                        </Link>
                    )}
                </div>

                {analysisJob?.error_message && (
                    <p className="observability-operation-error" role="alert">
                        <AlertTriangle size={16} aria-hidden="true" />
                        {analysisJob.error_message}
                    </p>
                )}

                <details className="observability-inline-disclosure">
                    <summary>Dettagli ultimo job</summary>
                    {analysisJob ? (
                        <dl className="observability-job-details">
                            <div><dt>Identificativo</dt><dd>{analysisJob.job_id ?? 'Non disponibile'}</dd></div>
                            <div><dt>Tipo</dt><dd>{analysisJob.job_type?.replace(/_/g, ' ') || 'Non disponibile'}</dd></div>
                            <div><dt>Richiesto da</dt><dd>{analysisJob.requested_by || 'Non disponibile'}</dd></div>
                            <div><dt>Priorità</dt><dd>{analysisJob.priority || 'Non indicata'}</dd></div>
                            <div><dt>Motivo</dt><dd>{analysisJob.reason || 'Non specificato'}</dd></div>
                            <div><dt>Avviato</dt><dd>{formatGeneratedAt(analysisJob.started_at)}</dd></div>
                            <div><dt>Completato</dt><dd>{formatGeneratedAt(analysisJob.completed_at)}</dd></div>
                            <div><dt>Creato</dt><dd>{formatGeneratedAt(analysisJob.created_at)}</dd></div>
                            <div><dt>Aggiornato</dt><dd>{formatGeneratedAt(analysisJob.updated_at)}</dd></div>
                            <div><dt>Ultimo snapshot</dt><dd>{formatGeneratedAt(analysisJob.latest_snapshot_generated_at)}</dd></div>
                        </dl>
                    ) : (
                        <p className="observability-empty">Non ci sono job registrati per questa gara.</p>
                    )}
                </details>
            </section>

            <details className="observability-disclosure">
                <summary>Workspace operativo {tender ? `· ${tender.title}` : ''}</summary>
                <div className="observability-disclosure-body">
                    <Suspense fallback={<p className="observability-empty">Caricamento workspace…</p>}>
                        <OperationalWorkspacePanel tender={tender} onDataChanged={onRefresh} />
                    </Suspense>
                </div>
            </details>
        </div>
    );
}
