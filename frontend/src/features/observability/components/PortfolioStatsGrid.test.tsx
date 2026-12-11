import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { KpiPortfolioOverview } from '../../../api/client';
import PortfolioStatsGrid from './PortfolioStatsGrid';

const emptyOverview: KpiPortfolioOverview = {
    status: 'ok',
    generated_at: '2026-12-11T10:51:33Z',
    portfolio_health: 'green',
    total_tenders: 0,
    tenders_by_health: {},
    analytical_phases: {},
    critical_tenders: [],
};

function renderGrid(
    overview: KpiPortfolioOverview | null,
    overviewAvailable: boolean,
    bottlenecksAvailable: boolean,
    watchlistAvailable: boolean,
): string {
    return renderToStaticMarkup(
        <PortfolioStatsGrid
            overview={overview}
            redCount={0}
            amberCount={0}
            watchlistCount={0}
            overviewAvailable={overviewAvailable}
            bottlenecksAvailable={bottlenecksAvailable}
            watchlistAvailable={watchlistAvailable}
        />,
    );
}

describe('PortfolioStatsGrid availability', () => {
    it('renders actual zero counts when the portfolio response is available', () => {
        const html = renderGrid(emptyOverview, true, true, true);

        expect(html).toContain('data-testid="tracked-tenders-value"');
        expect(html).toContain('>0</dd>');
        expect(html).toContain('0 rossi · 0 ambra');
        expect(html).not.toContain('>—</dd>');
    });

    it('renders unavailable markers when the response is degraded', () => {
        const html = renderGrid({ ...emptyOverview, status: 'not_ready', degraded: true }, false, false, false);

        expect(html).toContain('data-testid="tracked-tenders-value"');
        expect(html).toContain('>—</dd>');
        expect(html).toContain('data-testid="portfolio-health-value"');
        expect(html).toContain('data-testid="amber-watchlist-value"');
    });
});
