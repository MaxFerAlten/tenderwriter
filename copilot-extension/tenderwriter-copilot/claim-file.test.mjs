import assert from 'node:assert/strict';
import {
    existsSync,
    mkdtempSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { readClaimFileWithRetry, writeClaimFile } from './claim-file.mjs';

function makeTempDirectory() {
    return mkdtempSync(join(tmpdir(), 'tenderwriter-claim-write-'));
}

test('retries a partially written claim before returning it to the watcher', () => {
    const claim = {
        sessionId: 'session-12345678',
        port: 57102,
        connected: true,
        autoReconnect: true,
    };
    let reads = 0;
    const result = readClaimFileWithRetry('claim.json', {
        readFile: () => {
            reads += 1;
            return reads === 1 ? '{"sessionId":' : JSON.stringify(claim);
        },
        sleep: () => {},
    });
    assert.deepEqual(result, claim);
    assert.equal(reads, 2);
});

test('ignores malformed and missing claims after bounded reads', () => {
    let reads = 0;
    const result = readClaimFileWithRetry('claim.json', {
        readFile: () => {
            reads += 1;
            throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
        },
        attempts: 3,
        backoffMs: [1, 2],
        sleep: () => {},
    });

    assert.equal(result, null);
    assert.equal(reads, 3);
    assert.equal(readClaimFileWithRetry('claim.json', {
        readFile: () => '{"sessionId":"session-12345678"}',
    }), null);

    let missingReads = 0;
    const recovered = readClaimFileWithRetry('claim.json', {
        readFile: () => {
            missingReads += 1;
            if (missingReads === 1) {
                throw Object.assign(new Error('file temporarily missing'), { code: 'ENOENT' });
            }
            return '{"sessionId":"session-12345678","port":57102,"connected":true}';
        },
        sleep: () => {},
    });
    assert.equal(recovered.port, 57102);
    assert.equal(missingReads, 2);
});

test('retries transient EPERM rename failures then atomically replaces the claim', () => {
    const directory = makeTempDirectory();
    const claimFile = join(directory, 'copilot-bridge.json');
    const nextClaim = {
        sessionId: 'session-12345678',
        port: 57102,
        token: 'private-test-token-'.padEnd(64, 'x'),
        connected: true,
        autoReconnect: true,
    };
    writeFileSync(claimFile, JSON.stringify({ sessionId: nextClaim.sessionId, connected: false }));
    let renameCalls = 0;
    const fs = {
        existsSync,
        mkdirSync,
        readFileSync,
        renameSync(source, destination) {
            renameCalls += 1;
            if (renameCalls <= 2) {
                throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
            }
            renameSync(source, destination);
        },
        unlinkSync,
        writeFileSync,
    };

    try {
        const result = writeClaimFile(claimFile, nextClaim, {
            fs,
            sleep: () => {},
            renameBackoffMs: [1, 2],
            writeBackoffMs: [],
            temporarySuffix: 'test',
        });
        const persisted = JSON.parse(readFileSync(claimFile, 'utf8'));
        assert.equal(result.method, 'rename');
        assert.equal(renameCalls, 3);
        assert.equal(persisted.connected, true);
        assert.equal(persisted.port, 57102);
        assert.equal(persisted.token, nextClaim.token);
        assert.deepEqual(readdirSync(directory), ['copilot-bridge.json']);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test('falls back to a verified direct write after persistent EPERM and removes the temp file', () => {
    const directory = makeTempDirectory();
    const claimFile = join(directory, 'copilot-bridge.json');
    const nextClaim = {
        sessionId: 'session-12345678',
        port: 57103,
        token: 'private-test-token-'.padEnd(64, 'y'),
        connected: true,
        autoReconnect: true,
    };
    writeFileSync(claimFile, JSON.stringify({ sessionId: nextClaim.sessionId, connected: false }));
    let renameCalls = 0;
    let directWriteCalls = 0;
    const fs = {
        existsSync,
        mkdirSync,
        readFileSync,
        renameSync() {
            renameCalls += 1;
            throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
        },
        unlinkSync,
        writeFileSync(path, data, options) {
            if (path === claimFile) directWriteCalls += 1;
            writeFileSync(path, data, options);
        },
    };

    try {
        const result = writeClaimFile(claimFile, nextClaim, {
            fs,
            sleep: () => {},
            renameBackoffMs: [1, 2],
            writeBackoffMs: [1],
            temporarySuffix: 'fallback-test',
        });

        test('does not expose claim values in a failed-write error', () => {
            const directory = makeTempDirectory();
            const claimFile = join(directory, 'copilot-bridge.json');
            const token = 'private-test-token-'.padEnd(64, 'z');

            try {
                assert.throws(
                    () => writeClaimFile(claimFile, { sessionId: 'session-12345678', token }, {
                        fs: {
                            existsSync,
                            mkdirSync,
                            readFileSync,
                            renameSync() {
                                throw Object.assign(new Error(token), { code: 'EPERM' });
                            },
                            unlinkSync,
                            writeFileSync() {
                                throw Object.assign(new Error(token), { code: 'EBUSY' });
                            },
                        },
                        sleep: () => {},
                        renameBackoffMs: [],
                        writeBackoffMs: [],
                        temporarySuffix: 'failed-test',
                    }),
                    (error) => {
                        assert.equal(error.message, 'copilot_claim_write_failed:EBUSY');
                        assert.equal(error.message.includes(token), false);
                        return true;
                    },
                );
                assert.deepEqual(readdirSync(directory), []);
            } finally {
                rmSync(directory, { recursive: true, force: true });
            }
        });
        const persisted = JSON.parse(readFileSync(claimFile, 'utf8'));
        assert.equal(result.method, 'direct');
        assert.equal(renameCalls, 3);
        assert.equal(directWriteCalls, 1);
        assert.deepEqual(persisted, nextClaim);
        assert.deepEqual(readdirSync(directory), ['copilot-bridge.json']);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
