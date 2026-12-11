function hasActiveEndpoint(claim) {
    return Number.isInteger(claim?.port)
        && claim.port > 0
        && claim.port <= 65535
        && typeof claim.token === 'string'
        && claim.token.length >= 48;
}

export function shouldReconnectToSession(claim, sessionId) {
    if (!claim || typeof claim.sessionId !== 'string' || claim.sessionId !== sessionId) {
        return false;
    }
    if (claim.autoReconnect === false) return false;

    return claim.autoReconnect === true
        || typeof claim.stoppedAt === 'string'
        || (claim.connected !== false && hasActiveEndpoint(claim));
}

export function shouldAutoReconnectToSession(claim, sessionId) {
    return shouldReconnectToSession(claim, sessionId);
}

export function shouldDeactivateBridgeForClaim(claim, sessionId, port) {
    if (
        !claim
        || typeof claim !== 'object'
        || Array.isArray(claim)
        || typeof claim.sessionId !== 'string'
        || !Object.hasOwn(claim, 'port')
    ) {
        return false;
    }
    return claim.sessionId !== sessionId || claim.port !== port;
}

export function createConnectedClaim(claim, {
    sessionId,
    port,
    token,
    pid,
    startedAt = new Date().toISOString(),
    version,
}) {
    return {
        ...(claim && typeof claim === 'object' ? claim : {}),
        sessionId,
        port,
        token,
        pid,
        connected: true,
        autoReconnect: true,
        startedAt,
        stoppedAt: undefined,
        stopReason: undefined,
        version,
    };
}

export function createStoppedClaim(
    claim,
    stoppedAt = new Date().toISOString(),
    stopReason = 'unknown',
) {
    if (!claim || typeof claim.sessionId !== 'string' || !claim.sessionId) return null;

    return {
        ...claim,
        port: null,
        token: null,
        pid: null,
        connected: false,
        autoReconnect: claim.autoReconnect !== false,
        stoppedAt,
        stopReason: ['exit', 'signal', 'session_end', 'claim_changed'].includes(stopReason)
            ? stopReason
            : 'unknown',
    };
}

export async function reconnectClaimedSession({ claim, sessionId, connect }) {
    if (!shouldReconnectToSession(claim, sessionId)) {
        return { connected: false, port: null };
    }
    return { connected: true, port: await connect() };
}
