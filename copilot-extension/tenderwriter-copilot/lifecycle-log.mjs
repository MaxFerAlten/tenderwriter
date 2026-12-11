import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const EVENTS = new Set(['deactivate', 'claim_change', 'exit', 'signal']);
const REASONS = new Set(['exit', 'signal', 'session_end', 'claim_changed', 'unknown']);
const SIGNALS = new Set(['SIGINT', 'SIGTERM']);

export function writeLifecycleEvent(logFile, event, details = {}, {
    fs = { appendFileSync, mkdirSync },
    now = () => new Date(),
} = {}) {
    if (!EVENTS.has(event)) return false;
    const record = {
        timestamp: now().toISOString(),
        event,
        pid: process.pid,
    };
    if (REASONS.has(details.reason)) record.reason = details.reason;
    if (SIGNALS.has(details.signal)) record.signal = details.signal;
    if (Number.isInteger(details.exitCode)) record.exitCode = details.exitCode;

    try {
        fs.mkdirSync(dirname(logFile), { recursive: true });
        fs.appendFileSync(logFile, `${JSON.stringify(record)}\n`, {
            encoding: 'utf8',
            mode: 0o600,
        });
        return true;
    } catch {
        return false;
    }
}
