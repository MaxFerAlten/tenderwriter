import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createCopilotSessionBridge } from '../copilot-extension/tenderwriter-copilot/bridge.mjs';
import {
    createConnectedClaim,
    createStoppedClaim,
    reconnectClaimedSession,
} from '../copilot-extension/tenderwriter-copilot/claim-lifecycle.mjs';
import { createSessionBridgeProxy, launchCopilotAppSession } from './session-bridge.mjs';

function withClaim(claim, run, fetchImpl) {
    const directory = mkdtempSync(join(tmpdir(), 'tenderwriter-session-bridge-'));
    const claimFile = join(directory, 'claim.json');
    writeFileSync(claimFile, JSON.stringify(claim), 'utf8');
    const proxy = createSessionBridgeProxy({ claimFile, fetchImpl });
    return Promise.resolve(run(proxy)).finally(() => rmSync(directory, { recursive: true, force: true }));
}

test('reports a clear disconnected status when there is no app-session claim', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'tenderwriter-session-bridge-'));
    try {
        const proxy = createSessionBridgeProxy({
            claimFile: join(directory, 'missing.json'),
            extensionInstalled: () => true,
            fetchImpl: async () => {
                throw new Error('must not fetch without a claim');
            },
        });
        const status = await proxy.status();
        assert.equal(status.state, 'not_connected');
        assert.equal(status.authenticated, false);
        assert.equal(status.session_connected, false);
        assert.equal(status.auth_mode, 'session');
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test('dispatches the session URI through ShellExecute in the interactive desktop', async () => {
    let launch;
    const wakeEvents = [];
    const processStub = new EventEmitter();
    processStub.unref = () => {};
    const result = launchCopilotAppSession('private-session-id', {
        platform: 'win32',
        spawnImpl: (command, args, options) => {
            launch = { command, args, options };
            queueMicrotask(() => processStub.emit('spawn'));
            return processStub;
        },
        onWakeEvent: (event, details = {}) => wakeEvents.push({ event, details }),
    });
    queueMicrotask(() => processStub.emit('exit', 0, null));
    await result;

    assert.equal(launch.command, 'powershell.exe');
    assert.deepEqual(launch.args.slice(0, 3), [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
    ]);
    assert.equal(
        launch.args[3],
        "Start-Process -FilePath 'ghapp://sessions/private-session-id'",
    );
    assert.equal(launch.options.detached, undefined);
    assert.equal(launch.options.windowsHide, false);
    assert.deepEqual(wakeEvents, [{ event: 'shell_exit', details: { exitCode: 0, signal: null } }]);
    assert.equal(JSON.stringify(wakeEvents).includes('private-session-id'), false);
});

test('does not attempt a deep link outside Windows or for an invalid session id', async () => {
    let spawnCalls = 0;
    const spawnImpl = () => {
        spawnCalls += 1;
        return new EventEmitter();
    };

    assert.throws(
        () => launchCopilotAppSession('valid-session-123', { platform: 'linux', spawnImpl }),
        /copilot_session_wake_unavailable/,
    );
    assert.throws(
        () => launchCopilotAppSession('../other-session', { platform: 'win32', spawnImpl }),
        /copilot_session_wake_unavailable/,
    );
    assert.equal(spawnCalls, 0);
});

test('reports ShellExecute failure when the URI handler process exits nonzero', async () => {
    const processStub = new EventEmitter();
    const errors = [];
    processStub.unref = () => {};
    const attempt = launchCopilotAppSession('private-session-id', {
        platform: 'win32',
        spawnImpl: () => {
            queueMicrotask(() => processStub.emit('exit', 1, null));
            return processStub;
        },
        onWakeEvent: (event, details = {}) => errors.push({ event, details }),
    });

    await assert.rejects(attempt, /copilot_session_wake_shell_failed/);
    assert.deepEqual(errors, [{ event: 'shell_exit', details: { exitCode: 1, signal: null } }]);
});

test('forwards only to loopback with the claim token and returns a sanitized status', async () => {
    const token = 'local-session-token-'.padEnd(64, 'x');
    let captured;
    await withClaim(
        { sessionId: 'private-session-id', port: 43210, token },
        async (proxy) => {
            const status = await proxy.status();
            assert.deepEqual(status, {
                state: 'connected',
                cli_installed: null,
                extension_installed: true,
                authenticated: true,
                session_connected: true,
                auth_mode: 'session',
                message: 'GitHub Copilot app session is connected.',
            });
            assert.equal(JSON.stringify(status).includes(token), false);
            assert.equal(JSON.stringify(status).includes('private-session-id'), false);
        },
        async (url, init) => {
            captured = { url, init };
            return new Response(JSON.stringify({
                state: 'connected',
                authenticated: true,
                sessionId: 'private-session-id',
                token: 'must-not-forward',
            }), { status: 200 });
        },
    );
    assert.equal(captured.url, 'http://127.0.0.1:43210/status');
    assert.equal(captured.init.headers.authorization, `Bearer ${token}`);
});

test('reports an inactive saved session when its claimed extension is no longer listening', async () => {
    await withClaim(
        { sessionId: 'private-session-id', port: 43210, token: 'local-session-token-'.padEnd(64, 'x') },
        async (proxy) => {
            const status = await proxy.status();
            assert.equal(status.state, 'not_active');
            assert.equal(status.session_connected, false);
            assert.match(status.message, /invoca tenderwriter_copilot_bridge_connect/i);
        },
        async () => {
            throw new Error('connection refused');
        },
    );
});

test('reports an inactive saved session distinctly from a session never connected', async () => {
    await withClaim(
        {
            sessionId: 'private-session-id',
            port: null,
            token: null,
            pid: null,
            connected: false,
            autoReconnect: true,
            stoppedAt: new Date().toISOString(),
        },
        async (proxy) => {
            const status = await proxy.status();
            assert.equal(status.state, 'not_active');
            assert.equal(status.session_connected, false);
            assert.match(status.message, /invoca tenderwriter_copilot_bridge_connect/);

            const result = await proxy.request('/v1/chat/completions');
            assert.equal(result.status, 503);
            assert.equal(result.payload.error.code, 'copilot_session_not_active');
        },
        async () => {
            throw new Error('must not fetch without an active endpoint');
        },
    );
});

test('rereads the claim for every request and follows a rotated local port/token', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'tenderwriter-session-bridge-'));
    const claimFile = join(directory, 'claim.json');
    let captured = [];
    try {
        writeFileSync(claimFile, JSON.stringify({
            sessionId: 'private-session-id',
            port: 43210,
            token: 'old-session-token-'.padEnd(64, 'x'),
            pid: process.pid,
            connected: true,
            autoReconnect: true,
        }));
        const proxy = createSessionBridgeProxy({
            claimFile,
            extensionInstalled: () => true,
            fetchImpl: async (url, init) => {
                captured.push({ url, authorization: init.headers.authorization });
                return new Response(JSON.stringify({ state: 'connected', authenticated: true }), { status: 200 });
            },
        });

        await proxy.status();
        writeFileSync(claimFile, JSON.stringify({
            sessionId: 'private-session-id',
            port: 43211,
            token: 'new-session-token-'.padEnd(64, 'y'),
            pid: process.pid,
            connected: true,
            autoReconnect: true,
        }));
        await proxy.status();

        assert.deepEqual(captured.map((item) => item.url), [
            'http://127.0.0.1:43210/status',
            'http://127.0.0.1:43211/status',
        ]);
        assert.equal(captured[0].authorization, `Bearer ${'old-session-token-'.padEnd(64, 'x')}`);
        assert.equal(captured[1].authorization, `Bearer ${'new-session-token-'.padEnd(64, 'y')}`);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test('a chat request wakes a saved Copilot app session and completes after automatic extension reconnect', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'tenderwriter-session-restart-'));
    const claimFile = join(directory, 'claim.json');
    const sessionId = 'private-session-id';
    const oldClaim = {
        sessionId,
        port: 43210,
        token: 'old-session-token-'.padEnd(64, 'x'),
        pid: 99999999,
        connected: true,
        autoReconnect: true,
    };
    const stoppedClaim = createStoppedClaim(oldClaim);
    assert.equal(stoppedClaim.sessionId, sessionId);
    assert.equal(stoppedClaim.port, null);
    assert.equal(stoppedClaim.token, null);
    assert.equal(stoppedClaim.autoReconnect, true);
    const legacyStoppedClaim = { ...stoppedClaim };
    delete legacyStoppedClaim.autoReconnect;
    writeFileSync(claimFile, JSON.stringify(legacyStoppedClaim));

    const fakeSession = {
        sendAndWait: async () => ({ data: { content: 'Copilot answer' } }),
        abort: async () => {},
        on: () => {},
    };
    const bridge = createCopilotSessionBridge(fakeSession);
    let wakeCount = 0;
    let activeEndpoint;
    const proxy = createSessionBridgeProxy({
        claimFile,
        extensionInstalled: () => true,
        reconnectWaitMs: 200,
        reconnectPollMs: 1,
        wakeSession: async (receivedSessionId) => {
            assert.equal(receivedSessionId, sessionId);
            wakeCount += 1;
            const reconnect = await reconnectClaimedSession({
                claim: JSON.parse(readFileSync(claimFile, 'utf8')),
                sessionId,
                connect: async () => {
                    activeEndpoint = await bridge.listen();
                    writeFileSync(claimFile, JSON.stringify(createConnectedClaim(legacyStoppedClaim, {
                        sessionId,
                        port: activeEndpoint.port,
                        token: activeEndpoint.token,
                        pid: process.pid,
                        version: '1.0.1',
                    })));
                    return activeEndpoint.port;
                },
            });
            assert.equal(reconnect.connected, true);
        },
    });

    try {
        const response = await proxy.request('/v1/chat/completions', {
            method: 'POST',
            body: { messages: [{ role: 'user', content: 'test' }] },
            timeoutMs: 2_000,
            wakeIfInactive: true,
        });
        assert.equal(wakeCount, 1);
        assert.equal(response.status, 200);
        assert.equal(response.payload.choices[0].message.content, 'Copilot answer');
        assert.equal((await proxy.status()).state, 'connected');
    } finally {
        await bridge.close();
        rmSync(directory, { recursive: true, force: true });
    }
});
