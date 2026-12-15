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
                        <h2 id="observability-operations-title">Actions and job status</h2>
                        <p>Recompute and history rebuild are separate actions; the workspace is available below.</p>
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
                        {isRecomputing && !isBackfilling ? 'Recomputing…' : 'Recompute KPI'}
                    </button>
                    <button
                        className="btn btn-secondary"
                        type="button"
                        onClick={onHistoryBackfill}
                        disabled={isBackfilling}
                    >
                        <FileSearch size={15} aria-hidden="true" />
                        {isBackfilling ? 'Rebuilding…' : 'Rebuild history'}
                    </button>
                    <button
                        className="btn btn-secondary"
                        type="button"
                        onClick={onRefresh}
                        disabled={isRecomputing}
                    >
                        <RefreshCcw size={15} aria-hidden="true" />
                        Refresh data
                    </button>
                    {tender && (
                        <Link className="btn btn-secondary" to={`/observability-kpi/${tender.id}/operational-workspace`}>
                            Open full workspace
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
                    <summary>Latest job details</summary>
                    {analysisJob ? (
                        <dl className="observability-job-details">
                            <div><dt>Identifier</dt><dd>{analysisJob.job_id ?? 'Unavailable'}</dd></div>
                            <div><dt>Type</dt><dd>{analysisJob.job_type?.replace(/_/g, ' ') || 'Unavailable'}</dd></div>
                            <div><dt>Requested by</dt><dd>{analysisJob.requested_by || 'Unavailable'}</dd></div>
                            <div><dt>Priority</dt><dd>{analysisJob.priority || 'Not set'}</dd></div>
                            <div><dt>Reason</dt><dd>{analysisJob.reason || 'Not specified'}</dd></div>
                            <div><dt>Started</dt><dd>{formatGeneratedAt(analysisJob.started_at)}</dd></div>
                            <div><dt>Completed</dt><dd>{formatGeneratedAt(analysisJob.completed_at)}</dd></div>
                            <div><dt>Created</dt><dd>{formatGeneratedAt(analysisJob.created_at)}</dd></div>
                            <div><dt>Updated</dt><dd>{formatGeneratedAt(analysisJob.updated_at)}</dd></div>
                            <div><dt>Latest snapshot</dt><dd>{formatGeneratedAt(analysisJob.latest_snapshot_generated_at)}</dd></div>
                        </dl>
                    ) : (
                        <p className="observability-empty">No jobs recorded for this tender.</p>
                    )}
                </details>
            </section>

            <details className="observability-disclosure">
                <summary>Operational workspace {tender ? `· ${tender.title}` : ''}</summary>
                <div className="observability-disclosure-body">
                    <Suspense fallback={<p className="observability-empty">Loading workspace…</p>}>
                        <OperationalWorkspacePanel tender={tender} onDataChanged={onRefresh} />
                    </Suspense>
                </div>
            </details>
        </div>
    );
}
