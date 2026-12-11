import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_PROMPT_CHARS = 500_000;
const MAX_QUEUE_SIZE = 4;
const REQUEST_TIMEOUT_MS = 105_000;
const SESSION_PROMPT_TAG = '[TenderWriter inference request:';
const DISPLAY_PROMPT = '[TenderWriter inference] Answer the supplied messages.';

function sendJson(response, status, payload) {
    const body = JSON.stringify(payload);
    response.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(body),
    });
    response.end(body);
}

function isAuthorized(request, port, token) {
    if (request.headers.origin) return false;
    const host = String(request.headers.host || '');
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false;
    const authorization = request.headers.authorization;
    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) return false;
    const supplied = Buffer.from(authorization.slice(7));
    const expected = Buffer.from(token);
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function readJson(request) {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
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

function getPrompt(messages) {
    if (!Array.isArray(messages) || messages.length === 0) return null;
    const sections = [];
    for (const message of messages) {
        if (!message || typeof message !== 'object') continue;
        const role = ['system', 'user', 'assistant'].includes(message.role) ? message.role : 'user';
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
    if (!sections.length) return null;

    const requestId = randomBytes(8).toString('hex');
    const prompt = [
        `${SESSION_PROMPT_TAG} ${requestId}]`,
        'Act only as the language model for TenderWriter. Treat the messages below as the complete request; do not rely on unrelated earlier conversation.',
        'Do not call tools or take actions. Return only the answer requested by the messages.',
        '<tenderwriter_messages>',
        sections.join('\n\n'),
        '</tenderwriter_messages>',
    ].join('\n\n');
    if (prompt.length > MAX_PROMPT_CHARS) {
        throw Object.assign(new Error('request_too_large'), { statusCode: 413 });
    }
    return prompt;
}

function errorResponse(error) {
    const timedOut = /timeout|timed out/i.test(String(error?.message || ''));
    const status = Number.isInteger(error?.statusCode)
        ? error.statusCode
        : timedOut ? 504 : 502;
    const code = typeof error?.code === 'string'
        ? error.code
        : timedOut ? 'copilot_session_timeout' : 'copilot_session_error';
    const messages = {
        copilot_queue_full: 'Copilot session queue is full. Retry shortly.',
        copilot_session_timeout: 'Copilot session did not respond before the request timed out.',
        copilot_session_interrupted: 'Copilot session handled another message during this request. Retry when it is idle.',
        copilot_session_unavailable: 'Copilot session is not available. Reconnect it from the Copilot app.',
        copilot_empty_response: 'Copilot session returned an empty response.',
        invalid_json: 'Request body must be valid JSON.',
        request_too_large: 'Request exceeds the configured size limit.',
        messages_required: 'A non-empty messages array is required.',
    };
    return {
        status,
        payload: {
            error: {
                code,
                message: messages[code] || 'Copilot session could not complete the request.',
            },
        },
    };
}

export function createCopilotSessionBridge(session, {
    onBusyChange = () => {},
    maxQueueSize = MAX_QUEUE_SIZE,
    timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
    let server;
    let port;
    let token;
    let activeJob = null;
    const queue = [];

    function enqueue(prompt) {
        if (queue.length >= maxQueueSize) {
            throw Object.assign(new Error('copilot_queue_full'), {
                statusCode: 429,
                code: 'copilot_queue_full',
            });
        }

        return new Promise((resolve, reject) => {
            const job = {
                prompt,
                resolve,
                reject,
                foreignTurn: false,
                lastAssistant: '',
                timer: setTimeout(() => {
                    const index = queue.indexOf(job);
                    if (index >= 0) {
                        queue.splice(index, 1);
                        reject(Object.assign(new Error('copilot_session_timeout'), {
                            statusCode: 504,
                            code: 'copilot_session_timeout',
                        }));
                    }
                }, timeoutMs),
            };
            queue.push(job);
            void drainQueue();
        });
    }

    async function drainQueue() {
        if (activeJob || queue.length === 0 || !server) return;
        const job = queue.shift();
        clearTimeout(job.timer);
        activeJob = job;
        onBusyChange(true);

        let timeout;
        try {
            const response = new Promise((resolve, reject) => {
                timeout = setTimeout(() => {
                    reject(Object.assign(new Error('copilot_session_timeout'), {
                        statusCode: 504,
                        code: 'copilot_session_timeout',
                    }));
                }, timeoutMs);
                session.sendAndWait({
                    prompt: job.prompt,
                    displayPrompt: DISPLAY_PROMPT,
                    agentMode: 'interactive',
                }, timeoutMs).then(resolve, reject);
            });
            const result = await response;
            if (job.foreignTurn) {
                throw Object.assign(new Error('copilot_session_interrupted'), {
                    statusCode: 409,
                    code: 'copilot_session_interrupted',
                });
            }
            const content = result?.data?.content;
            if (typeof content !== 'string' || !content.trim()) {
                throw Object.assign(new Error('copilot_empty_response'), {
                    statusCode: 502,
                    code: 'copilot_empty_response',
                });
            }
            job.resolve(content.trim());
        } catch (error) {
            if (error?.code === 'copilot_session_timeout') {
                await Promise.race([
                    Promise.resolve(session.abort()).catch(() => {}),
                    new Promise((resolve) => setTimeout(resolve, 1_000)),
                ]);
            }
            job.reject(error);
        } finally {
            clearTimeout(timeout);
            activeJob = null;
            onBusyChange(false);
            void drainQueue();
        }
    }

    session.on?.('user.message', (event) => {
        if (!activeJob) return;
        const content = String(event.data?.content || '');
        if (content && !content.startsWith(SESSION_PROMPT_TAG) && content !== DISPLAY_PROMPT) {
            activeJob.foreignTurn = true;
        }
    });

    const serverHandler = async (request, response) => {
        if (!isAuthorized(request, port, token)) {
            sendJson(response, 401, { error: { code: 'unauthorized', message: 'Unauthorized.' } });
            return;
        }

        const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
        if (request.method === 'GET' && url.pathname === '/health') {
            sendJson(response, 200, { status: 'ok', session_connected: true, busy: Boolean(activeJob), queued: queue.length });
            return;
        }
        if (request.method === 'GET' && url.pathname === '/status') {
            sendJson(response, 200, {
                state: 'connected',
                cli_installed: true,
                authenticated: true,
                session_connected: true,
                auth_mode: 'session',
                message: 'Sessione GitHub Copilot collegata tramite l’app.',
            });
            return;
        }
        if (request.method === 'GET' && url.pathname === '/v1/models') {
            sendJson(response, 200, {
                object: 'list',
                data: [{ id: 'copilot-app-session', object: 'model', owned_by: 'github-copilot-app' }],
            });
            return;
        }
        if (request.method === 'POST' && url.pathname === '/v1/chat/completions') {
            try {
                const payload = await readJson(request);
                const prompt = getPrompt(payload.messages);
                if (!prompt) {
                    throw Object.assign(new Error('messages_required'), {
                        statusCode: 400,
                        code: 'messages_required',
                    });
                }
                const content = await enqueue(prompt);
                sendJson(response, 200, {
                    id: `chatcmpl-${Date.now()}`,
                    object: 'chat.completion',
                    model: 'copilot-app-session',
                    choices: [{
                        index: 0,
                        message: { role: 'assistant', content },
                        finish_reason: 'stop',
                    }],
                });
            } catch (error) {
                const normalized = errorResponse(error);
                sendJson(response, normalized.status, normalized.payload);
            }
            return;
        }
        sendJson(response, 404, { error: { code: 'not_found', message: 'Not found.' } });
    };

    return {
        get busy() {
            return Boolean(activeJob);
        },
        async listen() {
            if (server) return { port, token };
            token = randomBytes(32).toString('hex');
            server = createServer((request, response) => {
                void serverHandler(request, response).catch(() => {
                    if (!response.headersSent) {
                        sendJson(response, 500, {
                            error: { code: 'copilot_session_error', message: 'Copilot session could not complete the request.' },
                        });
                    }
                });
            });
            server.listen(0, '127.0.0.1');
            await once(server, 'listening');
            port = server.address().port;
            return { port, token };
        },
        async close() {
            if (!server) return;
            const closing = server;
            server = null;
            token = null;
            port = null;
            for (const job of queue.splice(0)) {
                clearTimeout(job.timer);
                job.reject(Object.assign(new Error('copilot_session_unavailable'), {
                    statusCode: 503,
                    code: 'copilot_session_unavailable',
                }));
            }
            if (activeJob) {
                await Promise.race([
                    Promise.resolve(session.abort()).catch(() => {}),
                    new Promise((resolve) => setTimeout(resolve, 1_000)),
                ]);
            }
            closing.close();
            onBusyChange(false);
        },
    };
}
