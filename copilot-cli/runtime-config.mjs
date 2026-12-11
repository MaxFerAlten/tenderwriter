export function buildRuntimeConnectionConfig(environment = process.env) {
    const cliPath = environment.COPILOT_CLI_PATH || '/app/node_modules/@github/copilot/npm-loader.js';
    const runtimePath = environment.COPILOT_RUNTIME_PATH || cliPath;
    // Let the official launcher select its compatible updated runtime; --no-auto-update
    // falls back to the older bundled runtime and can mismatch the SDK protocol.
    const runtimeArgs = environment.COPILOT_RUNTIME_ARGUMENT
        ? [environment.COPILOT_RUNTIME_ARGUMENT]
        : [];
    return {
        cliPath,
        runtimePath,
        runtimeArgs,
        hostBridge: environment.COPILOT_HOST_BRIDGE === 'true',
    };
}
