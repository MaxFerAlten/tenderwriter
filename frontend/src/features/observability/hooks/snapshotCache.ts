import type { KpiTenderSnapshot } from '../../../api/client';

const CACHE_KEY_PREFIX = 'tenderwriter:observability-kpi:last-snapshot:v1';

function cacheKey(userId: number, tenderId: number): string {
    return `${CACHE_KEY_PREFIX}:${userId}:${tenderId}`;
}

function isCachedSnapshot(value: unknown, tenderId: number): value is KpiTenderSnapshot {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const snapshot = value as Partial<KpiTenderSnapshot>;
    return snapshot.status === 'ok'
        && snapshot.external_tender_id === String(tenderId)
        && typeof snapshot.generated_at === 'string'
        && Array.isArray(snapshot.kpis);
}

export function readLastKnownSnapshot(userId: number | null, tenderId: number): KpiTenderSnapshot | null {
    if (typeof window === 'undefined' || userId === null || userId <= 0) {
        return null;
    }

    try {
        const stored = window.sessionStorage.getItem(cacheKey(userId, tenderId));
        if (!stored) {
            return null;
        }
        const parsed: unknown = JSON.parse(stored);
        return isCachedSnapshot(parsed, tenderId) ? parsed : null;
    } catch (error) {
        console.warn('[observability] Unable to read cached KPI snapshot:', error instanceof Error ? error.name : 'storage error');
        return null;
    }
}

export function saveLastKnownSnapshot(userId: number | null, snapshot: KpiTenderSnapshot): void {
    if (
        typeof window === 'undefined'
        || userId === null
        || userId <= 0
        || !isCachedSnapshot(snapshot, Number.parseInt(snapshot.external_tender_id, 10))
    ) {
        return;
    }

    try {
        window.sessionStorage.setItem(
            cacheKey(userId, Number.parseInt(snapshot.external_tender_id, 10)),
            JSON.stringify(snapshot),
        );
    } catch (error) {
        console.warn('[observability] Unable to cache KPI snapshot:', error instanceof Error ? error.name : 'storage error');
    }
}
