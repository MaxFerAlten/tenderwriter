import test from 'node:test';
import assert from 'node:assert/strict';

import { createBridgeAuthenticator, createBridgeAuthenticatorFromEnvironment } from './bridge-auth.mjs';
import { buildRuntimeConnectionConfig } from './runtime-config.mjs';

test('bridge requires a sufficiently long secret and authorizes bearer requests', () => {
    assert.throws(() => createBridgeAuthenticator('short'), /at least 48 characters/);
    const secret = 'a'.repeat(64);
    const authorize = createBridgeAuthenticator(secret);

    assert.equal(authorize({ headers: { authorization: `Bearer ${secret}` } }), true);
    assert.equal(authorize({ headers: {} }), false);
    assert.equal(authorize({ headers: { authorization: `Bearer ${'b'.repeat(64)}` } }), false);
    assert.equal(authorize({ headers: { authorization: secret } }), false);
});

test('host runtime uses the official Node launcher without overriding its host environment', () => {
    const config = buildRuntimeConnectionConfig({
        COPILOT_HOST_BRIDGE: 'true',
        COPILOT_CLI_PATH: 'C:\\Users\\user\\project\\copilot-cli\\node_modules\\@github\\copilot\\npm-loader.js',
        COPILOT_RUNTIME_PATH: 'C:\\Program Files\\nodejs\\node.exe',
        COPILOT_RUNTIME_ARGUMENT: 'C:\\Users\\user\\project\\copilot-cli\\node_modules\\@github\\copilot\\npm-loader.js',
    });

    assert.equal(config.runtimePath, 'C:\\Program Files\\nodejs\\node.exe');
    assert.deepEqual(config.runtimeArgs, [
        'C:\\Users\\user\\project\\copilot-cli\\node_modules\\@github\\copilot\\npm-loader.js',
    ]);
    assert.equal(config.hostBridge, true);
    assert.equal(Object.hasOwn(config, 'runtimeEnvironment'), false);
});

test('bridge secret is removed from the host environment before CLI child inherits it', () => {
    const environment = { COPILOT_CLI_SECRET: 'x'.repeat(64), GH_TOKEN: 'host-auth-stays-local' };
    const authorize = createBridgeAuthenticatorFromEnvironment(environment);

    assert.equal(Object.hasOwn(environment, 'COPILOT_CLI_SECRET'), false);
    assert.equal(environment.GH_TOKEN, 'host-auth-stays-local');
    assert.equal(authorize({ headers: { authorization: `Bearer ${'x'.repeat(64)}` } }), true);
});
