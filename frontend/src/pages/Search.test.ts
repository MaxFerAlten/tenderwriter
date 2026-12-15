import { describe, expect, it } from 'vitest';

import {
    getSearchScoreLabel,
    getVisibleSearchMetadata,
    normalizeSearchErrorMessage,
    shouldShowEmptySearchState,
    shouldShowSearchResults,
} from './Search';

describe('Search page helpers', () => {
    it('keeps rendering the results area when sources already exist', () => {
        expect(shouldShowSearchResults({
            hasSearched: true,
            isSearching: false,
            visibleAnswer: '',
            resultsLength: 3,
        })).toBe(true);
    });

    it('keeps rendering retrieved sources even after a stream error', () => {
        expect(shouldShowSearchResults({
            hasSearched: true,
            isSearching: false,
            visibleAnswer: '',
            resultsLength: 3,
        })).toBe(true);
        expect(shouldShowEmptySearchState({
            isSearching: false,
            visibleAnswer: '',
            resultsLength: 3,
            error: 'NoValidHarFileError: No .har file found',
        })).toBe(false);
    });

    it('normalizes backend reachability errors into the friendly message', () => {
        const reachabilityMessage = 'Could not reach the backend. Make sure the API server is running on port 8000.';
        expect(normalizeSearchErrorMessage('Failed to fetch')).toBe(reachabilityMessage);
        expect(normalizeSearchErrorMessage('TypeError: Failed to fetch')).toBe(reachabilityMessage);
        expect(normalizeSearchErrorMessage('NetworkError when attempting to fetch resource')).toBe(reachabilityMessage);
        expect(normalizeSearchErrorMessage('ERR_CONNECTION_REFUSED')).toBe(reachabilityMessage);
    });

    it('preserves application-level errors that contain transport keywords', () => {
        expect(normalizeSearchErrorMessage('Generation failed')).toBe('Generation failed');
        expect(normalizeSearchErrorMessage('RAG engine not initialized')).toBe('RAG engine not initialized');
        expect(normalizeSearchErrorMessage('NoValidHarFileError: No .har file found')).toBe(
            'NoValidHarFileError: No .har file found'
        );
        expect(normalizeSearchErrorMessage('Unable to fetch tender summary')).toBe('Unable to fetch tender summary');
    });

    it('explains how to recover when the Copilot app session is inactive', () => {
        expect(normalizeSearchErrorMessage(
            'OpenAI-compatible chat generation failed with status 503: {"error":{"code":"copilot_session_not_active"}}'
        )).toBe(
            'Copilot session not active: open the session in the GitHub Copilot app, invoke tenderwriter_copilot_bridge_connect and repeat the search. I will show the retrieved sources.'
        );
    });

    it('shows only safe primitive source metadata and never renders nested extra or temp paths', () => {
        const visible = getVisibleSearchMetadata({
            section_title: '6.10 Presa in carico',
            page_number: 36,
            filename: 'capitolato.pdf',
            source_file: '/tmp/ingestion-123.pdf',
            extra: { section_title: 'nested' },
            debug: '[object Object]',
        });

        expect(visible).toEqual([
            ['Section', '6.10 Presa in carico'],
            ['Page', 36],
            ['Document', 'capitolato.pdf'],
        ]);
    });

    it('labels lexical-only scores as relative BM25 scores instead of a zero dense match', () => {
        expect(getSearchScoreLabel({ score: 0.84, sources: ['sparse'] })).toBe('BM25 rel. 84%');
        expect(getSearchScoreLabel({ score: 0.42, sources: ['dense', 'sparse'] })).toBe('42% match');
    });
});
