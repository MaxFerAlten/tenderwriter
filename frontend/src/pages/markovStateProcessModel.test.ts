import { describe, expect, it } from 'vitest';

import type { KpiForecastScenario } from '../api/client';
import { CANONICAL_EDGES, CANONICAL_NODES } from '../components/markov/MarkovStateGraph';
import {
    actionCopyIt,
    confidencePercent,
    canonicalModelCounts,
    diagnosticTextIt,
    forecastSummaryIt,
    forecastDriverIt,
    eventLabelIt,
    fallbackLabelIt,
    formatPercent,
    healthLabelIt,
    groupCanonicalTransitions,
    groupObservedTransitions,
    groupSnapshotHistory,
    metadataEntries,
    phaseLabelIt,
    requirementDriverIt,
    scenarioLabelIt,
    scenarioDescriptionIt,
    scenarioProbabilityPercent,
    sourceLabelIt,
    stateNarrativeIt,
    snapshotSummaryIt,
    tenderStatusIt,
    transitionCauseIt,
    transitionSummaryIt,
} from './markovStateProcessModel';

describe('Markov page display model', () => {
    it('translates known states and event names while preserving unknown codes', () => {
        expect(phaseLabelIt('S1')).toBe('Decisione Go / No-Go');
        expect(phaseLabelIt('S13')).toBe('Esclusa, ritirata o interrotta');
        expect(phaseLabelIt(null)).toBe('Fase non disponibile');
        expect(eventLabelIt('tender_document_ingested')).toBe('Documento di gara acquisito');
        expect(eventLabelIt('new_domain_event')).toBe('new domain event');
    });

    it('labels source, health, forecast scenarios and fallback reasons', () => {
        expect(sourceLabelIt('reconstructed')).toBe('Ricostruita');
        expect(healthLabelIt('red')).toBe('Rischio alto');
        expect(scenarioLabelIt('pause_or_stop')).toBe('Pausa o interruzione');
        expect(fallbackLabelIt('markov_dataset_insufficient')).toBe('Campione storico Markov insufficiente');
        expect(fallbackLabelIt(null)).toBeNull();
        expect(tenderStatusIt('in_progress')).toBe('In corso');
    });

    it('formats probabilities and confidence without turning missing values into zero', () => {
        const scenario: KpiForecastScenario = {
            name: 'pause_or_stop',
            probability: 0.667,
            confidence: 0.77,
            description: null,
            drivers: [],
            recommended_action: null,
        };
        expect(scenarioProbabilityPercent(scenario)).toBeCloseTo(66.7);
        expect(confidencePercent(0.79)).toBe(79);
        expect(confidencePercent(null)).toBeNull();
        expect(formatPercent(0.667)).toBe('66,7%');
        expect(formatPercent(null)).toBe('Non disponibile');
    });

    it('retains all metadata fields for the technical disclosure', () => {
        const metadata = {
            markov_model_active: false,
            markov_transition_samples: 1,
        };
        expect(metadataEntries(metadata)).toEqual([
            ['markov_model_active', false],
            ['markov_transition_samples', 1],
        ]);
        expect(metadataEntries(null)).toEqual([]);
    });

    it('uses Italian operator-facing copy for forecast drivers, actions, transitions and diagnostics', () => {
        expect(scenarioDescriptionIt('pause_or_stop')).toContain('sospesa');
        expect(actionCopyIt('decide_viability_now', 'title')).toBe('Chiarire subito la sostenibilità della gara');
        expect(forecastDriverIt('A1 0.0 leaves material requirement gaps open.')).toContain('A1 a 0.0');
        expect(transitionCauseIt('tender_document_ingested', 'Document Capitolato.pdf was ingested into the mirrored tender workflow, opening the explicit governance corridor.'))
            .toContain('Capitolato.pdf');
        expect(diagnosticTextIt('Requirements tracked in mirror: 25.')).toBe('Requisiti presenti nel mirror: 25.');
        expect(requirementDriverIt('Requirement was extracted but is not mapped to any proposal section yet.'))
            .toContain('non è ancora associato');
        expect(stateNarrativeIt('S1')).toContain('formalizzato');
        expect(snapshotSummaryIt('Tender mirror is available, but the tender document has not been ingested yet.'))
            .toContain('non risulta ancora acquisito');
        expect(transitionSummaryIt({ items: [{ from_state: 'S0', to_state: 'S1' }] })).toContain('1 passaggio esplicito');
        expect(forecastSummaryIt({
            scenarios: [{
                name: 'pause_or_stop',
                probability: 0.667,
                confidence: 0.77,
                description: null,
                drivers: [],
                recommended_action: null,
            }],
            analysis_metadata: { forecast_engine_active: 'heuristic_rule_v1' },
        })).toContain('Pausa o interruzione');
    });

    it('groups canonical duplicate state pairs, keeps every event and marks self-loops', () => {
        const edges = [
            { from: 'S4', to: 'S5', event: 'contribution_review_started' },
            { from: 'S4', to: 'S5', event: 'review_cycle_started' },
            { from: 'S2', to: 'S2', event: 'bid_plan_created' },
            { from: 'S2', to: 'S2', event: 'bid_plan_approved' },
            { from: 'START', to: 'S0' },
        ];
        const groups = groupCanonicalTransitions(edges);
        const review = groups.find((group) => group.from === 'S4' && group.to === 'S5');
        const planningLoop = groups.find((group) => group.from === 'S2' && group.to === 'S2');

        expect(groups).toHaveLength(3);
        expect(review?.events).toEqual(['contribution_review_started', 'review_cycle_started']);
        expect(planningLoop?.isSelfLoop).toBe(true);
        expect(canonicalModelCounts(['S2', 'S4', 'S5'], edges)).toEqual({
            states: 3,
            transitions: 2,
            events: 4,
        });
    });

    it('reports the complete canonical machine without counting structural start/end links as transitions', () => {
        expect(canonicalModelCounts(CANONICAL_NODES.map((node) => node.id), CANONICAL_EDGES)).toEqual({
            states: 14,
            transitions: 30,
            events: 34,
        });
        const grouped = groupCanonicalTransitions(CANONICAL_EDGES);
        const s4ToS5 = grouped.find((group) => group.from === 'S4' && group.to === 'S5');
        expect(s4ToS5?.events).toEqual(['contribution_review_started', 'review_cycle_started']);
        expect(grouped.filter((group) => group.isSelfLoop).length).toBeGreaterThan(0);
    });

    it('groups observed route rows and consecutive repeated snapshots without discarding records', () => {
        const transition = (event: string) => ({
            from_state: 'S4',
            to_state: 'S5',
            occurred_at: null,
            cause: null,
            confidence: null,
            source_type: 'observed',
            source_event_type: event,
        });
        const observedGroups = groupObservedTransitions([
            transition('contribution_review_started'),
            transition('review_cycle_started'),
        ]);
        const historyItem = (snapshot_id: number, phase: string) => ({
            snapshot_id,
            generated_at: null,
            analytical_phase: phase,
            health: 'unknown',
            summary: null,
            reconstructed: false,
            replay_until: null,
            source_type: 'observed',
            source_job_type: null,
            replay_source_event_type: null,
        });
        const snapshotGroups = groupSnapshotHistory([
            historyItem(3, 'S1'),
            historyItem(2, 'S1'),
            historyItem(1, 'S0'),
        ]);

        expect(observedGroups).toHaveLength(1);
        expect(observedGroups[0].items).toHaveLength(2);
        expect(snapshotGroups.map((group) => group.items.map((item) => item.snapshot_id))).toEqual([[3, 2], [1]]);
    });
});
