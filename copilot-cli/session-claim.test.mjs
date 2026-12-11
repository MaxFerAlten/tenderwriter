import assert from 'node:assert/strict';
import test from 'node:test';

import { readSessionClaimWithRetry } from './session-claim.mjs';

const activeClaim = {
    sessionId: 'private-session-id',
    port: 43210,
    token: 'private-token-'.padEnd(64, 'x'),
    connected: true,
    autoReconnect: true,
};

test('retries transient Windows access errors and returns a fresh claim', () => {
    let reads = 0;
    const delays = [];
    const claim = readSessionClaimWithRetry('claim.json', {
        attempts: 4,
        backoffMs: [5, 10, 20],
        sleep: (delay) => delays.push(delay),
        readFile: () => {
            reads += 1;
            if (reads < 3) throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
            return JSON.stringify(activeClaim);
        },
    });

    assert.deepEqual(claim, activeClaim);
    assert.equal(reads, 3);
    assert.deepEqual(delays, [5, 10]);
});

test('retries a partially written JSON claim before accepting the replacement', () => {
    let reads = 0;
    const delays = [];
    const claim = readSessionClaimWithRetry('claim.json', {
        attempts: 4,
        backoffMs: [1, 2, 3],
        sleep: (delay) => delays.push(delay),
        readFile: () => {
            reads += 1;
            if (reads === 1) return '{"sessionId":';
            return JSON.stringify(activeClaim);
        },
    });

    assert.deepEqual(claim, activeClaim);
    assert.equal(reads, 2);
    assert.deepEqual(delays, [1]);
});

test('returns no claim after bounded retries when lock persists', () => {
    let reads = 0;
    const delays = [];
    const claim = readSessionClaimWithRetry('claim.json', {
        attempts: 3,
        backoffMs: [1, 2],
        sleep: (delay) => delays.push(delay),
        readFile: () => {
            reads += 1;
            throw Object.assign(new Error('sharing violation'), { code: 'EBUSY' });
        },
    });

    assert.equal(claim, null);
    assert.equal(reads, 3);
    assert.deepEqual(delays, [1, 2]);
});

test('relay file reader survives both EPERM and a transient partial JSON replacement', () => {
    let reads = 0;
    const delays = [];
    const claim = readSessionClaimWithRetry('claim.json', {
        attempts: 4,
        backoffMs: [2, 4, 8],
        sleep: (delay) => delays.push(delay),
        readFile: () => {
            reads += 1;
            if (reads === 1) throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
            if (reads === 2) return '{"sessionId":';
            return JSON.stringify({
                sessionId: 'private-session-id',
                port: 43210,
                token: 'private-token-'.padEnd(64, 'x'),
                connected: true,
                autoReconnect: true,
            });
        },
    });

    assert.equal(claim.sessionId, 'private-session-id');
    assert.equal(claim.port, 43210);
    assert.equal(reads, 3);
    assert.deepEqual(delays, [2, 4]);
});
