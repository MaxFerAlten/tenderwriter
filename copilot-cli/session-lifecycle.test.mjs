import test from 'node:test';
import assert from 'node:assert/strict';

import { sendAndDisconnect } from './session-lifecycle.mjs';

test('disconnects SDK session after a successful response', async () => {
    let disconnected = false;
    const session = {
        async sendAndWait(request, timeout) {
            assert.deepEqual(request, { prompt: 'Reply OK' });
            assert.equal(timeout, 120_000);
            return { data: { content: 'OK' } };
        },
        async disconnect() {
            disconnected = true;
        },
    };

    const result = await sendAndDisconnect(session, 'Reply OK', 120_000);

    assert.deepEqual(result, { data: { content: 'OK' } });
    assert.equal(disconnected, true);
});

test('disconnects session without masking the original Copilot 403', async () => {
    let disconnected = false;
    const upstreamError = Object.assign(
        new Error('not authorized to use this Copilot feature'),
        { code: -32603 },
    );
    const session = {
        async sendAndWait() {
            throw upstreamError;
        },
        async disconnect() {
            disconnected = true;
        },
    };

    await assert.rejects(
        sendAndDisconnect(session, 'Reply OK', 120_000),
        (error) => error === upstreamError,
    );
    assert.equal(disconnected, true);
});
