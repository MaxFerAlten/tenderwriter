import assert from 'node:assert/strict';
import {
    mkdtempSync,
    readFileSync,
    rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { writeLifecycleEvent } from './lifecycle-log.mjs';

test('writes timestamped whitelisted lifecycle events without claim secrets', () => {
    const directory = mkdtempSync(join(tmpdir(), 'tenderwriter-lifecycle-'));
    const logFile = join(directory, 'copilot-bridge-lifecycle.log');
    const now = () => new Date('2026-12-10T16:35:54.000Z');

    try {
        assert.equal(writeLifecycleEvent(logFile, 'signal', {
            reason: 'signal',
            signal: 'SIGTERM',
            token: 'must-not-be-recorded',
            sessionId: 'private-session-id',
        }, { now }), true);
        assert.equal(writeLifecycleEvent(logFile, 'deactivate', {
            reason: 'session_end',
        }, { now }), true);
        assert.equal(writeLifecycleEvent(logFile, 'unrecognized', {
            reason: 'session_end',
        }, { now }), false);

        const records = readFileSync(logFile, 'utf8').trim().split('\n').map(JSON.parse);
        assert.deepEqual(records.map(({ timestamp, event, reason, signal }) => ({
            timestamp,
            event,
            reason,
            signal,
        })), [
            {
                timestamp: '2026-12-10T16:35:54.000Z',
                event: 'signal',
                reason: 'signal',
                signal: 'SIGTERM',
            },
            {
                timestamp: '2026-12-10T16:35:54.000Z',
                event: 'deactivate',
                reason: 'session_end',
                signal: undefined,
            },
        ]);
        const serialized = JSON.stringify(records);
        assert.equal(serialized.includes('must-not-be-recorded'), false);
        assert.equal(serialized.includes('private-session-id'), false);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
