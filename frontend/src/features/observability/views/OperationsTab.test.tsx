import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

import type { KpiAnalysisJob, Tender } from '../../../api/client';
import OperationsTab from './OperationsTab';

vi.mock('react-router-dom', () => ({
    Link: ({ to, className, children }: { to: string; className?: string; children: ReactNode }) => (
        <a href={to} className={className}>{children}</a>
    ),
}));

describe('OperationsTab', () => {
    it('shows the specific job state and keeps operational actions available', () => {
        const job = {
            job_status: 'failed',
            job_id: 23,
            job_type: 'full_recompute',
            error_message: 'Database timeout',
            created_at: '2026-12-11T10:00:00Z',
            updated_at: '2026-12-11T10:01:00Z',
            latest_snapshot_generated_at: null,
        } as KpiAnalysisJob;
        const html = renderToStaticMarkup(
            <OperationsTab
                analysisJob={job}
                tender={{ id: 17, title: 'Gara test' } as Tender}
                onRefresh={vi.fn()}
                onRecompute={vi.fn()}
                onHistoryBackfill={vi.fn()}
                isRecomputing={false}
                isBackfilling={false}
            />,
        );

        expect(html).toContain('Azioni e stato dei job');
        expect(html).toContain('Fallito');
        expect(html).toContain('Ricalcola KPI');
        expect(html).toContain('Ricostruisci cronologia');
        expect(html).toContain('Workspace operativo');
        expect(html).not.toContain('Idle');
    });
});
