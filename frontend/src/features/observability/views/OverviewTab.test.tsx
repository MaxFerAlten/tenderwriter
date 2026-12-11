import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { KpiScore, KpiTenderSnapshot } from '../../../api/client';
import OverviewTab from './OverviewTab';

function makeScore(kpi_code: string, value: number | null, health = 'green'): KpiScore {
    return {
        kpi_code,
        score: value,
        value,
        label: `${kpi_code} label`,
        health,
        severity: 'none',
        source_type: 'observed',
        provenance: 'observed',
        confidence: 0.9,
        evidences: [],
        evidence: [],
        criticalities: [],
        recommendations: [],
        recommendation: null,
        formula_version: null,
        model_version: null,
        prompt_version: null,
        semantic: null,
        shadow: null,
    };
}

function makeSnapshot(kpis: KpiScore[]): KpiTenderSnapshot {
    return {
        status: 'ok',
        external_tender_id: '17',
        analytical_phase: 'S1',
        health: 'amber',
        generated_at: '2026-12-11T10:51:33Z',
        kpis,
        notes: [],
        analysis_metadata: {} as KpiTenderSnapshot['analysis_metadata'],
    };
}

function renderOverview(snapshot: KpiTenderSnapshot | null): string {
    return renderToStaticMarkup(
        <OverviewTab
            snapshot={snapshot}
            forecast={null}
            analysisJob={null}
            tender={null}
            selectedHealth="unknown"
        />,
    );
}

describe('OverviewTab KPI summary', () => {
    it('binds summary cards by KPI code and uses the 0–100 scale', () => {
        const html = renderOverview(makeSnapshot([
            makeScore('A1', 12, 'red'),
            makeScore('B1', 19),
            makeScore('A2', 21),
            makeScore('A3', 31),
            makeScore('A4', 41, 'amber'),
            makeScore('E', 77, 'green'),
            makeScore('Q', 91, 'green'),
        ]));

        expect(html).toContain('Qualità complessiva');
        expect(html).toContain('91.0');
        expect(html).toContain('Efficienza operativa');
        expect(html).toContain('77.0');
        expect(html).toContain('Copertura requisiti');
        expect(html).toContain('12.0');
        expect(html).toContain('scala 0–100');
        expect(html).toContain('Punteggio di copertura, non conteggio documenti.');
        expect(html).not.toContain('/24');
    });

    it('marks missing KPI values as unavailable and unknown rather than zero', () => {
        const html = renderOverview(makeSnapshot([makeScore('A1', null, 'unknown')]));

        expect(html).toContain('Dato non disponibile');
        expect(html).toContain('Stato sconosciuto');
        expect(html).toMatch(/data-testid="summary-score-Q"[^>]*>—<\/strong>/);
        expect(html).toMatch(/data-testid="summary-score-E"[^>]*>—<\/strong>/);
    });
});
