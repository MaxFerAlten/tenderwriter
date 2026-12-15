import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type {
    KpiPortfolioIntelligence,
    KpiPortfolioOverview,
    Tender,
} from '../../../api/client';
import PortfolioTab from './PortfolioTab';

describe('PortfolioTab', () => {
    it('keeps selection, health totals, bottlenecks, hotspots, watchlist and notes available', () => {
        const tender = {
            id: 17,
            title: 'Gara test',
            client: 'Cliente',
            status: 'draft',
            deadline: '2026-12-31',
        } as Tender;
        const overview: KpiPortfolioOverview = {
            status: 'ok',
            generated_at: '2026-12-11T10:51:33Z',
            portfolio_health: 'red',
            total_tenders: 1,
            tenders_by_health: { red: 1 },
            analytical_phases: { S1: 1 },
            critical_tenders: ['17'],
        };
        const intelligence: KpiPortfolioIntelligence = {
            status: 'ok',
            generated_at: '2026-12-11T10:51:33Z',
            phase_hotspots: [{ phase: 'S1', count: 1, summary: 'Una gara in decisione.' }],
            risk_hotspots: [{ code: 'A1', count: 1, severity: 'high', summary: 'Requisiti da coprire.' }],
            outcome_trends: { S11: 0 },
            watchlist: [{ external_tender_id: '17', title: 'Gara test', analytical_phase: 'S1', health: 'red', summary: 'Serve una decisione.' }],
            notes: ['Portfolio aggiornato.'],
        };
        const html = renderToStaticMarkup(
            <PortfolioTab
                tenders={[tender]}
                overview={overview}
                overviewAvailable
                bottlenecks={[{ external_tender_id: '17', bottleneck_type: 'coverage', summary: 'Copertura bassa', health: 'red' }]}
                bottlenecksAvailable
                portfolioIntelligence={intelligence}
                watchlistAvailable
                selectedTenderId={17}
                redCount={1}
                amberCount={0}
                watchlistCount={1}
                onSelectTender={vi.fn()}
                onResync={vi.fn()}
                isResyncing={false}
            />,
        );

        expect(html).toContain('Monitored tenders');
        expect(html).toContain('Gara test');
        expect(html).toContain('Copertura bassa');
        expect(html).toContain('Una gara in decisione.');
        expect(html).toContain('Requisiti da coprire.');
        expect(html).toContain('Serve una decisione.');
        expect(html).toContain('Portfolio aggiornato.');
    });
});
