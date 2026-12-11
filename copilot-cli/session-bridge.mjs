import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
    hasSessionEndpoint,
    readSessionClaimWithRetry,
    sessionNotActiveResponse,
    sessionNotConnectedResponse,
    sessionUnavailableResponse,
    shouldAutoReconnect,
} from './session-claim.mjs';

const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{7,127}$/;
const DEFAULT_RECONNECT_WAIT_MS = 60_000;
const DEFAULT_RECONNECT_POLL_MS = 500;

function defaultExtensionInstalled(environment = process.env) {
    const root = environment.COPILOT_HOME || join(homedir(), '.copilot');
    return existsSync(join(root, 'extensions', 'tenderwriter-copilot', 'extension.mjs'));
}

function disconnectedStatus(extensionInstalled) {
    if (!extensionInstalled) {
        return {
            state: 'not_installed',
            cli_installed: null,
            extension_installed: false,
            authenticated: false,
            session_connected: false,
            auth_mode: 'session',
            message: 'Install the TenderWriter Copilot extension and open an app session.',
        };
    }
    return {
        state: 'not_connected',
        cli_installed: null,
        extension_installed: true,
        authenticated: false,
        session_connected: false,
        auth_mode: 'session',
        message: 'Open a GitHub Copilot app session and connect it to TenderWriter.',
    };
}

function inactiveStatus() {
    return {
        state: 'not_active',
        cli_installed: null,
        extension_installed: true,
        authenticated: false,
        session_connected: false,
        auth_mode: 'session',
        message:
            'Sessione Copilot non attiva: apri la sessione nell’app GitHub Copilot e invoca '
            + 'tenderwriter_copilot_bridge_connect, poi ripeti la richiesta.',
    };
}

function defaultClaimFile(environment = process.env) {
    const root = environment.LOCALAPPDATA
        || environment.XDG_STATE_HOME
        || join(homedir(), '.local', 'state');
    return join(root, 'TenderWriter', 'copilot-bridge.json');
}

function isProcessAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return null;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error?.code === 'EPERM';
    }
}

function isClaimedSessionInactive(claim, isPidAlive = isProcessAlive) {
    if (!claim || !shouldAutoReconnect(claim, claim.sessionId)) return false;
    if (!hasSessionEndpoint(claim) || claim.connected === false) return true;
    return isPidAlive(claim.pid) === false;
}

export function launchCopilotAppSession(sessionId, {
    spawnImpl = spawn,
    onWakeEvent = () => {},
    platform = process.platform,
} = {}) {
    if (platform !== 'win32' || !SESSION_ID_PATTERN.test(sessionId)) {
        throw new Error('copilot_session_wake_unavailable');
    }
    return new Promise((resolve, reject) => {
        const child = spawnImpl('powershell.exe', [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `Start-Process -FilePath 'ghapp://sessions/${sessionId}'`,
        ], {
            stdio: 'ignore',
            windowsHide: false,
        });
        let settled = false;
        const settle = (callback, value) => {
            if (settled) return;
            settled = true;
            callback(value);
        };
        child.once('exit', (code, signal) => {
            onWakeEvent('shell_exit', {
                exitCode: Number.isInteger(code) ? code : null,
                signal: typeof signal === 'string' ? signal : null,
            });
            if (code === 0) {
                settle(resolve);
            } else {
                settle(reject, new Error('copilot_session_wake_shell_failed'));
            }
        });
        child.once('error', (error) => {
            onWakeEvent('dispatch_failed', {
                errorCode: typeof error?.code === 'string' ? error.code : 'unknown',
            });
            settle(reject, error);
        });
    });
}

function sleep(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export function createSessionBridgeProxy({
    claimFile = process.env.TENDERWRITER_COPILOT_BRIDGE_FILE || defaultClaimFile(),
    fetchImpl = globalThis.fetch,
    readClaimImpl = (path) => readSessionClaimWithRetry(path),
    extensionInstalled = defaultExtensionInstalled,
    wakeSession,
    spawnImpl = spawn,
    onWakeEvent = (event, details = {}) => {
        console.info('Copilot app session wake', { event, ...details });
    },
    reconnectWaitMs = DEFAULT_RECONNECT_WAIT_MS,
    reconnectPollMs = DEFAULT_RECONNECT_POLL_MS,
    now = Date.now,
    sleepImpl = sleep,
    isPidAlive = isProcessAlive,
} = {}) {
    const reconnecting = new Map();
    const wake = wakeSession || ((sessionId) => launchCopilotAppSession(sessionId, {
        spawnImpl,
        onWakeEvent,
    }));

    function currentClaim() {
        return readClaimImpl(claimFile);
    }

    async function readResponse(url, { method = 'GET', body, token, timeoutMs = 5_000 } = {}) {
        const response = await fetchImpl(url, {
            method,
            headers: {
                authorization: `Bearer ${token}`,
                ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(timeoutMs),
        });
        let payload;
        try {
            payload = await response.json();
        } catch {
            payload = {};
        }
        return { status: response.status, payload };
    }

    async function isListening(claim) {
        if (!claim || !hasSessionEndpoint(claim)) return false;
        try {
            const health = await readResponse(`http://127.0.0.1:${claim.port}/health`, {
                token: claim.token,
                timeoutMs: 1_500,
            });
            return health.status === 200 && health.payload?.session_connected === true;
        } catch {
            return false;
        }
    }

    async function wakeAndWait(sessionId) {
        if (reconnecting.has(sessionId)) return reconnecting.get(sessionId);

        const wakeAttemptId = randomUUID();
        const attempt = (async () => {
            try {
                onWakeEvent('requested', { attemptId: wakeAttemptId });
                await wake(sessionId);
            } catch {
                onWakeEvent('request_failed', { attemptId: wakeAttemptId });
                return null;
            }

            const deadline = now() + reconnectWaitMs;
            while (now() < deadline) {
                await sleepImpl(Math.min(reconnectPollMs, Math.max(1, deadline - now())));
                const claim = currentClaim();
                if (
                    claim?.sessionId === sessionId
                    && hasSessionEndpoint(claim)
                    && claim.connected !== false
                    && isPidAlive(claim.pid) !== false
                    && await isListening(claim)
                ) {
                    onWakeEvent('reconnected', { attemptId: wakeAttemptId });
                    return claim;
                }
            }
            onWakeEvent('reconnect_timeout', { attemptId: wakeAttemptId });
            return null;
        })().finally(() => {
            reconnecting.delete(sessionId);
        });

        reconnecting.set(sessionId, attempt);
        return attempt;
    }

    async function request(
        path,
        {
            method = 'GET',
            body,
            timeoutMs = 5_000,
            wakeIfInactive = false,
        } = {},
    ) {
        const requestStartedAt = now();
        let claim = currentClaim();
        if (!claim) return sessionNotConnectedResponse();

        if (!hasSessionEndpoint(claim) || isClaimedSessionInactive(claim)) {
            if (wakeIfInactive && shouldAutoReconnect(claim, claim.sessionId)) {
                claim = await wakeAndWait(claim.sessionId);
                if (!claim) return sessionNotActiveResponse();
            } else {
                return shouldAutoReconnect(claim, claim.sessionId)
                    ? sessionNotActiveResponse()
                    : sessionNotConnectedResponse();
            }
        }

        const remainingTimeoutMs = Math.max(1_000, timeoutMs - (now() - requestStartedAt));
        try {
            return await readResponse(`http://127.0.0.1:${claim.port}${path}`, {
                method,
                body,
                token: claim.token,
                timeoutMs: remainingTimeoutMs,
            });
        } catch {
            const latestClaim = currentClaim();
            if (
                latestClaim?.sessionId === claim.sessionId
                && hasSessionEndpoint(latestClaim)
                && latestClaim.port !== claim.port
                && isPidAlive(latestClaim.pid) !== false
            ) {
                try {
                    return await readResponse(
                        `http://127.0.0.1:${latestClaim.port}${path}`,
                        {
                            method,
                            body,
                            token: latestClaim.token,
                            timeoutMs: remainingTimeoutMs,
                        },
                    );
                } catch {
                    // Fall through to the safe inactive response below.
                }
            }
            return isClaimedSessionInactive(latestClaim, isPidAlive)
                || (
                    shouldAutoReconnect(latestClaim, latestClaim?.sessionId)
                    && !(await isListening(latestClaim))
                )
                ? sessionNotActiveResponse()
                : sessionUnavailableResponse();
        }
    }

    async function status() {
        const claim = currentClaim();
        if (!claim) return disconnectedStatus(extensionInstalled());
        if (isClaimedSessionInactive(claim, isPidAlive)) return inactiveStatus();
        if (!hasSessionEndpoint(claim)) {
            return shouldAutoReconnect(claim, claim.sessionId)
                ? inactiveStatus()
                : disconnectedStatus(true);
        }

        const result = await request('/status', { timeoutMs: 3_000 });
        if (
            result.status !== 200
            || result.payload?.state !== 'connected'
            || result.payload?.authenticated !== true
        ) {
            if (result.payload?.error?.code === 'copilot_session_not_active') {
                return inactiveStatus();
            }
            return isClaimedSessionInactive(currentClaim(), isPidAlive)
                ? inactiveStatus()
                : {
                    ...disconnectedStatus(true),
                    state: 'error',
                    message: 'Copilot app session is not responding. Reopen it in the GitHub Copilot app.',
                };
        }
        return {
            state: 'connected',
            cli_installed: null,
            extension_installed: true,
            authenticated: true,
            session_connected: true,
            auth_mode: 'session',
            message: 'GitHub Copilot app session is connected.',
        };
    }

    return {
        currentClaim,
        request,
        status,
    };
}
