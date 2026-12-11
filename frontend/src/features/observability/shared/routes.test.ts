import { describe, expect, it } from 'vitest';

import { buildObservabilityPath, normalizeObservabilitySection } from './routes';

describe('Observability section routes', () => {
    it('uses the summary as the canonical route without a redundant suffix', () => {
        expect(buildObservabilityPath(17, 'overview')).toBe('/observability-kpi/17');
    });

    it('maps legacy tabs to the unified progressive sections', () => {
        expect(normalizeObservabilitySection('kpi')).toBe('analysis');
        expect(normalizeObservabilitySection('forecast')).toBe('analysis');
        expect(normalizeObservabilitySection('compliance')).toBe('analysis');
        expect(normalizeObservabilitySection('lifecycle')).toBe('timeline');
        expect(normalizeObservabilitySection('operations')).toBe('operations');
    });

    it('keeps new sections addressable and rejects unknown sections', () => {
        expect(buildObservabilityPath(17, 'portfolio')).toBe('/observability-kpi/17/portfolio');
        expect(normalizeObservabilitySection('unknown')).toBeNull();
    });
});
