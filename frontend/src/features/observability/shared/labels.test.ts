import { describe, expect, it } from 'vitest';

import { analysisJobLabel, forecastScenarioLabel, phaseLabel } from './labels';

describe('Observability labels', () => {
    it.each([
        ['queued', 'In coda'],
        ['running', 'In esecuzione'],
        ['succeeded', 'Completato'],
        ['failed', 'Fallito'],
        ['degraded', 'Servizio degradato'],
        ['not_requested', 'Nessun job disponibile'],
        [null, 'Nessun job disponibile'],
        ['unexpected', 'Stato sconosciuto'],
    ])('labels job state %s', (status, label) => {
        expect(analysisJobLabel(status)).toBe(label);
    });

    it('translates key phases and forecast scenarios consistently', () => {
        expect(phaseLabel('S1')).toBe('Go / No-Go');
        expect(forecastScenarioLabel('pause_or_stop')).toBe('Pausa o stop');
        expect(forecastScenarioLabel('extended_rework')).toBe('Rilavorazione');
        expect(forecastScenarioLabel('submit_on_time')).toBe('Invio nei tempi');
    });
});
