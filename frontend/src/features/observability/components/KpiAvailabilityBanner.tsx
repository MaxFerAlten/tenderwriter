import { AlertTriangle, RefreshCcw } from 'lucide-react';

import { formatDateTime } from '../shared';

interface KpiAvailabilityBannerProps {
    degraded: boolean;
    unavailable: boolean;
    lastSnapshotAt: string | null;
    reason: string | null;
    retrying: boolean;
    onRetry: () => void;
}

export default function KpiAvailabilityBanner({
    degraded,
    unavailable,
    lastSnapshotAt,
    reason,
    retrying,
    onRetry,
}: KpiAvailabilityBannerProps) {
    if (!unavailable) {
        return null;
    }

    return (
        <div
            className="card"
            role="status"
            aria-live="polite"
            style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '1rem',
                border: '1px solid rgba(245, 158, 11, 0.45)',
                background: 'rgba(120, 53, 15, 0.16)',
                marginBottom: '1.5rem',
            }}
        >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem', minWidth: 0 }}>
                <AlertTriangle size={18} color="#fbbf24" aria-hidden="true" />
                <div>
                    <strong style={{ color: '#fde68a' }}>
                        {degraded ? 'Servizio KPI degradato' : 'Snapshot KPI non disponibile'}
                    </strong>
                    <p style={{ margin: '0.3rem 0 0', color: 'var(--text-secondary)' }}>
                        {lastSnapshotAt
                            ? `Mostro l’ultimo snapshot noto del ${formatDateTime(lastSnapshotAt)}.`
                            : 'Dato non disponibile: non equivale a zero e non è presente uno snapshot precedente.'}
                    </p>
                    {reason && (
                        <p style={{ margin: '0.25rem 0 0', color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                            Dettaglio: {reason}
                        </p>
                    )}
                </div>
            </div>
            <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={onRetry}
                disabled={retrying}
                aria-label={retrying ? 'Riprova caricamento KPI in corso' : 'Riprova caricamento KPI'}
            >
                <RefreshCcw size={14} aria-hidden="true" />
                {retrying ? 'Riprovo…' : 'Riprova'}
            </button>
        </div>
    );
}
