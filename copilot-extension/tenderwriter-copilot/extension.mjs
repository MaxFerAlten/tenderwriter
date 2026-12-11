import { joinSession } from '@github/copilot-sdk/extension';
import {
    existsSync,
    unwatchFile,
    watchFile,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createCopilotSessionBridge } from './bridge.mjs';
import { readClaimFileWithRetry, writeClaimFile } from './claim-file.mjs';
import { writeLifecycleEvent } from './lifecycle-log.mjs';
import {
    createConnectedClaim,
    createStoppedClaim,
    reconnectClaimedSession,
    shouldDeactivateBridgeForClaim,
} from './claim-lifecycle.mjs';

const CLAIM_FILE = process.env.TENDERWRITER_COPILOT_BRIDGE_FILE
    || join(
        process.env.LOCALAPPDATA
            || process.env.XDG_STATE_HOME
            || join(homedir(), '.local', 'state'),
        'TenderWriter',
        'copilot-bridge.json',
    );
const LIFECYCLE_LOG = join(dirname(CLAIM_FILE), 'copilot-bridge-lifecycle.log');
const CONNECT_TOOL = 'tenderwriter_copilot_bridge_connect';
const CONNECT_MESSAGE = 'Sessione Copilot collegata a TenderWriter.';

let session;
let bridge;
let currentClaim;
let watching = false;
let inferenceActive = false;
let connectPromise;

function readClaim() {
    return readClaimFileWithRetry(CLAIM_FILE);
}

function writeClaim(claim) {
    try {
        const result = writeClaimFile(CLAIM_FILE, claim);
        if (result.retries > 0) {
            void session?.log(
                `Claim locale aggiornato dopo un errore temporaneo di file (${result.method}, retry ${result.retries}).`,
                { level: 'warning', ephemeral: true },
            ).catch(() => {});
        }
        return result;
    } catch (error) {
        const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
        void session?.log(
            `Aggiornamento del claim locale non riuscito (codice ${code}).`,
            { level: 'error' },
        ).catch(() => {});
        throw error;
    }
}

async function deactivate(stopReason = 'session_end') {
    writeLifecycleEvent(LIFECYCLE_LOG, 'deactivate', { reason: stopReason });
    if (watching) {
        unwatchFile(CLAIM_FILE, onClaimChange);
        watching = false;
    }
    const previous = currentClaim;
    currentClaim = null;
    await bridge?.close();
    if (!previous) return;
    const claim = readClaim();
    if (claim?.sessionId === session?.sessionId && claim?.port === previous.port) {
        writeClaim(createStoppedClaim(claim, new Date().toISOString(), stopReason));
    }
}

function onClaimChange() {
    const claim = readClaim();
    if (
        currentClaim
        && shouldDeactivateBridgeForClaim(claim, session?.sessionId, currentClaim.port)
    ) {
        writeLifecycleEvent(LIFECYCLE_LOG, 'claim_change', { reason: 'claim_changed' });
        void deactivate('claim_changed');
        session.log(
            'Bridge TenderWriter chiuso: stopReason=claim_changed.',
            { level: 'warning' },
        ).catch(() => {});
    }
}

function connect() {
    if (!connectPromise) {
        connectPromise = (async () => {
            const endpoint = await bridge.listen();
            const claim = createConnectedClaim(readClaim(), {
                sessionId: session.sessionId,
                port: endpoint.port,
                token: endpoint.token,
                pid: process.pid,
                version: '1.0.1',
            });
            currentClaim = { sessionId: claim.sessionId, port: claim.port };
            writeClaim(claim);
            if (!watching) {
                watchFile(CLAIM_FILE, { interval: 1500 }, onClaimChange);
                watching = true;
            }
            return endpoint.port;
        })().finally(() => {
            connectPromise = undefined;
        });
    }
    return connectPromise;
}

bridge = null;
session = await joinSession({
    tools: [{
        name: CONNECT_TOOL,
        description: 'Collega questa sessione GitHub Copilot all’inferenza AI di TenderWriter. Avvia un bridge locale protetto e sostituisce la sessione TenderWriter precedentemente collegata.',
        parameters: { type: 'object', properties: {} },
        skipPermission: true,
        defer: 'never',
        handler: async () => {
            try {
                const port = await connect();
                await session.log(CONNECT_MESSAGE, { ephemeral: true });
                return `Sessione Copilot collegata a TenderWriter. Il bridge locale è attivo (porta ${port}); il token resta nel profilo utente Windows.`;
            } catch {
                return {
                    textResultForLlm: 'Impossibile collegare questa sessione Copilot a TenderWriter. Riprova o controlla i log dell’estensione.',
                    resultType: 'failure',
                };
            }
        },
    }],
    hooks: {
        onPreToolUse: async () => {
            if (!inferenceActive) return undefined;
            return {
                permissionDecision: 'deny',
                permissionDecisionReason: 'Durante una richiesta TenderWriter non sono consentite chiamate a tool o azioni esterne.',
            };
        },
        onSessionEnd: async () => {
            await deactivate('session_end');
        },
    },
});

bridge = createCopilotSessionBridge(session, {
    onBusyChange: (busy) => {
        inferenceActive = busy;
    },
});

process.on('exit', (exitCode) => {
    writeLifecycleEvent(LIFECYCLE_LOG, 'exit', { reason: 'exit', exitCode });
    if (!currentClaim) return;
    try {
        const claim = readClaim();
        if (claim?.sessionId === session?.sessionId && claim?.port === currentClaim.port) {
            writeClaim(createStoppedClaim(claim, new Date().toISOString(), 'exit'));
        }
    } catch {
        // Process exit cleanup is best effort; the bridge remains protected by its rotating token.
    }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        writeLifecycleEvent(LIFECYCLE_LOG, 'signal', { reason: 'signal', signal });
        const previous = currentClaim;
        if (previous) {
            try {
                const claim = readClaim();
                if (claim?.sessionId === session?.sessionId && claim?.port === previous.port) {
                    writeClaim(createStoppedClaim(claim, new Date().toISOString(), 'signal'));
                }
            } catch {
                // Signal cleanup is best effort; the local lifecycle log records the signal.
            }
            currentClaim = null;
        }
        writeLifecycleEvent(LIFECYCLE_LOG, 'deactivate', { reason: 'signal' });
        process.exit(signal === 'SIGINT' ? 130 : 143);
    });
}

const claim = existsSync(CLAIM_FILE) ? readClaim() : null;
void reconnectClaimedSession({
    claim,
    sessionId: session.sessionId,
    connect,
}).then((result) => {
    if (result.connected) {
        return session.log(
            `Bridge TenderWriter ricollegato automaticamente sulla porta ${result.port}.`,
            { ephemeral: true },
        );
    }
    return undefined;
}).catch(() => session.log(
    'Sessione TenderWriter Copilot non attiva. Riapri questa sessione nell’app per ristabilire il bridge.',
    { level: 'warning' },
));
