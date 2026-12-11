import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeCopilotError } from './copilot-errors.mjs';

test('maps GitHub Copilot feature authorization denial to a safe 403 result', () => {
    const result = normalizeCopilotError(new Error(
        'GenericFailure {"kind":"http","status":403,"body":"unauthorized: not authorized to use this Copilot feature"}',
    ));

    assert.deepEqual(result, {
        statusCode: 403,
        code: 'copilot_feature_not_authorized',
        category: 'account_or_org_entitlement',
        message: 'GitHub reports that this account is not authorized to use this Copilot feature.',
    });
});

test('does not expose raw upstream text, URLs, credentials, or unknown error codes', () => {
    const result = normalizeCopilotError(new Error(
        'https://private.example/path Authorization: Bearer sensitive-value internal-secret-code',
    ));

    assert.equal(result.statusCode, 502);
    assert.equal(result.code, 'copilot_unavailable');
    assert.equal(JSON.stringify(result).includes('private.example'), false);
    assert.equal(JSON.stringify(result).includes('sensitive-value'), false);
    assert.equal(JSON.stringify(result).includes('internal-secret-code'), false);
});

test('preserves only safe authentication and retry status categories', () => {
    assert.equal(normalizeCopilotError(Object.assign(new Error('copilot_not_authenticated'), { statusCode: 401 })).code,
        'copilot_not_authenticated');
    assert.equal(normalizeCopilotError(Object.assign(new Error('rate limit'), { statusCode: 429 })).code,
        'copilot_rate_limited');
});
