import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import KpiAvailabilityBanner from './KpiAvailabilityBanner';

describe('KpiAvailabilityBanner', () => {
    it('shows the last known snapshot, degraded reason and retry action', () => {
        const html = renderToStaticMarkup(
            <KpiAvailabilityBanner
                degraded
                unavailable
                lastSnapshotAt="2026-12-11T10:51:33Z"
                reason="All connection attempts failed"
                retrying={false}
                onRetry={vi.fn()}
            />,
        );

        expect(html).toContain('Degraded KPI service');
        expect(html).toContain('Showing the last known snapshot');
        expect(html).toContain('All connection attempts failed');
        expect(html).toContain('Retry');
    });

    it('distinguishes unavailable data from an actual zero', () => {
        const html = renderToStaticMarkup(
            <KpiAvailabilityBanner
                degraded={false}
                unavailable
                lastSnapshotAt={null}
                reason={null}
                retrying={false}
                onRetry={vi.fn()}
            />,
        );

        expect(html).toContain('Data unavailable');
        expect(html).toContain('does not mean zero');
        expect(html).toContain('Retry');
    });
});
