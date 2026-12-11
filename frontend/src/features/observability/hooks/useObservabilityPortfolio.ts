import { useEffect, useRef, useState } from 'react';

import {
    kpiAdminApi,
    tenderApi,
    type KpiBottleneckItem,
    type KpiPortfolioIntelligence,
    type KpiPortfolioOverview,
    type Tender,
} from '../../../api/client';
import {
    isKpiPayloadDegraded,
    isKpiPayloadUnavailable,
    kpiPayloadReason,
    resolvePreferredTenderId,
} from '../shared';

export interface UseObservabilityPortfolioResult {
    overview: KpiPortfolioOverview | null;
    bottlenecks: KpiBottleneckItem[];
    portfolioIntelligence: KpiPortfolioIntelligence | null;
    tenders: Tender[];
    selectedTenderId: number | null;
    setSelectedTenderId: React.Dispatch<React.SetStateAction<number | null>>;
    isLoading: boolean;
    isRefreshing: boolean;
    isPortfolioResyncing: boolean;
    isKpiUnavailable: boolean;
    isKpiDegraded: boolean;
    hasKnownBottlenecks: boolean;
    degradedReason: string | null;
    error: string | null;
    actionNotice: string | null;
    loadPortfolio: (refresh?: boolean) => Promise<number | null>;
    handlePortfolioResync: () => Promise<number | null>;
}

export function useObservabilityPortfolio(): UseObservabilityPortfolioResult {
    const [overview, setOverview] = useState<KpiPortfolioOverview | null>(null);
    const [bottlenecks, setBottlenecks] = useState<KpiBottleneckItem[]>([]);
    const [portfolioIntelligence, setPortfolioIntelligence] = useState<KpiPortfolioIntelligence | null>(null);
    const [tenders, setTenders] = useState<Tender[]>([]);
    const [selectedTenderId, setSelectedTenderId] = useState<number | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [isPortfolioResyncing, setIsPortfolioResyncing] = useState(false);
    const [isKpiUnavailable, setIsKpiUnavailable] = useState(false);
    const [isKpiDegraded, setIsKpiDegraded] = useState(false);
    const [hasKnownBottlenecks, setHasKnownBottlenecks] = useState(false);
    const [degradedReason, setDegradedReason] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [actionNotice, setActionNotice] = useState<string | null>(null);
    const portfolioRequestIdRef = useRef(0);

    const loadPortfolio = async (refresh = false): Promise<number | null> => {
        const requestId = ++portfolioRequestIdRef.current;
        if (refresh) {
            setIsRefreshing(true);
        } else {
            setIsLoading(true);
        }
        setError(null);

        try {
            const [overviewResponse, bottlenecksResponse, intelligenceResponse, tendersResponse] = await Promise.all([
                kpiAdminApi.getPortfolioOverview(),
                kpiAdminApi.getPortfolioBottlenecks(),
                kpiAdminApi.getPortfolioIntelligence(),
                tenderApi.list({ limit: '100' }),
            ]);

            if (requestId !== portfolioRequestIdRef.current) {
                return null;
            }

            const kpiResponses = [overviewResponse, bottlenecksResponse, intelligenceResponse];
            const unavailable = kpiResponses.some(isKpiPayloadUnavailable);
            const degraded = kpiResponses.some(isKpiPayloadDegraded);
            const reason = kpiResponses.map(kpiPayloadReason).find(Boolean) || null;

            setIsKpiUnavailable(unavailable);
            setIsKpiDegraded(degraded);
            setDegradedReason(reason);

            setOverview((current) => (
                isKpiPayloadUnavailable(overviewResponse)
                && current
                && !isKpiPayloadUnavailable(current)
                    ? current
                    : overviewResponse
            ));
            if (!isKpiPayloadUnavailable(bottlenecksResponse)) {
                setBottlenecks(bottlenecksResponse.items);
                setHasKnownBottlenecks(true);
            } else if (!hasKnownBottlenecks) {
                setBottlenecks(bottlenecksResponse.items);
            }
            setPortfolioIntelligence((current) => (
                isKpiPayloadUnavailable(intelligenceResponse)
                && current
                && !isKpiPayloadUnavailable(current)
                    ? current
                    : intelligenceResponse
            ));
            setTenders(tendersResponse.items);

            let nextSelectedTenderId: number | null = null;
            setSelectedTenderId((current) => {
                nextSelectedTenderId = resolvePreferredTenderId(
                    tendersResponse.items,
                    bottlenecksResponse.items,
                    current
                );
                return nextSelectedTenderId;
            });

            return nextSelectedTenderId;
        } catch (loadError) {
            if (requestId !== portfolioRequestIdRef.current) {
                return null;
            }
            const message = loadError instanceof Error ? loadError.message : 'Failed to load KPI observability.';
            setError(message);
            setIsKpiUnavailable(true);
            setIsKpiDegraded(true);
            setDegradedReason(message);
            return null;
        } finally {
            if (requestId === portfolioRequestIdRef.current) {
                setIsLoading(false);
                setIsRefreshing(false);
            }
        }
    };

    const handlePortfolioResync = async (): Promise<number | null> => {
        setError(null);
        setActionNotice(null);
        setIsPortfolioResyncing(true);
        try {
            const response = await kpiAdminApi.resyncPortfolio();
            const total = response.total_tenders ?? 0;
            const synced = response.synced_tenders ?? 0;
            const failed = response.failed_tenders ?? 0;
            setActionNotice(
                failed > 0
                    ? `Portfolio resync completed: ${synced}/${total} synced, ${failed} failed.`
                    : `Portfolio resync completed: ${synced}/${total} tenders synced into the KPI engine.`
            );
            return await loadPortfolio(true);
        } catch (resyncError) {
            setError(resyncError instanceof Error ? resyncError.message : 'Failed to resync the KPI portfolio.');
            return null;
        } finally {
            setIsPortfolioResyncing(false);
        }
    };

    useEffect(() => {
        void loadPortfolio();
    }, []);

    return {
        overview,
        bottlenecks,
        portfolioIntelligence,
        tenders,
        selectedTenderId,
        setSelectedTenderId,
        isLoading,
        isRefreshing,
        isPortfolioResyncing,
        isKpiUnavailable,
        isKpiDegraded,
        hasKnownBottlenecks,
        degradedReason,
        error,
        actionNotice,
        loadPortfolio,
        handlePortfolioResync,
    };
}
