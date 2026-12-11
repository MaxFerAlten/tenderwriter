function extractStatusCode(error) {
    if (Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode <= 599) {
        return error.statusCode;
    }

    const message = String(error?.message || '');
    const match = message.match(/["']?status["']?\s*:\s*([45]\d\d)\b/i);
    return match ? Number(match[1]) : null;
}

export function normalizeCopilotError(error) {
    const message = String(error?.message || '').toLowerCase();
    const statusCode = extractStatusCode(error);

    if (
        statusCode === 403
        && /not authorized to use this copilot feature|not authorized to access copilot/i.test(message)
    ) {
        return {
            statusCode: 403,
            code: 'copilot_feature_not_authorized',
            category: 'account_or_org_entitlement',
            message: 'GitHub reports that this account is not authorized to use this Copilot feature.',
        };
    }

    if (error?.message === 'copilot_not_authenticated' || statusCode === 401) {
        return {
            statusCode: 401,
            code: 'copilot_not_authenticated',
            category: 'authentication_required',
            message: 'Authenticate GitHub Copilot CLI on the Windows host.',
        };
    }

    if (statusCode === 403) {
        return {
            statusCode: 403,
            code: 'copilot_forbidden',
            category: 'forbidden',
            message: 'GitHub denied this Copilot request. Check the account and organization policy.',
        };
    }

    if (statusCode === 429) {
        return {
            statusCode: 429,
            code: 'copilot_rate_limited',
            category: 'rate_limited',
            message: 'GitHub Copilot rate limit reached. Wait and retry.',
        };
    }

    if (statusCode === 400) {
        return {
            statusCode: 400,
            code: 'invalid_request',
            category: 'invalid_request',
            message: 'A valid messages array is required.',
        };
    }

    return {
        statusCode: 502,
        code: 'copilot_unavailable',
        category: 'upstream_unavailable',
        message: 'Copilot CLI could not complete the request.',
    };
}
