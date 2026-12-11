import { useEffect, useRef, useState } from 'react';

import {
    kpiAdminApi,
    observabilityApi,
    tenderApi,
    type KpiAnalysisJob,
    type KpiDiagnostics,
    type KpiForecast,
    type KpiServiceResponse,
    type KpiTenderSnapshot,
    type KpiTransitions,
    type OperationalWorkspace,
    type TenderDetail,
} from '../../../api/client';
import {
    isAnalysisJobActive,
    isKpiPayloadDegraded,
    isKpiPayloadUnavailable,
    kpiPayloadReason,
} from '../shared';
import { useAnalysisJobPolling } from './useAnalysisJobPolling';
import { readLastKnownSnapshot, saveLastKnownSnapshot } from './snapshotCache';

interface UseObservabilityTenderDetailOptions {
    selectedTenderId: number | null;
    cacheScope: number | null;
    onPortfolioRefresh?: () => Promise<number | null> | Promise<void> | void;
}

export interface UseObservabilityTenderDetailResult {
    tenderDetail: TenderDetail | null;
    workspace: OperationalWorkspace | null;
    snapshot: KpiTenderSnapshot | null;
    diagnostics: KpiDiagnostics | null;
    transitions: KpiTransitions | null;
    forecast: KpiForecast | null;
    analysisJob: KpiAnalysisJob | null;
    isDetailLoading: boolean;
    isRecomputing: boolean;
    isKpiUnavailable: boolean;
    isKpiDegraded: boolean;
    isSnapshotUnavailable: boolean;
    isSnapshotStale: boolean;
    degradedReason: string | null;
    error: string | null;
    loadTenderDetail: (tenderId: number) => Promise<void>;
    handleRecompute: () => Promise<void>;
    handleHistoryBackfill: () => Promise<void>;
}

export function useObservabilityTenderDetail({
    selectedTenderId,
    cacheScope,
    onPortfolioRefresh,
}: UseObservabilityTenderDetailOptions): UseObservabilityTenderDetailResult {
    const [tenderDetail, setTenderDetail] = useState<TenderDetail | null>(null);
    const [workspace, setWorkspace] = useState<OperationalWorkspace | null>(null);
    const [snapshot, setSnapshot] = useState<KpiTenderSnapshot | null>(null);
    const [diagnostics, setDiagnostics] = useState<KpiDiagnostics | null>(null);
    const [transitions, setTransitions] = useState<KpiTransitions | null>(null);
    const [forecast, setForecast] = useState<KpiForecast | null>(null);
    const [analysisJob, setAnalysisJob] = useState<KpiAnalysisJob | null>(null);
    const [isDetailLoading, setIsDetailLoading] = useState(false);
    const [isRecomputing, setIsRecomputing] = useState(false);
    const [isKpiUnavailable, setIsKpiUnavailable] = useState(false);
    const [isKpiDegraded, setIsKpiDegraded] = useState(false);
    const [isSnapshotUnavailable, setIsSnapshotUnavailable] = useState(false);
    const [isSnapshotStale, setIsSnapshotStale] = useState(false);
    const [degradedReason, setDegradedReason] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const detailRequestIdRef = useRef(0);
    const knownSnapshotsRef = useRef(new Map<number, KpiTenderSnapshot>());

    const loadTenderDetail = async (tenderId: number) => {
        const requestId = ++detailRequestIdRef.current;
        setIsDetailLoading(true);
        setError(null);
        try {
            const [
                snapshotResponse,
                diagnosticsResponse,
                transitionsResponse,
                forecastResponse,
                tenderResponse,
                workspaceResponse,
                analysisJobResponse,
            ] = await Promise.all([
                kpiAdminApi.getTenderSnapshot(tenderId),
                kpiAdminApi.getTenderDiagnostics(tenderId),
                kpiAdminApi.getTenderTransitions(tenderId),
                kpiAdminApi.getTenderForecast(tenderId),
                tenderApi.get(tenderId),
                observabilityApi.getWorkspace(tenderId),
                kpiAdminApi.getLatestAnalysisJob(tenderId),
            ]);

            if (requestId !== detailRequestIdRef.current) {
                return;
            }

            const kpiResponses: KpiServiceResponse[] = [
                snapshotResponse,
                diagnosticsResponse,
                transitionsResponse,
                forecastResponse,
                analysisJobResponse,
            ];
            const unavailable = kpiResponses.some(isKpiPayloadUnavailable);
            const degraded = kpiResponses.some(isKpiPayloadDegraded);
            const reason = kpiResponses.map(kpiPayloadReason).find(Boolean) || null;
            const snapshotUnavailable = isKpiPayloadUnavailable(snapshotResponse);
            const cachedSnapshot = knownSnapshotsRef.current.get(tenderId)
                || readLastKnownSnapshot(cacheScope, tenderId);

            let displayedSnapshot = snapshotResponse;
            let snapshotIsStale = false;
            if (snapshotUnavailable && cachedSnapshot) {
                displayedSnapshot = cachedSnapshot;
                snapshotIsStale = true;
            } else if (!snapshotUnavailable && snapshotResponse.status === 'ok') {
                knownSnapshotsRef.current.set(tenderId, snapshotResponse);
                saveLastKnownSnapshot(cacheScope, snapshotResponse);
            }

            setSnapshot(displayedSnapshot);
            setIsSnapshotStale(snapshotIsStale);
            setIsSnapshotUnavailable(snapshotUnavailable && !snapshotIsStale);
            setIsKpiUnavailable(unavailable);
            setIsKpiDegraded(degraded);
            setDegradedReason(reason);
            setDiagnostics(diagnosticsResponse);
            setTransitions(transitionsResponse);
            setForecast(forecastResponse);
            setTenderDetail(tenderResponse);
            setWorkspace(workspaceResponse);
            setAnalysisJob(analysisJobResponse);
            setIsRecomputing(isAnalysisJobActive(analysisJobResponse));
        } catch (detailError) {
            if (requestId !== detailRequestIdRef.current) {
                return;
            }
            const message = detailError instanceof Error ? detailError.message : 'Failed to load KPI tender detail.';
            const cachedSnapshot = knownSnapshotsRef.current.get(tenderId)
                || readLastKnownSnapshot(cacheScope, tenderId);
            setError(message);
            setIsKpiUnavailable(true);
            setIsKpiDegraded(true);
            setDegradedReason(message);
            if (cachedSnapshot) {
                knownSnapshotsRef.current.set(tenderId, cachedSnapshot);
                setSnapshot(cachedSnapshot);
                setIsSnapshotStale(true);
                setIsSnapshotUnavailable(false);
            } else {
                setIsSnapshotUnavailable(true);
            }
        } finally {
            if (requestId === detailRequestIdRef.current) {
                setIsDetailLoading(false);
            }
        }
    };

    const handleRecompute = async () => {
        if (selectedTenderId === null) {
            return;
        }
        setError(null);
        setIsRecomputing(true);
        try {
            const response = await kpiAdminApi.recomputeTender(selectedTenderId);
            setAnalysisJob(response);
            setIsRecomputing(isAnalysisJobActive(response));
        } catch (recomputeError) {
            setIsRecomputing(false);
            setError(recomputeError instanceof Error ? recomputeError.message : 'Failed to trigger KPI recompute.');
        }
    };

    const handleHistoryBackfill = async () => {
        if (selectedTenderId === null) {
            return;
        }
        setError(null);
        setIsRecomputing(true);
        try {
            const response = await kpiAdminApi.backfillTenderHistory(selectedTenderId);
            setAnalysisJob(response);
            setIsRecomputing(isAnalysisJobActive(response));
        } catch (backfillError) {
            setIsRecomputing(false);
            setError(backfillError instanceof Error ? backfillError.message : 'Failed to trigger KPI history backfill.');
        }
    };

    useEffect(() => {
        knownSnapshotsRef.current.clear();
    }, [cacheScope]);

    useEffect(() => {
        if (selectedTenderId === null) {
            return;
        }

        const cachedSnapshot = readLastKnownSnapshot(cacheScope, selectedTenderId);
        if (cachedSnapshot) {
            knownSnapshotsRef.current.set(selectedTenderId, cachedSnapshot);
            setSnapshot(cachedSnapshot);
            setIsSnapshotStale(true);
            setIsSnapshotUnavailable(false);
        } else {
            setSnapshot(null);
            setIsSnapshotStale(false);
            setIsSnapshotUnavailable(false);
        }
        void loadTenderDetail(selectedTenderId);
    }, [cacheScope, selectedTenderId]);

    useAnalysisJobPolling({
        selectedTenderId,
        analysisJob,
        onAnalysisJobChange: setAnalysisJob,
        onRecomputingChange: setIsRecomputing,
        onJobSucceeded: async () => {
            if (selectedTenderId === null) {
                return;
            }
            await loadTenderDetail(selectedTenderId);
            await onPortfolioRefresh?.();
        },
        onError: setError,
    });

    return {
        tenderDetail,
        workspace,
        snapshot,
        diagnostics,
        transitions,
        forecast,
        analysisJob,
        isDetailLoading,
        isRecomputing,
        isKpiUnavailable,
        isKpiDegraded,
        isSnapshotUnavailable,
        isSnapshotStale,
        degradedReason,
        error,
        loadTenderDetail,
        handleRecompute,
        handleHistoryBackfill,
    };
}
