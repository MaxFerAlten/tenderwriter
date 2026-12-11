import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const RETRYABLE_FILE_ERRORS = new Set([
    'EACCES',
    'EBUSY',
    'EAGAIN',
    'EPERM',
    'EMFILE',
    'ENFILE',
]);
const RETRYABLE_READ_ERRORS = new Set([...RETRYABLE_FILE_ERRORS, 'ENOENT']);
const DEFAULT_RENAME_BACKOFF_MS = [15, 30, 60, 100];
const DEFAULT_WRITE_BACKOFF_MS = [15, 30, 60];

function sleepSync(milliseconds) {
    if (milliseconds <= 0) return;
    const shared = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(shared, 0, 0, milliseconds);
}

function isValidClaimRecord(claim) {
    if (
        !claim
        || typeof claim !== 'object'
        || Array.isArray(claim)
        || typeof claim.sessionId !== 'string'
        || !claim.sessionId
        || !Object.hasOwn(claim, 'port')
    ) {
        return false;
    }

    return claim.port === null
        || (Number.isInteger(claim.port) && claim.port > 0 && claim.port <= 65535);
}

function isRetryable(error) {
    return RETRYABLE_FILE_ERRORS.has(error?.code);
}

export function readClaimFileWithRetry(claimFile, {
    readFile = readFileSync,
    attempts = 4,
    backoffMs = [10, 20, 40],
    sleep = sleepSync,
} = {}) {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
            const claim = JSON.parse(readFile(claimFile, 'utf8'));
            return isValidClaimRecord(claim) ? claim : null;
        } catch (error) {
            const transientError = error instanceof SyntaxError
                || RETRYABLE_READ_ERRORS.has(error?.code);
            const delay = backoffMs[attempt];
            if (!transientError || delay === undefined) return null;
            sleep(delay);
        }
    }
    return null;
}

function isSameClaim(path, serialized, fs) {
    try {
        const expected = JSON.stringify(JSON.parse(serialized));
        return JSON.stringify(JSON.parse(fs.readFileSync(path, 'utf8'))) === expected;
    } catch {
        return false;
    }
}

function removeTemporaryFile(path, fs) {
    try {
        if (fs.existsSync(path)) fs.unlinkSync(path);
    } catch {
        // The orphan is harmless and remains isolated from the active claim path.
    }
}

function throwSafeClaimWriteError(error, operation) {
    const wrapped = new Error(`copilot_claim_write_failed:${error?.code || 'UNKNOWN'}`);
    wrapped.code = error?.code || 'UNKNOWN';
    wrapped.operation = operation;
    return wrapped;
}

export function writeClaimFile(claimFile, claim, {
    fs = { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync },
    sleep = sleepSync,
    renameBackoffMs = DEFAULT_RENAME_BACKOFF_MS,
    writeBackoffMs = DEFAULT_WRITE_BACKOFF_MS,
    temporarySuffix = randomUUID(),
} = {}) {
    const serialized = JSON.stringify(claim, null, 2);
    const temporaryFile = `${claimFile}.${temporarySuffix}.tmp`;
    fs.mkdirSync(dirname(claimFile), { recursive: true });

    try {
        fs.writeFileSync(temporaryFile, serialized, { encoding: 'utf8', mode: 0o600 });
    } catch (error) {
        removeTemporaryFile(temporaryFile, fs);
        throw throwSafeClaimWriteError(error, 'temporary_write');
    }

    let renameError;
    let renameRetries = 0;
    try {
        for (const delay of [0, ...renameBackoffMs]) {
            if (delay) sleep(delay);
            try {
                fs.renameSync(temporaryFile, claimFile);
            } catch (error) {
                renameError = error;
                if (!isRetryable(error)) {
                    throw throwSafeClaimWriteError(error, 'rename');
                }
                renameRetries += 1;
                continue;
            }
            if (isSameClaim(claimFile, serialized, fs)) {
                return { method: 'rename', retries: renameRetries };
            }
            renameError = Object.assign(new Error('claim verification failed'), { code: 'EIO' });
            break;
        }

        let directError;
        let directRetries = 0;
        for (const delay of [0, ...writeBackoffMs]) {
            if (delay) sleep(delay);
            try {
                fs.writeFileSync(claimFile, serialized, {
                    encoding: 'utf8',
                    mode: 0o600,
                    flag: 'w',
                });
                if (!isSameClaim(claimFile, serialized, fs)) {
                    throw Object.assign(new Error('claim verification failed'), { code: 'EIO' });
                }
                return { method: 'direct', retries: renameRetries + directRetries };
            } catch (error) {
                directError = error;
                if (!isRetryable(error) && error?.code !== 'EIO') {
                    throw throwSafeClaimWriteError(error, 'direct_write');
                }
                directRetries += 1;
            }
        }

        throw throwSafeClaimWriteError(directError || renameError, 'verified_fallback');
    } finally {
        removeTemporaryFile(temporaryFile, fs);
    }
}
