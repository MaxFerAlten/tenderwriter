import assert from 'node:assert/strict';
import test from 'node:test';

import { createCopilotSessionBridge } from './bridge.mjs';

function fakeSession(sendAndWait) {
    const listeners = new Map();
    return {
        sendAndWait,
        abort: async () => {},
        on(name, callback) {
            listeners.set(name, callback);
        },
        emit(name, event) {
            listeners.get(name)?.(event);
        },
    };
}

async function withBridge(session, options, run) {
    const bridge = createCopilotSessionBridge(session, options);
    const endpoint = await bridge.listen();
    try {
        await run({
            bridge,
            endpoint,
            request: (path, init = {}) => fetch(`http://127.0.0.1:${endpoint.port}${path}`, {
                ...init,
                headers: {
                    authorization: `Bearer ${endpoint.token}`,
                    ...(init.headers || {}),
                },
            }),
        });
    } finally {
        await bridge.close();
    }
}

test('requires the local bearer token and reports the connected app session', async () => {
    const session = fakeSession(async () => ({ data: { content: 'unused' } }));
    await withBridge(session, {}, async ({ endpoint, request }) => {
        const denied = await fetch(`http://127.0.0.1:${endpoint.port}/status`);
        assert.equal(denied.status, 401);

        const response = await request('/status');
        const status = await response.json();
        assert.equal(response.status, 200);
        assert.equal(status.state, 'connected');
        assert.equal(status.session_connected, true);
        assert.equal(JSON.stringify(status).includes(endpoint.token), false);
    });
});

test('translates chat-completion messages into a session turn and returns an OpenAI shape', async () => {
    let prompt;
    const session = fakeSession(async (input, timeoutMs) => {
        prompt = input.prompt;
        assert.equal(input.agentMode, 'interactive');
        assert.equal(timeoutMs, 105_000);
        return { data: { content: 'TenderWriter response' } };
    });

    await withBridge(session, {}, async ({ request }) => {
        const response = await request('/v1/chat/completions', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                model: 'auto',
                messages: [
                    { role: 'system', content: 'Answer in Italian.' },
                    { role: 'user', content: 'Summarize this tender.' },
                ],
            }),
        });
        const completion = await response.json();
        assert.equal(response.status, 200);
        assert.equal(completion.object, 'chat.completion');
        assert.equal(completion.model, 'copilot-app-session');
        assert.equal(completion.choices[0].message.content, 'TenderWriter response');
        assert.match(prompt, /\[system\]\nAnswer in Italian\./);
        assert.match(prompt, /\[user\]\nSummarize this tender\./);
    });
});

test('serializes requests from the FIFO queue', async () => {
    let active = 0;
    let maxActive = 0;
    const session = fakeSession(async ({ prompt }) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active -= 1;
        return { data: { content: prompt.includes('first') ? 'first answer' : 'second answer' } };
    });

    await withBridge(session, {}, async ({ request }) => {
        const post = (content) => request('/v1/chat/completions', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ messages: [{ role: 'user', content }] }),
        });
        const [first, second] = await Promise.all([post('first'), post('second')]);
        const [firstBody, secondBody] = await Promise.all([first.json(), second.json()]);
        assert.equal(firstBody.choices[0].message.content, 'first answer');
        assert.equal(secondBody.choices[0].message.content, 'second answer');
        assert.equal(maxActive, 1);
    });
});

test('blocks arbitrary tools while the session is answering an inference request', async () => {
    let release;
    let started;
    const waiting = new Promise((resolve) => {
        release = resolve;
    });
    const startedPromise = new Promise((resolve) => {
        started = resolve;
    });
    const session = fakeSession(async () => {
        started();
        await waiting;
        return { data: { content: 'done' } };
    });
    let busy = false;
    const bridge = createCopilotSessionBridge(session, {
        onBusyChange: (value) => {
            busy = value;
        },
    });
    const endpoint = await bridge.listen();
    try {
        const responsePromise = fetch(`http://127.0.0.1:${endpoint.port}/v1/chat/completions`, {
            method: 'POST',
            headers: {
                authorization: `Bearer ${endpoint.token}`,
                'content-type': 'application/json',
            },
            body: JSON.stringify({ messages: [{ role: 'user', content: 'test' }] }),
        });
        await startedPromise;
        assert.equal(busy, true);
        release();
        const response = await responsePromise;
        assert.equal(response.status, 200);
        assert.equal(busy, false);
    } finally {
        release();
        await bridge.close();
    }
});

test('rejects new work when the FIFO queue is full', async () => {
    let release;
    let started;
    const startedPromise = new Promise((resolve) => {
        started = resolve;
    });
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const session = fakeSession(async () => {
        started();
        await gate;
        return { data: { content: 'queued response' } };
    });

    await withBridge(session, { maxQueueSize: 1 }, async ({ request }) => {
        const post = () => request('/v1/chat/completions', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ messages: [{ role: 'user', content: 'test' }] }),
        });
        const activeRequest = post();
        await startedPromise;
        const queuedRequest = post();
        await new Promise((resolve) => setTimeout(resolve, 5));
        const overflow = await post();
        const overflowBody = await overflow.json();
        assert.equal(overflow.status, 429);
        assert.equal(overflowBody.error.code, 'copilot_queue_full');

        release();
        const [activeResponse, queuedResponse] = await Promise.all([activeRequest, queuedRequest]);
        assert.equal(activeResponse.status, 200);
        assert.equal(queuedResponse.status, 200);
    });
});

test('times out active work and aborts the Copilot session safely', async () => {
    let aborted = 0;
    const session = fakeSession(() => new Promise(() => {}));
    session.abort = async () => {
        aborted += 1;
    };

    await withBridge(session, { timeoutMs: 20 }, async ({ request }) => {
        const response = await request('/v1/chat/completions', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ messages: [{ role: 'user', content: 'test' }] }),
        });
        const body = await response.json();
        assert.equal(response.status, 504);
        assert.equal(body.error.code, 'copilot_session_timeout');
        assert.equal(aborted, 1);
    });
});

test('does not return a different session turn as the requested completion', async () => {
    let session;
    session = fakeSession(async () => {
        session.emit('user.message', { data: { content: 'A different user turn' } });
        return { data: { content: 'Unrelated assistant response' } };
    });

    await withBridge(session, {}, async ({ request }) => {
        const response = await request('/v1/chat/completions', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ messages: [{ role: 'user', content: 'test' }] }),
        });
        const body = await response.json();
        assert.equal(response.status, 409);
        assert.equal(body.error.code, 'copilot_session_interrupted');
    });
});
