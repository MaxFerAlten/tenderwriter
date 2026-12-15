import { describe, expect, it } from 'vitest';

import { analysisJobLabel, forecastScenarioLabel, phaseLabel } from './labels';

describe('Observability labels', () => {
    it.each([
        ['queued', 'Queued'],
        ['running', 'Running'],
        ['succeeded', 'Completed'],
        ['failed', 'Failed'],
        ['degraded', 'Degraded service'],
        ['not_requested', 'No job available'],
        [null, 'No job available'],
        ['unexpected', 'Unknown status'],
    ])('labels job state %s', (status, label) => {
        expect(analysisJobLabel(status)).toBe(label);
    });

    it('translates key phases and forecast scenarios consistently', () => {
        expect(phaseLabel('S1')).toBe('Go / No-Go');
        expect(forecastScenarioLabel('pause_or_stop')).toBe('Pause or stop');
        expect(forecastScenarioLabel('extended_rework')).toBe('Rework');
        expect(forecastScenarioLabel('submit_on_time')).toBe('On-time submission');
    });
});
