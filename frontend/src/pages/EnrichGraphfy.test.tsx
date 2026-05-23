import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
    EnrichGraphfyTable,
    getGraphfyActionState,
    hasActiveGraphfyRun,
} from './EnrichGraphfy';
import type { GraphfyDocumentRow } from '../api/client';

function makeRow(overrides: Partial<GraphfyDocumentRow> = {}): GraphfyDocumentRow {
    return {
        document_id: 123,
        filename: 'capitolato.pdf',
        tender_id: 42,
        tender_title: 'Gara Toscana',
        ingestion_status: 'completed',
        ingestion_progress: 100,
        latest_run: null,
        can_start: true,
        blocked_reason: null,
        ...overrides,
    };
}

describe('EnrichGraphfy helpers', () => {
    it('detects active graphfy runs', () => {
        expect(hasActiveGraphfyRun(makeRow())).toBe(false);
        expect(hasActiveGraphfyRun(makeRow({
            latest_run: {
                id: 9,
                document_id: 123,
                tender_id: 42,
                status: 'importing_neo4j',
                stage: 'importing_neo4j',
                progress: 80,
                minio_bucket: null,
                minio_object_name: null,
                graph_json_sha256: null,
                relations_imported: 0,
                error_message: null,
                created_at: null,
                started_at: null,
                completed_at: null,
                metadata_json: {},
            },
        }))).toBe(true);
    });

    it('disables action for incomplete ingestion with backend reason', () => {
        const state = getGraphfyActionState(makeRow({
            ingestion_status: 'processing',
            can_start: false,
            blocked_reason: 'Normal ingestion must be completed before Graphfy enrichment.',
        }), true);

        expect(state.disabled).toBe(true);
        expect(state.label).toBe('In attesa');
        expect(state.reason).toContain('Normal ingestion must be completed');
    });
});

describe('EnrichGraphfyTable', () => {
    it('renders document rows with tender, progress and action', () => {
        const html = renderToStaticMarkup(
            <EnrichGraphfyTable
                rows={[
                    makeRow({
                        latest_run: {
                            id: 9,
                            document_id: 123,
                            tender_id: 42,
                            status: 'completed',
                            stage: 'completed',
                            progress: 100,
                            minio_bucket: 'documents',
                            minio_object_name: 'graphfy/tenders/42/documents/123/runs/9/graph.json',
                            graph_json_sha256: 'a'.repeat(64),
                            relations_imported: 81,
                            error_message: null,
                            created_at: null,
                            started_at: null,
                            completed_at: null,
                            metadata_json: {},
                        },
                    }),
                ]}
                featureEnabled={true}
                startingDocumentId={null}
                onStart={() => {}}
            />
        );

        expect(html).toContain('capitolato.pdf');
        expect(html).toContain('Gara Toscana');
        expect(html).toContain('completed');
        expect(html).toContain('graph.json');
        expect(html).toContain('81');
    });

    it('shows failed error text', () => {
        const html = renderToStaticMarkup(
            <EnrichGraphfyTable
                rows={[makeRow({
                    can_start: true,
                    latest_run: {
                        id: 10,
                        document_id: 123,
                        tender_id: 42,
                        status: 'failed',
                        stage: 'failed',
                        progress: 20,
                        minio_bucket: null,
                        minio_object_name: null,
                        graph_json_sha256: null,
                        relations_imported: 0,
                        error_message: 'graph.json was not created',
                        created_at: null,
                        started_at: null,
                        completed_at: null,
                        metadata_json: {},
                    },
                })]}
                featureEnabled={true}
                startingDocumentId={null}
                onStart={() => {}}
            />
        );

        expect(html).toContain('graph.json was not created');
    });
});
