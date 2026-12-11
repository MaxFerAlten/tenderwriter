import assert from 'node:assert/strict';
import test from 'node:test';

import {
    createConnectedClaim,
    createStoppedClaim,
    reconnectClaimedSession,
    shouldDeactivateBridgeForClaim,
    shouldReconnectToSession,
} from './claim-lifecycle.mjs';

test('only deactivates for a valid claim that changes the connected owner or port', () => {
    assert.equal(
        shouldDeactivateBridgeForClaim(null, 'current-session-123', 57102),
        false,
    );
    assert.equal(
        shouldDeactivateBridgeForClaim({ sessionId: 'current-session-123' }, 'current-session-123', 57102),
        false,
    );
    assert.equal(
        shouldDeactivateBridgeForClaim({
            sessionId: 'current-session-123',
            port: 57102,
        }, 'current-session-123', 57102),
        false,
    );
    assert.equal(
        shouldDeactivateBridgeForClaim({
            sessionId: 'current-session-123',
            port: null,
        }, 'current-session-123', 57102),
        true,
    );
    assert.equal(
        shouldDeactivateBridgeForClaim({
            sessionId: 'another-session-456',
            port: 57102,
        }, 'current-session-123', 57102),
        true,
    );
    assert.equal(
        shouldDeactivateBridgeForClaim({
            sessionId: 'current-session-123',
            port: 57103,
        }, 'current-session-123', 57102),
        true,
    );
});

test('keeps auto-reconnect intent while stopping and rotates endpoint on startup', async () => {
    const original = {
        sessionId: 'current-session-123',
        port: 57102,
        token: 'old-private-token'.padEnd(64, 'x'),
        pid: 9232,
        connected: true,
        autoReconnect: true,
    };
    const stopped = createStoppedClaim(original, '2026-12-09T17:59:00Z', 'session_end');

    assert.equal(stopped.sessionId, original.sessionId);
    assert.equal(stopped.connected, false);
    assert.equal(stopped.autoReconnect, true);
    assert.equal(stopped.port, null);
    assert.equal(stopped.token, null);
    assert.equal(stopped.stopReason, 'session_end');
    assert.equal(shouldReconnectToSession(stopped, original.sessionId), true);

    let connectCalls = 0;
    const outcome = await reconnectClaimedSession({
        claim: stopped,
        sessionId: original.sessionId,
        connect: async () => {
            connectCalls += 1;
            return 61234;
        },
    });

    const connected = createConnectedClaim(stopped, {
        sessionId: original.sessionId,
        port: outcome.port,
        token: 'new-private-token'.padEnd(64, 'y'),
        pid: 10001,
        version: 'test',
    });
    assert.equal(connectCalls, 1);
    assert.equal(outcome.connected, true);
    assert.equal(connected.connected, true);
    assert.equal(connected.autoReconnect, true);
    assert.equal(connected.port, 61234);
    assert.equal(connected.stopReason, undefined);
    assert.notEqual(connected.token, original.token);
});

test('records only the supported nonsecret stop reasons', () => {
    const claim = {
        sessionId: 'current-session-123',
        port: 57102,
        token: 'private-test-token'.padEnd(64, 'x'),
        connected: true,
        autoReconnect: true,
    };

    assert.equal(createStoppedClaim(claim, '2026-12-10T16:19:39Z', 'exit').stopReason, 'exit');
    assert.equal(
        createStoppedClaim(claim, '2026-12-10T16:19:39Z', 'claim_changed').stopReason,
        'claim_changed',
    );
    assert.equal(
        createStoppedClaim(claim, '2026-12-10T16:19:39Z', 'signal').stopReason,
        'signal',
    );
    assert.equal(
        createStoppedClaim(claim, '2026-12-10T16:19:39Z', 'private-value').stopReason,
        'unknown',
    );
});

test('does not reconnect a different session or an explicitly disconnected session', async () => {
    const stopped = createStoppedClaim({
        sessionId: 'current-session-123',
        port: 57102,
        token: 'old-private-token'.padEnd(64, 'x'),
        autoReconnect: true,
    });
    let connectCalls = 0;

    const otherSession = await reconnectClaimedSession({
        claim: stopped,
        sessionId: 'another-session-456',
        connect: async () => {
            connectCalls += 1;
            return 61234;
        },
    });
    const optedOut = await reconnectClaimedSession({
        claim: { ...stopped, autoReconnect: false },
        sessionId: stopped.sessionId,
        connect: async () => {
            connectCalls += 1;
            return 61234;
        },
    });

    assert.deepEqual(otherSession, { connected: false, port: null });
    assert.deepEqual(optedOut, { connected: false, port: null });
    assert.equal(connectCalls, 0);
});
