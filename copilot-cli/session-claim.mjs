import { readFileSync } from 'node:fs';

function hasEndpoint(claim) {
    return Number.isInteger(claim?.port)
        && claim.port > 0
        && claim.port <= 65535
        && typeof claim.token === 'string'
        && claim.token.length >= 48;
}

const RETRYABLE_READ_ERRORS = new Set([
    'EACCES',
    'EBUSY',
    'EAGAIN',
    'EPERM',
    'EMFILE',
    'ENFILE',
]);

function sleepSync(milliseconds) {
    if (milliseconds <= 0) return;
    const shared = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(shared, 0, 0, milliseconds);
}

export function readSessionClaim(path, readFile, {
    attempts = 4,
    backoffMs = [10, 20, 40],
    sleep = sleepSync,
} = {}) {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
            const claim = JSON.parse(readFile(path, 'utf8'));
            if (!claim || typeof claim !== 'object' || typeof claim.sessionId !== 'string') {
                return null;
            }
            if (hasEndpoint(claim) || shouldAutoReconnect(claim, claim.sessionId)) return claim;
            return null;
        } catch (error) {
            const transientLock = RETRYABLE_READ_ERRORS.has(error?.code);
            const transientParse = error instanceof SyntaxError;
            const delay = backoffMs[attempt];
            if ((!transientLock && !transientParse) || delay === undefined) return null;
            sleep(delay);
        }
    }
    return null;
}

export function readSessionClaimWithRetry(path, {
    readFile = readFileSync,
    attempts = 4,
    backoffMs = [10, 20, 40],
    sleep = sleepSync,
} = {}) {
    return readSessionClaim(path, readFile, { attempts, backoffMs, sleep });
}

export function shouldAutoReconnect(claim, sessionId) {
    if (!claim || typeof claim.sessionId !== 'string' || claim.sessionId !== sessionId) {
        return false;
    }
    if (claim.autoReconnect === false) return false;
    return claim.autoReconnect === true
        || typeof claim.stoppedAt === 'string'
        || (claim.connected !== false && hasEndpoint(claim));
}

export function hasSessionEndpoint(claim) {
    return hasEndpoint(claim);
}

export function sessionNotConnectedResponse() {
    return {
        status: 503,
        payload: {
            error: {
                code: 'copilot_session_not_connected',
                message: 'Copilot app session is not connected. Connect it from the Copilot app.',
            },
        },
    };
}

export function sessionNotActiveResponse() {
    return {
        status: 503,
        payload: {
            error: {
                code: 'copilot_session_not_active',
                message: 'Copilot app session is not active. Reopen it in the GitHub Copilot app.',
            },
        },
    };
}

export function sessionUnavailableResponse() {
    return {
        status: 503,
        payload: {
            error: {
                code: 'copilot_session_unavailable',
                message: 'Copilot app session is not responding. Reopen it in the GitHub Copilot app.',
            },
        },
    };
}
