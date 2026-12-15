import type { KpiPortfolioOverview } from '../../../api/client';

interface PortfolioStatsGridProps {
    overview: KpiPortfolioOverview | null;
    redCount: number;
    amberCount: number;
    watchlistCount: number;
    overviewAvailable: boolean;
    bottlenecksAvailable: boolean;
    watchlistAvailable: boolean;
}

export default function PortfolioStatsGrid({
    overview,
    redCount,
    amberCount,
    watchlistCount,
    overviewAvailable,
    bottlenecksAvailable,
    watchlistAvailable,
}: PortfolioStatsGridProps) {
    return (
        <dl className="observability-portfolio-metrics" aria-label="Portfolio summary">
            <div>
                <dt>Monitored tenders</dt>
                <dd data-testid="tracked-tenders-value">{overviewAvailable ? overview?.total_tenders ?? 0 : '—'}</dd>
            </div>
            <div>
                <dt>Portfolio health</dt>
                <dd data-testid="portfolio-health-value">
                    {overviewAvailable ? overview?.portfolio_health || 'Unavailable' : '—'}
                </dd>
            </div>
            <div>
                <dt>Bottlenecks</dt>
                <dd data-testid="red-bottlenecks-value">
                    {bottlenecksAvailable ? `${redCount} red · ${amberCount} amber` : '—'}
                </dd>
            </div>
            <div>
                <dt>Watchlist</dt>
                <dd data-testid="amber-watchlist-value">{watchlistAvailable ? watchlistCount : '—'}</dd>
            </div>
        </dl>
    );
}
