import { useEffect } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, RefreshCcw } from 'lucide-react';

import type { Tender } from '../api/client';
import { useAuth } from '../contexts/AuthContext';
import KpiAvailabilityBanner from '../features/observability/components/KpiAvailabilityBanner';
import { useObservabilityPortfolio } from '../features/observability/hooks/useObservabilityPortfolio';
import { useObservabilityTenderDetail } from '../features/observability/hooks/useObservabilityTenderDetail';
import { ObservabilitySections } from '../features/observability/views';
import {
    buildObservabilityPath,
    findBottleneckByTenderId,
    isKpiPayloadUnavailable,
    normalizeObservabilitySection,
    riskCount,
    type ObservabilitySection,
} from '../features/observability/shared';

export default function ObservabilityKPI() {
    const { user } = useAuth();
    const location = useLocation();
    const navigate = useNavigate();
    const params = useParams<'tenderId' | 'section'>();
    const portfolio = useObservabilityPortfolio();
    const detail = useObservabilityTenderDetail({
        selectedTenderId: portfolio.selectedTenderId,
        cacheScope: user?.id ?? null,
        onPortfolioRefresh: () => portfolio.loadPortfolio(true),
    });

    const routeTenderId = params.tenderId ? Number.parseInt(params.tenderId, 10) : null;
    const hasValidRouteTenderId = routeTenderId !== null && !Number.isNaN(routeTenderId);
    const routeSection = normalizeObservabilitySection(params.section);
    const activeSection: ObservabilitySection = routeSection || 'overview';
    const selectedTender: Tender | null = portfolio.tenders.find((item) => item.id === portfolio.selectedTenderId) || null;
    const selectedBottleneck = findBottleneckByTenderId(portfolio.bottlenecks, portfolio.selectedTenderId);
    const selectedHealth = detail.snapshot?.health || selectedBottleneck?.health || 'unknown';
    const redCount = riskCount(portfolio.bottlenecks, 'red');
    const amberCount = riskCount(portfolio.bottlenecks, 'amber');
    const watchlistCount = portfolio.portfolioIntelligence?.watchlist.length ?? 0;
    const pageError = detail.error || portfolio.error;
    const kpiUnavailable = portfolio.isKpiUnavailable
        || detail.isKpiUnavailable
        || detail.isSnapshotUnavailable
        || detail.isSnapshotStale;
    const kpiDegraded = portfolio.isKpiDegraded || detail.isKpiDegraded;
    const lastSnapshotAt = detail.snapshot?.generated_at
        || detail.analysisJob?.latest_snapshot_generated_at
        || null;
    const retrying = portfolio.isRefreshing || detail.isDetailLoading;
    const overviewAvailable = !isKpiPayloadUnavailable(portfolio.overview);
    const watchlistAvailable = Boolean(
        portfolio.portfolioIntelligence
        && !isKpiPayloadUnavailable(portfolio.portfolioIntelligence),
    );

    useEffect(() => {
        if (params.tenderId && !hasValidRouteTenderId) {
            navigate('/observability-kpi', { replace: true });
        }
    }, [hasValidRouteTenderId, navigate, params.tenderId]);

    useEffect(() => {
        if (!params.section || !hasValidRouteTenderId) {
            return;
        }
        if (!routeSection) {
            navigate(buildObservabilityPath(routeTenderId), { replace: true });
            return;
        }
        const canonicalPath = buildObservabilityPath(routeTenderId, routeSection);
        if (location.pathname !== canonicalPath) {
            navigate(canonicalPath, { replace: true });
        }
    }, [hasValidRouteTenderId, location.pathname, navigate, params.section, routeSection, routeTenderId]);

    useEffect(() => {
        if (!hasValidRouteTenderId || portfolio.tenders.length === 0) {
            return;
        }

        const routeTenderExists = portfolio.tenders.some((item) => item.id === routeTenderId);
        if (!routeTenderExists) {
            const fallbackTenderId = portfolio.selectedTenderId ?? portfolio.tenders[0]?.id ?? null;
            navigate(buildObservabilityPath(fallbackTenderId, activeSection), { replace: true });
            return;
        }

        if (portfolio.selectedTenderId !== routeTenderId) {
            portfolio.setSelectedTenderId(routeTenderId);
        }
    }, [
        activeSection,
        hasValidRouteTenderId,
        navigate,
        portfolio.selectedTenderId,
        portfolio.setSelectedTenderId,
        portfolio.tenders,
        routeTenderId,
    ]);

    const handleRefresh = async () => {
        const tenderId = await portfolio.loadPortfolio(true);
        const tenderIdToRefresh = tenderId ?? portfolio.selectedTenderId;
        if (tenderIdToRefresh !== null) {
            await detail.loadTenderDetail(tenderIdToRefresh);
        }
    };

    const handlePortfolioResync = async () => {
        const tenderId = await portfolio.handlePortfolioResync();
        if (tenderId !== null) {
            await detail.loadTenderDetail(tenderId);
        }
    };

    const handleSectionChange = (section: ObservabilitySection) => {
        if (portfolio.selectedTenderId === null) {
            return;
        }
        const nextPath = buildObservabilityPath(portfolio.selectedTenderId, section);
        if (location.pathname !== nextPath) {
            navigate(nextPath);
        }
    };

    const handleTenderSelection = (tenderId: number, section = activeSection) => {
        portfolio.setSelectedTenderId(tenderId);
        const nextPath = buildObservabilityPath(tenderId, section);
        if (location.pathname !== nextPath) {
            navigate(nextPath);
        }
    };

    if (portfolio.isLoading) {
        return <div className="loading-spinner"><div className="spinner" /></div>;
    }

    return (
        <div className="animate-in observability-page">
            <header className="observability-page-header">
                <div className="observability-page-title">
                    <h1 className="page-title">Osservabilità gare</h1>
                    <p className="page-subtitle">Stato, indicatori e prossime azioni; i dettagli tecnici sono nelle sezioni di approfondimento.</p>
                </div>
                <div className="observability-page-controls">
                    <label className="observability-tender-picker">
                        <span>Gara selezionata</span>
                        <select
                            aria-label="Seleziona gara"
                            value={portfolio.selectedTenderId ?? ''}
                            onChange={(event) => {
                                const tenderId = Number.parseInt(event.target.value, 10);
                                if (!Number.isNaN(tenderId)) handleTenderSelection(tenderId);
                            }}
                        >
                            <option value="" disabled>
                                {portfolio.tenders.length === 0 ? 'Nessuna gara disponibile' : 'Scegli una gara'}
                            </option>
                            {portfolio.tenders.map((tender) => (
                                <option key={tender.id} value={tender.id}>
                                    {tender.title}
                                </option>
                            ))}
                        </select>
                    </label>
                    <button
                        className="btn btn-secondary btn-sm"
                        type="button"
                        onClick={() => void handleRefresh()}
                        disabled={retrying}
                    >
                        <RefreshCcw size={14} aria-hidden="true" />
                        {retrying ? 'Aggiornamento…' : 'Aggiorna'}
                    </button>
                </div>
            </header>

            {pageError && (
                <div className="observability-error" role="alert">
                    <AlertTriangle size={18} aria-hidden="true" />
                    <span>{pageError}</span>
                </div>
            )}

            <KpiAvailabilityBanner
                degraded={kpiDegraded}
                unavailable={kpiUnavailable}
                lastSnapshotAt={lastSnapshotAt}
                reason={detail.degradedReason || portfolio.degradedReason}
                retrying={retrying}
                onRetry={() => void handleRefresh()}
            />

            {portfolio.actionNotice && (
                <div className="observability-action-notice" role="status">{portfolio.actionNotice}</div>
            )}

            <ObservabilitySections
                snapshot={detail.snapshot}
                forecast={detail.forecast}
                diagnostics={detail.diagnostics}
                transitions={detail.transitions}
                analysisJob={detail.analysisJob}
                tender={selectedTender}
                tenderDetail={detail.tenderDetail}
                workspace={detail.workspace}
                selectedHealth={selectedHealth}
                bottlenecks={portfolio.bottlenecks}
                overview={portfolio.overview}
                portfolioIntelligence={portfolio.portfolioIntelligence}
                tenders={portfolio.tenders}
                selectedTenderId={portfolio.selectedTenderId}
                redCount={redCount}
                amberCount={amberCount}
                watchlistCount={watchlistCount}
                overviewAvailable={overviewAvailable}
                bottlenecksAvailable={portfolio.hasKnownBottlenecks}
                watchlistAvailable={watchlistAvailable}
                isPortfolioResyncing={portfolio.isPortfolioResyncing}
                isRecomputing={detail.isRecomputing}
                isBackfilling={detail.isRecomputing && detail.analysisJob?.job_type === 'history_backfill'}
                activeSection={activeSection}
                onSectionChange={handleSectionChange}
                onSelectTender={(tenderId) => handleTenderSelection(tenderId, 'overview')}
                onRefresh={() => void handleRefresh()}
                onRecompute={() => void detail.handleRecompute()}
                onHistoryBackfill={() => void detail.handleHistoryBackfill()}
                onPortfolioResync={() => void handlePortfolioResync()}
            />
        </div>
    );
}
