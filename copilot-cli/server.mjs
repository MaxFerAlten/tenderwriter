import { access } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { createServer } from 'node:http';
import { CopilotClient, RuntimeConnection } from '@microsoft/copilot-sdk';
import { createBridgeAuthenticatorFromEnvironment } from './bridge-auth.mjs';
import { buildRuntimeConnectionConfig } from './runtime-config.mjs';
import { normalizeCopilotError } from './copilot-errors.mjs';
import { sendAndDisconnect } from './session-lifecycle.mjs';
import { createSessionBridgeProxy } from './session-bridge.mjs';

const port = Number(process.env.PORT || 8091);
const bindHost = process.env.COPILOT_BRIDGE_HOST || '0.0.0.0';
const {
    cliPath,
    runtimePath,
    runtimeArgs,
    hostBridge,
} = buildRuntimeConnectionConfig();
if (hostBridge) {
    // The SDK treats COPILOT_CLI_PATH as an in-process runtime library hint.
    // It points to the npm CLI loader here, so remove it before loading the SDK's
    // bundled native runtime; keep the captured path only for the CLI presence check.
    delete process.env.COPILOT_CLI_PATH;
    delete process.env.COPILOT_RUNTIME_PATH;
    delete process.env.COPILOT_RUNTIME_ARGUMENT;
}
const authMode = ['host', 'session'].includes(process.env.COPILOT_AUTH_MODE)
    ? process.env.COPILOT_AUTH_MODE
    : 'container';
const sessionBridge = authMode === 'session' ? createSessionBridgeProxy() : null;
const publicBaseUrl = process.env.COPILOT_CLI_PUBLIC_URL || `http://${bindHost}:${port}`;
const maxRequestBytes = 2 * 1024 * 1024;
const isAuthorized = createBridgeAuthenticatorFromEnvironment();

let client;
let clientStart;

async function getClient() {
    if (client) return client;
    if (!clientStart) {
        clientStart = (async () => {
            const nextClient = new CopilotClient({
                mode: 'coding-agent',
                runtime: hostBridge
                    ? RuntimeConnection.forInProcess()
                    : RuntimeConnection.forSpawnedStdio({
                        path: runtimePath,
                        args: runtimeArgs,
                        workingDirectory: process.env.COPILOT_WORKING_DIRECTORY || process.cwd(),
                    }),
                useLoggedInUser: true,
                observability: { logLevel: 'error' },
            });
            await nextClient.start();
            client = nextClient;
            return nextClient;
        })().finally(() => {
            clientStart = undefined;
        });
    }
    return clientStart;
}

async function isCliInstalled() {
    if (authMode === 'session') {
        return (await sessionBridge.status()).session_connected;
    }
    try {
        await access(cliPath, fsConstants.F_OK);
        if (runtimePath !== cliPath) {
            await access(runtimePath, fsConstants.F_OK);
        }
        for (const argument of runtimeArgs) {
            if (argument.endsWith('.js') || argument.endsWith('.mjs')) {
                await access(argument, fsConstants.F_OK);
            }
        }
        return true;
    } catch {
        return false;
    }
}

async function getStatus() {
    if (authMode === 'session') {
        return sessionBridge.status();
    }
    const cliInstalled = await isCliInstalled();
    if (!cliInstalled) {
        return {
            state: 'not_installed',
            cli_installed: false,
            authenticated: false,
            auth_mode: authMode,
            base_url: publicBaseUrl,
            message: 'Copilot CLI non installato nel servizio.',
        };
    }

    try {
        const auth = await (await getClient()).getAuthStatus();
        const authenticated = Boolean(auth.isAuthenticated);
        const state = authenticated ? 'connected' : 'not_authenticated';
        return {
            state,
            cli_installed: true,
            authenticated,
            auth_mode: authMode,
            base_url: publicBaseUrl,
            message: authenticated
                ? (authMode === 'host'
                    ? 'Account GitHub Copilot autenticato tramite runtime host.'
                    : 'Account GitHub Copilot autenticato tramite Copilot CLI.')
                : (authMode === 'host'
                    ? 'Copilot CLI host non autenticata. Esegui copilot login nel terminale host.'
                    : 'Autenticazione Copilot CLI richiesta.'),
        };
    } catch {
        return {
            state: 'error',
            cli_installed: true,
            authenticated: false,
            auth_mode: authMode,
            base_url: publicBaseUrl,
            message: 'Impossibile verificare lo stato Copilot CLI. Controlla il servizio e riprova.',
        };
    }
}

async function readJson(request) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > maxRequestBytes) {
            throw Object.assign(new Error('request_too_large'), { statusCode: 413 });
        }
        chunks.push(chunk);
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        throw Object.assign(new Error('invalid_json'), { statusCode: 400 });
    }
}

function sendJson(response, statusCode, payload) {
    response.writeHead(statusCode, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
    });
    response.end(JSON.stringify(payload));
}

function getPrompt(messages) {
    if (!Array.isArray(messages) || messages.length === 0) return null;
    const sections = [];
    for (const message of messages) {
        if (!message || typeof message !== 'object') continue;
        const role = typeof message.role === 'string' ? message.role : 'user';
        const content = typeof message.content === 'string'
            ? message.content
            : Array.isArray(message.content)
                ? message.content
                    .filter((item) => item?.type === 'text' && typeof item.text === 'string')
                    .map((item) => item.text)
                    .join('\n')
                : '';
        if (content) sections.push(`[${role}]\n${content}`);
    }
    return sections.length ? sections.join('\n\n') : null;
}

function formatChatCompletion(model, content) {
    return {
        id: `chatcmpl-${Date.now()}`,
        object: 'chat.completion',
        model,
        choices: [{
            index: 0,
            message: { role: 'assistant', content },
            finish_reason: 'stop',
        }],
    };
}

async function complete(payload) {
    const prompt = getPrompt(payload.messages)
        || (typeof payload.prompt === 'string' && payload.prompt.trim() ? payload.prompt : null);
    if (!prompt) throw Object.assign(new Error('messages_required'), { statusCode: 400 });
    const auth = await (await getClient()).getAuthStatus();
    if (!auth.isAuthenticated) {
        throw Object.assign(new Error('copilot_not_authenticated'), { statusCode: 401 });
    }

    const model = typeof payload.model === 'string' && payload.model.trim()
        ? payload.model.trim()
        : 'auto';
    const session = await client.createSession({
        model,
        workingDirectory: '/tmp',
        tools: { availableTools: [] },
    });
    const result = await sendAndDisconnect(session, prompt, 120_000);
    const content = result?.data?.content;
    if (typeof content !== 'string' || !content.trim()) {
        throw Object.assign(new Error('empty_response'), { statusCode: 502 });
    }
    return formatChatCompletion(model, content);
}

const server = createServer(async (request, response) => {
    if (!isAuthorized(request)) {
        sendJson(response, 401, { error: { code: 'unauthorized', message: 'Unauthorized.' } });
        return;
    }

    const url = new URL(request.url || '/', 'http://127.0.0.1');

    if (authMode === 'session') {
        if (request.method === 'GET' && url.pathname === '/health') {
            const status = await sessionBridge.status();
            sendJson(response, 200, {
                status: 'ok',
                extension_installed: status.extension_installed,
                session_connected: status.session_connected,
            });
            return;
        }
        if (request.method === 'GET' && url.pathname === '/status') {
            sendJson(response, 200, await getStatus());
            return;
        }
        if (request.method === 'POST' && url.pathname === '/auth/login') {
            sendJson(response, 409, {
                error: {
                    code: 'copilot_session_connect_required',
                    message: 'Connect a Copilot app session with tenderwriter_copilot_bridge_connect.',
                },
            });
            return;
        }
        if (request.method === 'GET' && url.pathname === '/v1/models') {
            const result = await sessionBridge.request('/v1/models', { timeoutMs: 5_000 });
            sendJson(response, result.status, result.payload);
            return;
        }
        if (request.method === 'POST' && url.pathname === '/v1/chat/completions') {
            try {
                const payload = await readJson(request);
                const result = await sessionBridge.request('/v1/chat/completions', {
                    method: 'POST',
                    body: payload,
                    timeoutMs: 110_000,
                    wakeIfInactive: true,
                });
                if (result.status !== 200 || payload.stream !== true) {
                    sendJson(response, result.status, result.payload);
                    return;
                }
                const completion = result.payload;
                response.writeHead(200, {
                    'content-type': 'text/event-stream; charset=utf-8',
                    'cache-control': 'no-cache',
                    connection: 'keep-alive',
                });
                response.write(`data: ${JSON.stringify({
                    id: completion.id,
                    object: 'chat.completion.chunk',
                    model: completion.model,
                    choices: [{
                        index: 0,
                        delta: { content: completion.choices[0].message.content },
                        finish_reason: null,
                    }],
                })}\n\n`);
                response.end('data: [DONE]\n\n');
            } catch (error) {
                const safeError = normalizeCopilotError(error);
                sendJson(response, safeError.statusCode, {
                    error: { code: safeError.code, message: safeError.message },
                });
            }
            return;
        }
        sendJson(response, 404, { error: { code: 'not_found', message: 'Not found.' } });
        return;
    }

    if (request.method === 'GET' && url.pathname === '/health') {
        const installed = await isCliInstalled();
        sendJson(response, installed ? 200 : 503, {
            status: installed ? 'ok' : 'error',
            cli_installed: installed,
        });
        return;
    }
    if (request.method === 'GET' && url.pathname === '/status') {
        sendJson(response, 200, await getStatus());
        return;
    }
    if (request.method === 'POST' && url.pathname === '/auth/login') {
        sendJson(response, 409, {
            error: {
                code: 'host_auth_required',
                message: 'Authenticate Copilot CLI on the host terminal; device-code login is disabled in this service.',
            },
        });
        return;
    }
    if (request.method === 'GET' && url.pathname === '/v1/models') {
        try {
            const auth = await (await getClient()).getAuthStatus();
            if (!auth.isAuthenticated) {
                sendJson(response, 401, { error: { code: 'copilot_not_authenticated', message: 'Copilot CLI authentication required.' } });
                return;
            }
            const models = await client.listModels();
            sendJson(response, 200, {
                object: 'list',
                data: models.map((model) => ({
                    id: model.id,
                    object: 'model',
                    owned_by: 'github-copilot',
                })),
            });
        } catch (error) {
            const safeError = normalizeCopilotError(error);
            console.warn('Copilot bridge models request failed', {
                category: safeError.category,
                status_code: safeError.statusCode,
            });
            sendJson(response, safeError.statusCode, {
                error: { code: safeError.code, message: safeError.message },
            });
        }
        return;
    }
    if (request.method === 'POST' && ['/v1/chat/completions', '/completion'].includes(url.pathname)) {
        try {
            const payload = await readJson(request);
            const completion = await complete(payload);
            if (url.pathname === '/completion') {
                sendJson(response, 200, {
                    content: completion.choices[0].message.content,
                    tokens_evaluated: 0,
                    tokens_predicted: 0,
                });
                return;
            }
            if (payload.stream === true) {
                response.writeHead(200, {
                    'content-type': 'text/event-stream; charset=utf-8',
                    'cache-control': 'no-cache',
                    connection: 'keep-alive',
                });
                response.write(`data: ${JSON.stringify({
                    id: completion.id,
                    object: 'chat.completion.chunk',
                    model: completion.model,
                    choices: [{
                        index: 0,
                        delta: { content: completion.choices[0].message.content },
                        finish_reason: null,
                    }],
                })}\n\n`);
                response.end('data: [DONE]\n\n');
            } else {
                sendJson(response, 200, completion);
            }
        } catch (error) {
            const safeError = normalizeCopilotError(error);
            console.warn('Copilot bridge request failed', {
                operation: url.pathname,
                category: safeError.category,
                status_code: safeError.statusCode,
            });
            sendJson(response, safeError.statusCode, {
                error: {
                    code: safeError.code,
                    message: safeError.message,
                },
            });
        }
        return;
    }

    sendJson(response, 404, { error: { code: 'not_found', message: 'Not found.' } });
});

server.listen(port, bindHost, () => {
    const serviceName = authMode === 'session' ? 'Copilot app-session relay' : 'Copilot CLI bridge';
    console.log(`${serviceName} listening on ${bindHost}:${port} (${authMode} auth mode)`);
});

async function shutdown() {
    server.close();
    if (client) await client.stop().catch(() => []);
    process.exit(0);
}

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
