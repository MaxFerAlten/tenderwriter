import { afterEach, describe, expect, it, vi } from 'vitest';

import type { KpiTenderSnapshot } from '../../../api/client';
import { readLastKnownSnapshot, saveLastKnownSnapshot } from './snapshotCache';

function makeSnapshot(overrides: Partial<KpiTenderSnapshot> = {}): KpiTenderSnapshot {
    return {
        status: 'ok',
        external_tender_id: '17',
        analytical_phase: 'S1',
        health: 'amber',
        generated_at: '2026-12-11T10:51:33Z',
        kpis: [],
        notes: [],
        analysis_metadata: {} as KpiTenderSnapshot['analysis_metadata'],
        ...overrides,
    };
}

describe('last-known KPI snapshot cache', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('persists and reads a successful snapshot only for the same user and tender', () => {
        const values = new Map<string, string>();
        vi.stubGlobal('window', {
            sessionStorage: {
                getItem: (key: string) => values.get(key) ?? null,
                setItem: (key: string, value: string) => values.set(key, value),
            },
        });
        const snapshot = makeSnapshot();

        saveLastKnownSnapshot(4, snapshot);

        expect(readLastKnownSnapshot(4, 17)).toEqual(snapshot);
        expect(readLastKnownSnapshot(5, 17)).toBeNull();
        expect(readLastKnownSnapshot(4, 18)).toBeNull();
    });

    it('does not cache a not-ready response as a known snapshot', () => {
        const setItem = vi.fn();
        vi.stubGlobal('window', {
            sessionStorage: {
                getItem: () => null,
                setItem,
            },
        });

        saveLastKnownSnapshot(4, makeSnapshot({ status: 'not_ready' }));

        expect(setItem).not.toHaveBeenCalled();
    });
});
