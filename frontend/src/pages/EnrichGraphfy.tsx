import { useEffect, useMemo, useState } from 'react';
import {
    AlertCircle,
    CheckCircle,
    FileJson,
    Loader2,
    Network,
    Play,
    RefreshCw,
    Search,
} from 'lucide-react';

import {
    graphfyEnrichmentApi,
    type GraphfyDocumentListResponse,
    type GraphfyDocumentRow,
} from '../api/client';

const ACTIVE_STATUSES = new Set([
    'queued',
    'preparing_corpus',
    'running_graphfy',
    'uploading_minio',
    'importing_neo4j',
]);

function statusLabel(value: string | null | undefined): string {
    return (value || 'not_started').replace(/_/g, ' ');
}

function statusColor(value: string | null | undefined): string {
    switch (value) {
        case 'completed':
            return '#10b981';
        case 'failed':
            return '#ef4444';
        case 'queued':
        case 'preparing_corpus':
        case 'running_graphfy':
        case 'uploading_minio':
        case 'importing_neo4j':
        case 'processing':
            return '#3b82f6';
        default:
            return '#64748b';
    }
}

export function hasActiveGraphfyRun(row: GraphfyDocumentRow): boolean {
    return Boolean(row.latest_run && ACTIVE_STATUSES.has(row.latest_run.status));
}

export function getGraphfyActionState(row: GraphfyDocumentRow, featureEnabled: boolean) {
    if (!featureEnabled) {
        return {
            disabled: true,
            label: 'Disabilitato',
            reason: 'Graphfy enrichment is disabled by configuration.',
        };
    }
    if (hasActiveGraphfyRun(row)) {
        return {
            disabled: true,
            label: `${Math.round(row.latest_run?.progress || 0)}%`,
            reason: statusLabel(row.latest_run?.stage),
        };
    }
    if (row.ingestion_status !== 'completed') {
        return {
            disabled: true,
            label: 'In attesa',
            reason: row.blocked_reason || 'Normal ingestion must be completed before Graphfy enrichment.',
        };
    }
    if (!row.can_start) {
        return {
            disabled: true,
            label: 'Bloccato',
            reason: row.blocked_reason || 'Graphfy enrichment cannot be started.',
        };
    }
    return {
        disabled: false,
        label: 'Avvia enrich',
        reason: null,
    };
}

function StatusChip({ value }: { value: string | null | undefined }) {
    return (
        <span
            style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                color: statusColor(value),
                fontWeight: 600,
                fontSize: '0.85rem',
                textTransform: 'capitalize',
            }}
        >
            {value === 'completed' ? <CheckCircle size={14} /> : null}
            {value === 'failed' ? <AlertCircle size={14} /> : null}
            {statusLabel(value)}
        </span>
    );
}

function ProgressBar({ progress }: { progress: number }) {
    const clamped = Math.max(0, Math.min(100, progress || 0));
    return (
        <div style={{ minWidth: 140 }}>
            <div
                style={{
                    height: 6,
                    borderRadius: 3,
                    background: 'var(--bg-input)',
                    overflow: 'hidden',
                }}
            >
                <div style={{ width: `${clamped}%`, height: '100%', background: '#3b82f6' }} />
            </div>
            <div style={{ marginTop: 4, fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                {Math.round(clamped)}%
            </div>
        </div>
    );
}

export function EnrichGraphfyTable({
    rows,
    featureEnabled,
    startingDocumentId,
    onStart,
}: {
    rows: GraphfyDocumentRow[];
    featureEnabled: boolean;
    startingDocumentId: number | null;
    onStart: (documentId: number) => void;
}) {
    return (
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 980 }}>
                <thead>
                    <tr style={{ color: 'var(--text-secondary)', fontSize: '0.82rem' }}>
                        <th style={{ padding: '1rem', textAlign: 'left' }}>Documento</th>
                        <th style={{ textAlign: 'left' }}>Tender</th>
                        <th style={{ textAlign: 'left' }}>Ingestion</th>
                        <th style={{ textAlign: 'left' }}>Graphfy enrich</th>
                        <th style={{ textAlign: 'left' }}>Ultimo JSON</th>
                        <th style={{ textAlign: 'left' }}>Relazioni Neo4j</th>
                        <th style={{ textAlign: 'right', paddingRight: '1rem' }}>Azione</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.length === 0 ? (
                        <tr>
                            <td
                                colSpan={7}
                                style={{
                                    padding: '3rem',
                                    textAlign: 'center',
                                    color: 'var(--text-muted)',
                                }}
                            >
                                Nessun documento disponibile.
                            </td>
                        </tr>
                    ) : rows.map((row) => {
                        const action = getGraphfyActionState(row, featureEnabled);
                        const run = row.latest_run;
                        return (
                            <tr
                                key={row.document_id}
                                style={{ borderTop: '1px solid var(--border-default)' }}
                            >
                                <td style={{ padding: '1rem', fontWeight: 600 }}>{row.filename}</td>
                                <td>{row.tender_title || `Tender #${row.tender_id}`}</td>
                                <td>
                                    <StatusChip value={row.ingestion_status} />
                                    <ProgressBar progress={row.ingestion_progress} />
                                </td>
                                <td>
                                    <StatusChip value={run?.status || 'not_started'} />
                                    {run && hasActiveGraphfyRun(row) ? (
                                        <ProgressBar progress={run.progress} />
                                    ) : null}
                                    {run?.error_message ? (
                                        <div
                                            style={{
                                                marginTop: 4,
                                                color: '#ef4444',
                                                fontSize: '0.8rem',
                                                maxWidth: 280,
                                                overflowWrap: 'anywhere',
                                            }}
                                        >
                                            {run.error_message}
                                        </div>
                                    ) : null}
                                </td>
                                <td
                                    style={{
                                        maxWidth: 260,
                                        color: 'var(--text-secondary)',
                                        fontSize: '0.85rem',
                                    }}
                                >
                                    {run?.minio_object_name ? (
                                        <span title={run.minio_object_name}>
                                            <FileJson
                                                size={14}
                                                style={{ verticalAlign: 'text-bottom', marginRight: 4 }}
                                            />
                                            graph.json
                                        </span>
                                    ) : '-'}
                                </td>
                                <td>{run?.relations_imported ?? '-'}</td>
                                <td style={{ textAlign: 'right', paddingRight: '1rem' }}>
                                    <button
                                        className={`btn btn-sm ${action.disabled ? 'btn-secondary' : 'btn-primary'}`}
                                        disabled={action.disabled || startingDocumentId === row.document_id}
                                        title={action.reason || undefined}
                                        onClick={() => onStart(row.document_id)}
                                    >
                                        {startingDocumentId === row.document_id ? (
                                            <Loader2 size={16} className="spin" />
                                        ) : (
                                            <Play size={16} />
                                        )}
                                        {action.label}
                                    </button>
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}

export default function EnrichGraphfy() {
    const [data, setData] = useState<GraphfyDocumentListResponse>({
        feature_enabled: false,
        items: [],
    });
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [query, setQuery] = useState('');
    const [startingDocumentId, setStartingDocumentId] = useState<number | null>(null);
    const [toggling, setToggling] = useState(false);

    const loadData = async (isRefresh = false) => {
        try {
            setError(null);
            if (isRefresh) setRefreshing(true);
            else setLoading(true);
            setData(await graphfyEnrichmentApi.listDocuments());
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Unable to load Graphfy enrichment rows.');
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    };

    useEffect(() => {
        void loadData();
    }, []);

    const hasActiveRun = data.items.some(hasActiveGraphfyRun);
    useEffect(() => {
        if (!hasActiveRun) return undefined;
        const interval = window.setInterval(() => {
            void loadData(true);
        }, 2500);
        return () => window.clearInterval(interval);
    }, [hasActiveRun]);

    const filteredRows = useMemo(() => {
        const needle = query.trim().toLowerCase();
        if (!needle) return data.items;
        return data.items.filter((row) =>
            row.filename.toLowerCase().includes(needle)
            || (row.tender_title || '').toLowerCase().includes(needle)
        );
    }, [data.items, query]);

    const startRun = async (documentId: number) => {
        try {
            setStartingDocumentId(documentId);
            setError(null);
            await graphfyEnrichmentApi.startRun(documentId);
            await loadData(true);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Unable to start Graphfy enrichment.');
        } finally {
            setStartingDocumentId(null);
        }
    };

    const toggleFeature = async () => {
        try {
            setToggling(true);
            setError(null);
            await graphfyEnrichmentApi.setFeatureEnabled(!data.feature_enabled);
            await loadData(true);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Unable to toggle Graphfy enrichment.');
        } finally {
            setToggling(false);
        }
    };

    return (
        <div className="animate-in" style={{ paddingBottom: '2rem' }}>
            <div className="page-header">
                <div>
                    <h1 className="page-title">Graphfy Enrich</h1>
                    <p className="page-subtitle">Document Graphfy runs and Neo4j import state</p>
                </div>
                <div style={{ display: 'flex', gap: '0.6rem' }}>
                    <button
                        className={`btn ${data.feature_enabled ? 'btn-secondary' : 'btn-primary'}`}
                        onClick={toggleFeature}
                        disabled={toggling}
                        title={
                            data.feature_enabled
                                ? 'Disabilita Graphfy enrichment'
                                : 'Abilita Graphfy enrichment'
                        }
                    >
                        {toggling ? <Loader2 size={18} className="spin" /> : <Network size={18} />}
                        {data.feature_enabled ? 'Disabilita Graphfy' : 'Abilita Graphfy'}
                    </button>
                    <button className="btn btn-secondary" onClick={() => loadData(true)} disabled={refreshing}>
                        <RefreshCw size={18} className={refreshing ? 'spin' : ''} />
                        Refresh
                    </button>
                </div>
            </div>

            {!loading && !data.feature_enabled ? (
                <div
                    className="card"
                    style={{
                        marginBottom: '1rem',
                        color: '#f59e0b',
                        display: 'flex',
                        gap: '0.75rem',
                        alignItems: 'center',
                    }}
                >
                    <Network size={18} />
                    Graphfy enrichment is disabled by configuration. Usa «Abilita Graphfy» per attivarlo.
                </div>
            ) : null}

            {error ? (
                <div
                    className="card"
                    style={{
                        marginBottom: '1rem',
                        color: '#ef4444',
                        display: 'flex',
                        gap: '0.75rem',
                        alignItems: 'center',
                    }}
                >
                    <AlertCircle size={18} />
                    {error}
                </div>
            ) : null}

            <div
                className="card"
                style={{
                    marginBottom: '1rem',
                    display: 'flex',
                    gap: '1rem',
                    alignItems: 'center',
                }}
            >
                <div style={{ position: 'relative', flex: 1 }}>
                    <Search
                        size={18}
                        style={{
                            position: 'absolute',
                            left: 12,
                            top: '50%',
                            transform: 'translateY(-50%)',
                            color: 'var(--text-muted)',
                        }}
                    />
                    <input
                        className="input"
                        style={{ width: '100%', paddingLeft: '2.5rem' }}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder="Filtra per documento o tender..."
                    />
                </div>
            </div>

            {loading ? (
                <div
                    className="card"
                    style={{
                        minHeight: 220,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--text-muted)',
                    }}
                >
                    <Loader2 className="spin" />
                </div>
            ) : (
                <EnrichGraphfyTable
                    rows={filteredRows}
                    featureEnabled={data.feature_enabled}
                    startingDocumentId={startingDocumentId}
                    onStart={startRun}
                />
            )}
        </div>
    );
}
