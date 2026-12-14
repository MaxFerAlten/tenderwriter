/**
 * TenderWriter — API Client
 * Centralized HTTP client for backend communication.
 */

import {
    clearStoredAuthSession,
    getStoredAuthToken,
    getStoredSessionKind,
} from '../auth/storage';

const API_BASE = '/api';

interface RequestOptions {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    signal?: AbortSignal;
}

interface StreamRequestOptions {
    signal?: AbortSignal;
    onToken?: (token: string) => void;
}

function findSseEventBoundary(buffer: string): { index: number; length: number } | null {
    const match = /\r?\n\r?\n/.exec(buffer);
    if (!match || typeof match.index !== 'number') {
        return null;
    }
    return {
        index: match.index,
        length: match[0].length,
    };
}

function decodeSseDataLine(line: string): string | null {
    if (!line.startsWith('data:')) {
        return null;
    }

    const remainder = line.slice(5);
    // SSE allows a single optional space after `data:`.
    return remainder.startsWith(' ') ? remainder.slice(1) : remainder;
}

function extractSsePayload(rawEvent: string): string | null {
    const dataLines = rawEvent
        .split(/\r?\n/)
        .map(decodeSseDataLine)
        .filter((line): line is string => line !== null);

    if (dataLines.length === 0) {
        return null;
    }

    return dataLines.join('\n');
}

async function tryRefreshKeycloakToken(): Promise<string | null> {
    try {
        const { getKeycloakToken } = await import('../auth/keycloak');
        return await getKeycloakToken();
    } catch {
        return null;
    }
}

async function resolveAuthToken(): Promise<string | null> {
    const storedToken = getStoredAuthToken();
    if (!storedToken) {
        return null;
    }
    if (getStoredSessionKind() !== 'keycloak') {
        return storedToken;
    }
    return (await tryRefreshKeycloakToken()) || storedToken;
}

async function fetchWithAuth(
    path: string,
    init: RequestInit,
): Promise<Response> {
    const token = await resolveAuthToken();
    const baseHeaders = {
        ...(init.headers as Record<string, string> | undefined),
    };
    const buildHeaders = (bearerToken: string | null) => ({
        ...baseHeaders,
        ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
    });

    let response = await fetch(`${API_BASE}${path}`, {
        ...init,
        headers: buildHeaders(token),
    });

    if (response.status !== 401) {
        return response;
    }

    const sessionKind = getStoredSessionKind();
    if (!token || sessionKind === 'legacy') {
        return response;
    }

    const refreshedToken = await tryRefreshKeycloakToken();
    if (!refreshedToken) {
        if (sessionKind === 'keycloak') {
            clearStoredAuthSession();
        }
        return response;
    }

    response = await fetch(`${API_BASE}${path}`, {
        ...init,
        headers: buildHeaders(refreshedToken),
    });
    return response;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const { method = 'GET', body, headers = {}, signal } = options;

    const config: RequestInit = {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...headers,
        },
        signal,
    };

    if (body) {
        config.body = JSON.stringify(body);
    }

    const response = await fetchWithAuth(path, config);

    if (!response.ok) {
        const error = await response.json().catch(() => ({ detail: 'Unknown error' }));
        throw new Error(error.detail || `HTTP ${response.status}`);
    }

    if (response.status === 204) {
        return {} as T;
    }

    return response.json();
}

async function streamRequest(
    path: string,
    body: unknown,
    options: StreamRequestOptions = {},
): Promise<void> {
    const response = await fetchWithAuth(path, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
        },
        body: JSON.stringify(body),
        signal: options.signal,
    });

    if (!response.ok) {
        const error = await response.json().catch(() => ({ detail: 'Unknown error' }));
        throw new Error(error.detail || `HTTP ${response.status}`);
    }

    if (!response.body) {
        throw new Error('Streaming response body is not available');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const flushEvent = (rawEvent: string): boolean => {
        const payload = extractSsePayload(rawEvent);
        if (payload === null) {
            return false;
        }
        if (payload === '[DONE]') {
            return true;
        }

        let parsedPayload:
            | {
                type?: string;
                token?: string;
                message?: string;
                detail?: string;
                error?: { message?: string; detail?: string } | string;
            }
            | null = null;
        try {
            parsedPayload = JSON.parse(payload) as {
                type?: string;
                token?: string;
                message?: string;
                detail?: string;
                error?: { message?: string; detail?: string } | string;
            };
        } catch {
            options.onToken?.(payload);
            return false;
        }

        if (parsedPayload.type === 'token' && typeof parsedPayload.token === 'string') {
            options.onToken?.(parsedPayload.token);
            return false;
        }
        const nestedError = typeof parsedPayload.error === 'string'
            ? parsedPayload.error
            : parsedPayload.error?.message || parsedPayload.error?.detail;
        const streamError =
            (parsedPayload.type === 'error' && (parsedPayload.message || parsedPayload.detail))
            || nestedError;
        if (typeof streamError === 'string' && streamError.trim()) {
            throw new Error(streamError.trim());
        }

        return false;
    };

    while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done });

        let boundary = findSseEventBoundary(buffer);
        while (boundary) {
            const rawEvent = buffer.slice(0, boundary.index);
            buffer = buffer.slice(boundary.index + boundary.length);
            if (rawEvent && flushEvent(rawEvent)) {
                return;
            }
            boundary = findSseEventBoundary(buffer);
        }

        if (done) {
            const finalEvent = buffer;
            if (finalEvent) {
                flushEvent(finalEvent);
            }
            return;
        }
    }
}

// ── Auth ──

export const authApi = {
    login: (data: Record<string, string>) => request<AuthResponse>('/auth/login', { method: 'POST', body: data }),
    register: (data: Record<string, string>) => request<any>('/auth/register', { method: 'POST', body: data }),
    verifyOtp: (data: Record<string, string>) => request<AuthResponse>('/auth/verify-otp', { method: 'POST', body: data }),
    requestPasswordReset: (data: { email: string }) =>
        request<{ message: string }>('/auth/request-password-reset', { method: 'POST', body: data }),
    resetPassword: (data: { token: string; new_password: string }) =>
        request<{ message: string }>('/auth/reset-password', { method: 'POST', body: data }),
    me: () => request<User>('/auth/me'),
    updateProfile: (data: { name?: string; email?: string }) =>
        request<User>('/auth/profile', { method: 'PUT', body: data }),
};

// ── Tenders ──

export const tenderApi = {
    list: (params?: Record<string, string>) => {
        const query = params ? '?' + new URLSearchParams(params).toString() : '';
        return request<{ items: Tender[]; total: number }>(`/tenders${query}`);
    },
    get: (id: number) => request<TenderDetail>(`/tenders/${id}`),
    getRequirementCandidateRuns: (id: number, params?: { limit_runs?: number }) => {
        const query = params ? '?' + new URLSearchParams(
            Object.entries(params)
                .filter(([, value]) => value !== undefined && value !== null)
                .reduce((acc, [key, value]) => ({ ...acc, [key]: String(value) }), {} as Record<string, string>)
        ).toString() : '';
        return request<RequirementExtractionRunListResponse>(`/tenders/${id}/requirement-candidates${query}`);
    },
    getConsolidatedRequirements: (
        id: number,
        params?: { graph_state?: string }
    ) => {
        const query = params ? '?' + new URLSearchParams(
            Object.entries(params)
                .filter(([, value]) => value !== undefined && value !== null)
                .reduce((acc, [key, value]) => ({ ...acc, [key]: String(value) }), {} as Record<string, string>)
        ).toString() : '';
        return request<ConsolidatedRequirementListResponse>(`/tenders/${id}/consolidated-requirements${query}`);
    },
    getConsolidatedRequirementRelations: (
        id: number,
        params?: { relation_type?: string; graph_state?: string }
    ) => {
        const query = params ? '?' + new URLSearchParams(
            Object.entries(params)
                .filter(([, value]) => value !== undefined && value !== null)
                .reduce((acc, [key, value]) => ({ ...acc, [key]: String(value) }), {} as Record<string, string>)
        ).toString() : '';
        return request<RequirementRelationListResponse>(
            `/tenders/${id}/consolidated-requirements/relations${query}`
        );
    },
    getConsolidatedRequirementRelationReviewQueue: (
        id: number,
        params?: { review_state?: string; relation_type?: string; limit?: number }
    ) => {
        const query = params ? '?' + new URLSearchParams(
            Object.entries(params)
                .filter(([, value]) => value !== undefined && value !== null)
                .reduce((acc, [key, value]) => ({ ...acc, [key]: String(value) }), {} as Record<string, string>)
        ).toString() : '';
        return request<RequirementRelationListResponse>(
            `/tenders/${id}/consolidated-requirements/relations/review-queue${query}`
        );
    },
    getConsolidatedRequirementReviewQueue: (
        id: number,
        params?: { review_state?: string; limit?: number }
    ) => {
        const query = params ? '?' + new URLSearchParams(
            Object.entries(params)
                .filter(([, value]) => value !== undefined && value !== null)
                .reduce((acc, [key, value]) => ({ ...acc, [key]: String(value) }), {} as Record<string, string>)
        ).toString() : '';
        return request<ConsolidatedRequirementListResponse>(
            `/tenders/${id}/consolidated-requirements/review-queue${query}`
        );
    },
    rebuildConsolidatedRequirements: (id: number, params?: { limit_runs?: number }) => {
        const query = params ? '?' + new URLSearchParams(
            Object.entries(params)
                .filter(([, value]) => value !== undefined && value !== null)
                .reduce((acc, [key, value]) => ({ ...acc, [key]: String(value) }), {} as Record<string, string>)
        ).toString() : '';
        return request<ConsolidatedRequirementListResponse>(
            `/tenders/${id}/consolidated-requirements/rebuild${query}`,
            { method: 'POST' }
        );
    },
    reviewConsolidatedRequirement: (
        id: number,
        requirementId: number,
        data: ConsolidatedRequirementReviewRequest
    ) =>
        request<ConsolidatedRequirementReviewActionResponse>(
            `/tenders/${id}/consolidated-requirements/${requirementId}/review`,
            { method: 'POST', body: data }
        ),
    reviewConsolidatedRequirementRelation: (
        id: number,
        relationId: number,
        data: RequirementRelationReviewRequest
    ) =>
        request<RequirementRelationReviewActionResponse>(
            `/tenders/${id}/consolidated-requirements/relations/${relationId}/review`,
            { method: 'POST', body: data }
        ),
    create: (data: TenderCreate) => request<Tender>('/tenders', { method: 'POST', body: data }),
    update: (id: number, data: TenderUpdate) =>
        request<Tender>(`/tenders/${id}`, { method: 'PUT', body: data }),
    delete: (id: number) => request(`/tenders/${id}`, { method: 'DELETE' }),
    recordDecision: (id: number, data: TenderDecisionRequest) =>
        request<TenderLifecycleActionResponse>(`/tenders/${id}/decision`, { method: 'POST', body: data }),
    recordBidPlan: (id: number, data: TenderBidPlanRequest) =>
        request<TenderLifecycleActionResponse>(`/tenders/${id}/bid-plan`, { method: 'POST', body: data }),
    openContributionWave: (id: number, data: ContributionWaveRequest) =>
        request<TenderLifecycleActionResponse>(`/tenders/${id}/contribution-wave`, { method: 'POST', body: data }),
    raiseCoordinationRisk: (id: number, data: TenderCoordinationRiskRequest) =>
        request<TenderLifecycleActionResponse>(`/tenders/${id}/coordination-risk`, { method: 'POST', body: data }),
    returnToCoordination: (id: number, data: TenderCoordinationRecoveryRequest) =>
        request<TenderLifecycleActionResponse>(`/tenders/${id}/coordination-recovery`, { method: 'POST', body: data }),
    requestGateRework: (id: number, data: TenderGateLifecycleRequest) =>
        request<TenderLifecycleActionResponse>(`/tenders/${id}/gate-rework`, { method: 'POST', body: data }),
    stopAtGate: (id: number, data: TenderGateLifecycleRequest) =>
        request<TenderLifecycleActionResponse>(`/tenders/${id}/gate-stop`, { method: 'POST', body: data }),
    recordOutcome: (id: number, data: TenderOutcomeRecordRequest) =>
        request<TenderLifecycleActionResponse>(`/tenders/${id}/outcome`, { method: 'POST', body: data }),
    createClarification: (id: number, data: TenderClarificationCreateRequest) =>
        request<TenderLifecycleActionResponse>(`/tenders/${id}/clarifications`, { method: 'POST', body: data }),
    draftClarification: (id: number, clarificationId: string, data: TenderClarificationUpdateRequest) =>
        request<TenderLifecycleActionResponse>(`/tenders/${id}/clarifications/${clarificationId}/draft`, { method: 'POST', body: data }),
    submitClarification: (id: number, clarificationId: string, data: TenderClarificationUpdateRequest) =>
        request<TenderLifecycleActionResponse>(`/tenders/${id}/clarifications/${clarificationId}/submit`, { method: 'POST', body: data }),
    closeClarification: (id: number, clarificationId: string, data: TenderClarificationUpdateRequest) =>
        request<TenderLifecycleActionResponse>(`/tenders/${id}/clarifications/${clarificationId}/close`, { method: 'POST', body: data }),
    fullchat: (id: number) =>
        request<{ mm_url: string; mm_token: string; channel_name: string; mm_user_id: string; auth_mode: string }>(`/tenders/${id}/fullchat`, { method: 'POST' }),
        activate: (id: number) => request<TenderDetail>(`/tenders/${id}/activate`, { method: 'POST' }),
    listDocuments: (id: number) => request<DocumentResponse[]>(`/tenders/${id}/documents`),
    getDocument: (id: number, documentId: number) => request<DocumentResponse>(`/tenders/${id}/documents/${documentId}`),
    streamDocumentStatusUrl: (id: number, documentId: number) => `${API_BASE}/tenders/${id}/documents/${documentId}/stream`,
    uploadDocument: async (id: number, file: File): Promise<TenderImportResponse> => {
        const formData = new FormData();
        formData.append('file', file);
        const token = await resolveAuthToken();
        const response = await fetchWithAuth(`/tenders/${id}/import`, {
            method: 'POST',
            body: formData,
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            // non settiamo il Content-Type qui, fetch lo fa in automatico con il boundary per multipart/form-data
        });
        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: 'Upload error' }));
            throw new Error(error.detail || `HTTP ${response.status}`);
        }
        return response.json() as Promise<TenderImportResponse>;
    },
};

// ── Chat ──

export const chatApi = {
    getRoom: (tenderId: number) => request<ChatRoom>(`/tenders/${tenderId}/chat/room`),
    listMessages: (tenderId: number, params?: { before_id?: number; limit?: number }) => {
        const query = params
            ? '?' + new URLSearchParams(
                Object.entries(params)
                    .filter(([, value]) => value !== undefined && value !== null)
                    .reduce((acc, [key, value]) => ({ ...acc, [key]: String(value) }), {} as Record<string, string>)
            ).toString()
            : '';
        return request<ChatMessageList>(`/tenders/${tenderId}/chat/messages${query}`);
    },
    getRetrospective: (tenderId: number, params?: { timeline_limit?: number }) => {
        const query = params
            ? '?' + new URLSearchParams(
                Object.entries(params)
                    .filter(([, value]) => value !== undefined && value !== null)
                    .reduce((acc, [key, value]) => ({ ...acc, [key]: String(value) }), {} as Record<string, string>)
            ).toString()
            : '';
        return request<ChatRetrospective>(`/tenders/${tenderId}/chat/retrospective${query}`);
    },
    sendMessage: (tenderId: number, data: { text: string }) =>
        request<ChatMessage>(`/tenders/${tenderId}/chat/messages`, { method: 'POST', body: data }),
    uploadAttachment: (
        tenderId: number,
        params: { file: File; text?: string; onProgress?: (percent: number) => void }
    ) => {
        return new Promise<ChatMessage>((resolve, reject) => {
            const formData = new FormData();
            formData.append('file', params.file);
            if (params.text && params.text.trim()) {
                formData.append('text', params.text.trim());
            }

            void resolveAuthToken().then((token) => {
                const xhr = new XMLHttpRequest();
                xhr.open('POST', `${API_BASE}/tenders/${tenderId}/chat/attachments`);

                if (token) {
                    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
                }

                xhr.upload.onprogress = (event) => {
                    if (!params.onProgress || !event.lengthComputable) return;
                    const percent = Math.round((event.loaded / event.total) * 100);
                    params.onProgress(percent);
                };

                xhr.onerror = () => reject(new Error('Attachment upload failed'));

                xhr.onload = () => {
                    if (xhr.status >= 200 && xhr.status < 300) {
                        try {
                            resolve(JSON.parse(xhr.responseText) as ChatMessage);
                        } catch {
                            reject(new Error('Invalid attachment upload response'));
                        }
                        return;
                    }

                    try {
                        const err = JSON.parse(xhr.responseText);
                        reject(new Error(err.detail || `HTTP ${xhr.status}`));
                    } catch {
                        reject(new Error(`HTTP ${xhr.status}`));
                    }
                };

                xhr.send(formData);
            }).catch((error: unknown) => {
                reject(error instanceof Error ? error : new Error('Attachment upload failed'));
            });
        });
    },
    downloadAttachment: async (tenderId: number, attachment: ChatAttachment) => {
        const token = await resolveAuthToken();
        const response = await fetchWithAuth(`/tenders/${tenderId}/chat/attachments/${attachment.id}/download`, {
            method: 'GET',
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });

        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: 'Download error' }));
            throw new Error(error.detail || `HTTP ${response.status}`);
        }

        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = attachment.filename || `attachment-${attachment.id}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.URL.revokeObjectURL(url);
    },
    exportRetrospective: async (tenderId: number) => {
        const token = await resolveAuthToken();
        const response = await fetchWithAuth(`/tenders/${tenderId}/chat/retrospective/export`, {
            method: 'GET',
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });

        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: 'Export error' }));
            throw new Error(error.detail || `HTTP ${response.status}`);
        }

        const disposition = response.headers.get('content-disposition') || '';
        let filename = `tender-${tenderId}-chat-retrospective.json`;
        const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
        if (utf8Match && utf8Match[1]) {
            try {
                filename = decodeURIComponent(utf8Match[1]);
            } catch {
                filename = utf8Match[1];
            }
        } else {
            const plainMatch = disposition.match(/filename="?([^";]+)"?/i);
            if (plainMatch && plainMatch[1]) {
                filename = plainMatch[1];
            }
        }

        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.URL.revokeObjectURL(url);
    },
};


const CHAT_PREFETCH_TTL_MS = 45_000;
const CHAT_PREFETCH_MAX_ENTRIES = 24;

type TenderChatContextCacheEntry = {
    value: TenderChatContextSnapshot | null;
    promise: Promise<TenderChatContextSnapshot> | null;
    cached_at: number;
};

type TenderChatRetrospectiveCacheEntry = {
    value: ChatRetrospective | null;
    promise: Promise<ChatRetrospective> | null;
    cached_at: number;
};

const tenderChatContextCache = new Map<number, TenderChatContextCacheEntry>();
const tenderChatRetrospectiveCache = new Map<number, TenderChatRetrospectiveCacheEntry>();

function pruneTenderChatContextCache(): void {
    const now = Date.now();
    for (const [key, entry] of tenderChatContextCache.entries()) {
        if (!entry.promise && now - entry.cached_at > CHAT_PREFETCH_TTL_MS) {
            tenderChatContextCache.delete(key);
        }
    }
    while (tenderChatContextCache.size > CHAT_PREFETCH_MAX_ENTRIES) {
        const oldestKey = tenderChatContextCache.keys().next().value;
        if (oldestKey === undefined) {
            break;
        }
        tenderChatContextCache.delete(oldestKey);
    }
}

function pruneTenderChatRetrospectiveCache(): void {
    const now = Date.now();
    for (const [key, entry] of tenderChatRetrospectiveCache.entries()) {
        if (!entry.promise && now - entry.cached_at > CHAT_PREFETCH_TTL_MS) {
            tenderChatRetrospectiveCache.delete(key);
        }
    }
    while (tenderChatRetrospectiveCache.size > CHAT_PREFETCH_MAX_ENTRIES) {
        const oldestKey = tenderChatRetrospectiveCache.keys().next().value;
        if (oldestKey === undefined) {
            break;
        }
        tenderChatRetrospectiveCache.delete(oldestKey);
    }
}

function isTenderChatContextFresh(entry: TenderChatContextCacheEntry | undefined): boolean {
    return Boolean(entry && Date.now() - entry.cached_at <= CHAT_PREFETCH_TTL_MS);
}

function isTenderChatRetrospectiveFresh(entry: TenderChatRetrospectiveCacheEntry | undefined): boolean {
    return Boolean(entry && Date.now() - entry.cached_at <= CHAT_PREFETCH_TTL_MS);
}

async function fetchTenderChatContext(tenderId: number): Promise<TenderChatContextSnapshot> {
    const [tender, room, messageData] = await Promise.all([
        tenderApi.get(tenderId),
        chatApi.getRoom(tenderId),
        chatApi.listMessages(tenderId, { limit: 100 }),
    ]);

    return {
        tender,
        room,
        messages: messageData.items || [],
        prefetched_at: Date.now(),
    };
}

async function fetchTenderChatRetrospective(tenderId: number): Promise<ChatRetrospective> {
    return chatApi.getRetrospective(tenderId, { timeline_limit: 200 });
}

export async function resolveTenderChatContext(tenderId: number, options: { preferCached?: boolean } = {}): Promise<TenderChatContextSnapshot> {
    if (!Number.isFinite(tenderId) || tenderId <= 0) {
        throw new Error('Invalid tender id');
    }

    const preferCached = options.preferCached ?? true;
    const existing = tenderChatContextCache.get(tenderId);
    if (existing?.promise) {
        return existing.promise;
    }
    if (preferCached && isTenderChatContextFresh(existing)) {
        if (existing?.value) {
            return existing.value;
        }
    }

    const promise = fetchTenderChatContext(tenderId)
        .then((value) => {
            tenderChatContextCache.set(tenderId, {
                value,
                promise: null,
                cached_at: Date.now(),
            });
            pruneTenderChatContextCache();
            return value;
        })
        .catch((error) => {
            const cached = tenderChatContextCache.get(tenderId);
            if (cached?.promise === promise) {
                tenderChatContextCache.delete(tenderId);
            }
            throw error;
        });

    tenderChatContextCache.set(tenderId, {
        value: null,
        promise,
        cached_at: Date.now(),
    });
    pruneTenderChatContextCache();

    return promise;
}

export async function resolveTenderChatRetrospective(tenderId: number, options: { preferCached?: boolean } = {}): Promise<ChatRetrospective> {
    if (!Number.isFinite(tenderId) || tenderId <= 0) {
        throw new Error('Invalid tender id');
    }

    const preferCached = options.preferCached ?? true;
    const existing = tenderChatRetrospectiveCache.get(tenderId);
    if (existing?.promise) {
        return existing.promise;
    }
    if (preferCached && isTenderChatRetrospectiveFresh(existing)) {
        if (existing?.value) {
            return existing.value;
        }
    }

    const promise = fetchTenderChatRetrospective(tenderId)
        .then((value) => {
            tenderChatRetrospectiveCache.set(tenderId, {
                value,
                promise: null,
                cached_at: Date.now(),
            });
            pruneTenderChatRetrospectiveCache();
            return value;
        })
        .catch((error) => {
            const cached = tenderChatRetrospectiveCache.get(tenderId);
            if (cached?.promise === promise) {
                tenderChatRetrospectiveCache.delete(tenderId);
            }
            throw error;
        });

    tenderChatRetrospectiveCache.set(tenderId, {
        value: null,
        promise,
        cached_at: Date.now(),
    });
    pruneTenderChatRetrospectiveCache();

    return promise;
}

export async function prefetchTenderChatContext(tenderId: number): Promise<void> {
    await resolveTenderChatContext(tenderId, { preferCached: true });
}

export async function prefetchTenderChatRetrospective(tenderId: number): Promise<void> {
    await resolveTenderChatRetrospective(tenderId, { preferCached: true });
}

export function consumePrefetchedTenderChatContext(tenderId: number): TenderChatContextSnapshot | null {
    const existing = tenderChatContextCache.get(tenderId);
    if (!isTenderChatContextFresh(existing) || !existing?.value) {
        return null;
    }

    tenderChatContextCache.delete(tenderId);
    return existing.value;
}

export function consumePrefetchedTenderChatRetrospective(tenderId: number): ChatRetrospective | null {
    const existing = tenderChatRetrospectiveCache.get(tenderId);
    if (!isTenderChatRetrospectiveFresh(existing) || !existing?.value) {
        return null;
    }

    tenderChatRetrospectiveCache.delete(tenderId);
    return existing.value;
}

export function resetTenderChatContextCacheForTest(): void {
    tenderChatContextCache.clear();
    tenderChatRetrospectiveCache.clear();
}

// ── Proposals ──

export const proposalApi = {
    list: (params?: Record<string, string>) => {
        const query = params ? '?' + new URLSearchParams(params).toString() : '';
        return request<{ items: Proposal[]; total: number }>(`/proposals${query}`);
    },
    get: (id: number) => request<ProposalDetail>(`/proposals/${id}`),
    create: (data: ProposalCreate) =>
        request<Proposal>('/proposals', { method: 'POST', body: data }),
    update: (id: number, data: Partial<ProposalCreate>) =>
        request<Proposal>(`/proposals/${id}`, { method: 'PUT', body: data }),
    updateSection: (proposalId: number, sectionId: number, data: Partial<Section>) =>
        request<Section>(`/proposals/${proposalId}/sections/${sectionId}`, {
            method: 'PUT',
            body: data,
        }),
    addSection: (proposalId: number, data: { title: string; content?: Record<string, unknown>; order?: number }) =>
        request<Section>(`/proposals/${proposalId}/sections`, {
            method: 'POST',
            body: data,
        }),
    bulkCreateSections: (proposalId: number, sections: string[]) =>
        request<Section[]>(`/proposals/${proposalId}/sections/bulk`, {
            method: 'POST',
            body: { sections },
        }),
    markDraftReady: (proposalId: number, data: ProposalDraftReadyRequest = {}) =>
        request<ProposalLifecycleActionResponse>(`/proposals/${proposalId}/draft-ready`, { method: 'POST', body: data }),
    updateSubmissionStatus: (proposalId: number, data: ProposalSubmissionStatusRequest) =>
        request<ProposalLifecycleActionResponse>(`/proposals/${proposalId}/submission-status`, { method: 'POST', body: data }),
};

// ── Content Library ──

export const contentApi = {
    list: (params?: Record<string, string>) => {
        const query = params ? '?' + new URLSearchParams(params).toString() : '';
        return request<{ items: ContentBlock[]; total: number }>(`/content-blocks${query}`);
    },
    get: (id: number) => request<ContentBlock>(`/content-blocks/${id}`),
    create: (data: ContentBlockCreate) =>
        request<ContentBlock>('/content-blocks', { method: 'POST', body: data }),
    update: (id: number, data: Partial<ContentBlockCreate>) =>
        request<ContentBlock>(`/content-blocks/${id}`, { method: 'PUT', body: data }),
    delete: (id: number) => request(`/content-blocks/${id}`, { method: 'DELETE' }),
};

// ── RAG ──

export type PlanningCoverageMode = 'disabled' | 'adaptive' | 'always_on';

export interface PlanningCoverageConfigData {
    enabled: boolean;
    mode: PlanningCoverageMode;
    slots: Record<string, boolean>;
    retrievers: Record<string, boolean>;
    topkPerSlot: number;
    maxSourcesPerSlot: number;
    globalMaxCoverageChunks: number;
    minScore: number;
    onlyTenderQueries: boolean;
    alwaysRunPlanner: boolean;
}

export interface PlanningCoverageTestRequest {
    query: string;
    config?: Partial<PlanningCoverageConfigData>;
}

export interface PlanningCoverageTestResult {
    queryClass: string;
    activated: boolean;
    slotsTriggered: string[];
    generatedQueries: Record<string, string[]>;
    notes: string[];
}

export interface TenderScopeCandidate {
    tender_id: number;
    title: string;
    score: number;
    hit_count: number;
}

export interface ResolveTenderScopeResponse {
    candidates: TenderScopeCandidate[];
}

export const ragApi = {
    query: (data: RAGQueryRequest, options: Pick<RequestOptions, 'signal'> = {}) =>
        request<RAGResponse>('/rag/query', { method: 'POST', body: data, signal: options.signal }),
    resolveTenderScope: (query: string, top_k = 3) =>
        request<ResolveTenderScopeResponse>('/rag/resolve-tender-scope', {
            method: 'POST',
            body: { query, top_k },
        }),
    streamQuery: (data: RAGQueryRequest, options?: StreamRequestOptions) =>
        streamRequest('/rag/query', { ...data, stream: true }, options),
    getHistory: () => request<{ id: number, query: string, response: string, created_at: string }[]>('/rag/history'),
    clearHistory: () => request<{ deleted: number }>('/rag/history', { method: 'DELETE' }),
    listDocuments: () => request<RagDocumentSummary[]>('/rag/documents'),
    generateSection: (data: GenerateSectionRequest) =>
        request<RAGResponse>('/rag/generate-section', { method: 'POST', body: data }),
    complianceCheck: (data: ComplianceCheckRequest) =>
        request<ComplianceResponse>('/rag/compliance-check', { method: 'POST', body: data }),
    analyzeRequirements: (text: string) =>
        request<RequirementsResponse>('/rag/analyze-requirements', {
            method: 'POST',
            body: { document_text: text },
        }),
    health: () => request<Record<string, unknown>>('/rag/health'),
    getLlmSettings: () => request<{
        temperature?: number | null;
        top_p?: number | null;
        presence_penalty?: number | null;
        frequency_penalty?: number | null;
        repeat_penalty?: number | null;
        repeat_last_n?: number | null;
        dry_multiplier?: number | null;
        dry_base?: number | null;
        dry_allowed_length?: number | null;
        max_tokens?: number | null;
    }>('/rag/llmsetting'),
    updateLlmSettings: (data: {
        temperature?: number | null;
        top_p?: number | null;
        presence_penalty?: number | null;
        frequency_penalty?: number | null;
        repeat_penalty?: number | null;
        repeat_last_n?: number | null;
        dry_multiplier?: number | null;
        dry_base?: number | null;
        dry_allowed_length?: number | null;
        max_tokens?: number | null;
    }) => request('/rag/llmsetting', { method: 'POST', body: data }),
};

export const planningCoverageApi = {
    getConfig: () => request<PlanningCoverageConfigData>('/planningcoverage/config'),
    updateConfig: (data: PlanningCoverageConfigData) =>
        request<PlanningCoverageConfigData>('/planningcoverage/config', { method: 'POST', body: data }),
    test: (data: PlanningCoverageTestRequest) =>
        request<PlanningCoverageTestResult>('/planningcoverage/test', { method: 'POST', body: data }),
};

// ── System ──

export const systemApi = {
    getCapabilities: () => request<SystemCapabilitiesData>('/system/capabilities'),
    getContainers: () => request<SystemContainer[]>('/system/containers'),
    getLogs: (containerName: string, tail?: number) => request<{ logs: string }>(`/system/logs/${containerName}${tail ? `?tail=${tail}` : ''}`),
    getStats: (containerName: string) => request<SystemContainerStats>(`/system/stats/${containerName}`),
    updateNginx: (data: { read_timeout: number, connect_timeout: number, send_timeout: number }) => request<any>('/system/nginx-timeout', { method: 'POST', body: data }),
    getAppSettings: () => request<AppSettingsData>('/system/app-settings'),
    updateAppSettings: (data: Partial<AppSettingsData>) => request<AppSettingsData>('/system/app-settings', { method: 'PUT', body: data }),
};

export interface SystemCapabilityStatus {
    available: boolean;
    reason: string | null;
}

export interface SystemCapabilitiesData {
    ops_agent: SystemCapabilityStatus;
    ops_monitoring: SystemCapabilityStatus;
    nginx_hot_reload: SystemCapabilityStatus;
}

export interface SystemContainer {
    id: string;
    name: string;
    status: string;
    health: string;
}

export interface SystemContainerStats {
    cpu_percent: number;
    memory_usage_mb: number;
    memory_limit_mb: number;
    memory_percent: number;
}

export interface AppSettingsData {
    rag_model?: string;
    nginx_read_timeout?: number;
    nginx_connect_timeout?: number;
    nginx_send_timeout?: number;
    admin_enabled?: boolean;
    anonymizer_enabled?: boolean;
}

export interface AnonymizerConfigData {
    entities: string[];
    ttl_seconds: number;
    strategy: 'redaction' | 'faking';
    min_confidence: number;
    mask_cig: boolean;
}

export interface AnonymizerStatsData {
    requests: number;
    sessions: number;
    entities_detected: number;
    deanonymize_requests: number;
    faking_requests?: number;
    fallback_events?: number;
    runtime_failure_count?: number;
    circuit_open?: boolean;
    circuit_open_events?: number;
    last_error_reason?: string | null;
}

export interface AnonymizerPolicyRuleData {
    mode?: 'internal_only' | 'external_anonymized';
    anonymizer_enabled?: boolean;
}

export interface AnonymizerPolicyData {
    default: AnonymizerPolicyRuleData;
    routes: Record<string, AnonymizerPolicyRuleData>;
    tenders: Record<string, AnonymizerPolicyRuleData>;
}

export interface EffectiveAnonymizerPolicyData {
    route_key: string;
    tender_id?: number | null;
    mode: 'internal_only' | 'external_anonymized';
    anonymizer_enabled: boolean;
    target_id?: number | null;
    target_kind?: string | null;
    target_provider?: string | null;
    target_base_url?: string | null;
    target_model?: string | null;
    target_timeout_ms?: number | null;
    target_use_anonymizer?: boolean | null;
    sources: string[];
}

export interface AnonymizerAuditEntryData {
    id: number;
    action: string;
    user_email: string;
    user_role: string;
    tender_id?: number | null;
    route_key?: string | null;
    llm_route?: string | null;
    anonymized?: boolean | null;
    target_id?: number | null;
    target_provider?: string | null;
    target_base_url?: string | null;
    session_token?: string | null;
    success: boolean;
    error_message?: string | null;
    payload_json?: Record<string, unknown> | null;
    created_at: string;
}

export interface AnonymizerLastRagDebugData {
    timestamp: string;
    mode: string;
    route_key: string;
    tender_id?: number | null;
    llm_route: string;
    anonymizer_enabled: boolean;
    anonymized: boolean;
    session_token?: string | null;
    target_id?: number | null;
    target_provider?: string | null;
    target_base_url?: string | null;
    anonymized_prompt_variables?: Record<string, string> | null;
    note?: string | null;
}

export interface AnonymizerChunkResult {
    text: string;
    anonymized_text: string;
    detections: Array<Record<string, unknown>>;
    replacements: Record<string, string>;
}

export interface AnonymizerTestResult {
    session_id: string;
    config: AnonymizerConfigData;
    chunk?: AnonymizerChunkResult;
    chunks?: AnonymizerChunkResult[];
    mapping?: Record<string, string>;
}

// ── Admin ──

export const adminApi = {
    listUsers: () => request<AdminUser[]>('/admin/users'),
    getAllTenderPermissions: () => request<TenderPermissionOverview[]>('/admin/tenders/permissions'),
    getTenderPermissions: (tenderId: number) =>
        request<TenderPermissionEntry[]>(`/admin/tenders/${tenderId}/permissions`),
    grantPermission: (tenderId: number, data: { user_id: number; permission: string }) =>
        request<TenderPermissionEntry>(`/admin/tenders/${tenderId}/permissions`, { method: 'POST', body: data }),
    revokePermission: (tenderId: number, userId: number) =>
        request(`/admin/tenders/${tenderId}/permissions/${userId}`, { method: 'DELETE' }),
};

export const kpiAdminApi = {
    getPortfolioOverview: () => request<KpiPortfolioOverview>('/admin/kpi/portfolio/overview'),
    getPortfolioBottlenecks: () => request<KpiPortfolioBottlenecks>('/admin/kpi/portfolio/bottlenecks'),
    getPortfolioIntelligence: () => request<KpiPortfolioIntelligence>('/admin/kpi/portfolio/intelligence'),
    resyncPortfolio: () => request<KpiPortfolioResyncResult>('/admin/kpi/portfolio/resync', { method: 'POST' }),
    getTenderSnapshot: (tenderId: number) => request<KpiTenderSnapshot>(`/admin/kpi/tenders/${tenderId}/snapshot`),
    getTenderDiagnostics: (tenderId: number) => request<KpiDiagnostics>(`/admin/kpi/tenders/${tenderId}/diagnostics`),
    getTenderTransitions: (tenderId: number) => request<KpiTransitions>(`/admin/kpi/tenders/${tenderId}/transitions`),
    getTenderForecast: (tenderId: number) => request<KpiForecast>(`/admin/kpi/tenders/${tenderId}/forecast`),
    recomputeTender: (tenderId: number) => request<KpiAnalysisJob>(`/admin/kpi/tenders/${tenderId}/recompute`, { method: 'POST' }),
    backfillTenderHistory: (tenderId: number) => request<KpiAnalysisJob>(`/admin/kpi/tenders/${tenderId}/history/backfill`, { method: 'POST' }),
    getLatestAnalysisJob: (tenderId: number) => request<KpiAnalysisJob>(`/admin/kpi/tenders/${tenderId}/analysis-jobs/latest`),
};

export const observabilityApi = {
    getWorkspace: (tenderId: number) => request<OperationalWorkspace>(`/tenders/${tenderId}/observability/workspace`),
    createContribution: (tenderId: number, data: ContributionUnitCreateRequest) =>
        request<ContributionUnitRecord>(`/tenders/${tenderId}/observability/contributions`, { method: 'POST', body: data }),
    createRequest: (tenderId: number, contributionId: number, data: ContributionRequestCreateRequest) =>
        request<ContributionRequestRecord>(`/tenders/${tenderId}/observability/contributions/${contributionId}/requests`, { method: 'POST', body: data }),
    receiveRequest: (tenderId: number, contributionId: number, requestId: number, data: ContributionRequestReceiveRequest) =>
        request<ContributionRequestRecord>(`/tenders/${tenderId}/observability/contributions/${contributionId}/requests/${requestId}/receive`, { method: 'POST', body: data }),
    createReview: (tenderId: number, contributionId: number, data: ReviewCycleCreateRequest) =>
        request<ReviewCycleRecord>(`/tenders/${tenderId}/observability/contributions/${contributionId}/reviews`, { method: 'POST', body: data }),
    completeReview: (tenderId: number, contributionId: number, reviewId: number, data: ReviewCycleCompleteRequest) =>
        request<ReviewCycleRecord>(`/tenders/${tenderId}/observability/contributions/${contributionId}/reviews/${reviewId}/complete`, { method: 'POST', body: data }),
    createRework: (tenderId: number, contributionId: number, data: ReworkCreateRequest) =>
        request<ReworkRecord>(`/tenders/${tenderId}/observability/contributions/${contributionId}/rework`, { method: 'POST', body: data }),
    resolveRework: (tenderId: number, contributionId: number, reworkId: number, data: ReworkResolveRequest) =>
        request<ReworkRecord>(`/tenders/${tenderId}/observability/contributions/${contributionId}/rework/${reworkId}/resolve`, { method: 'POST', body: data }),
    createGate: (tenderId: number, data: ComplianceGateCreateRequest) =>
        request<ComplianceGateRecord>(`/tenders/${tenderId}/observability/gates`, { method: 'POST', body: data }),
    decideGate: (tenderId: number, gateId: number, data: ComplianceGateDecisionRequest) =>
        request<ComplianceGateRecord>(`/tenders/${tenderId}/observability/gates/${gateId}/decision`, { method: 'POST', body: data }),
    createCall: (tenderId: number, data: CallSessionCreateRequest) =>
        request<CallSessionRecord>(`/tenders/${tenderId}/observability/calls`, { method: 'POST', body: data }),
    upsertAttendance: (tenderId: number, callId: number, data: AttendanceRecordUpsertRequest) =>
        request<AttendanceRecordItem>(`/tenders/${tenderId}/observability/calls/${callId}/attendance`, { method: 'POST', body: data }),
};

// ── Gateway Admin ──

export interface GatewayTarget {
    id: number;
    route_key: string;
    target_kind: string;
    connection_method?: 'llama_cpp' | 'openrouter' | 'copilot_cli';
    provider: string;
    base_url: string;
    model_name?: string | null;
    api_key?: string | null;
    has_api_key?: boolean;
    enabled: boolean;
    priority: number;
    timeout_ms: number;
    use_anonymizer: boolean;
    metadata_json?: Record<string, unknown>;
}

export const gatewayApi = {
    listTargets: () => request<GatewayTarget[]>('/gateway/targets'),
    createTarget: (data: Omit<GatewayTarget, 'id'>) =>
        request<GatewayTarget>('/gateway/targets', { method: 'POST', body: data }),
    updateTarget: (id: number, data: Partial<Omit<GatewayTarget, 'id'>>) =>
        request<GatewayTarget>(`/gateway/targets/${id}`, { method: 'PUT', body: data }),
    deleteTarget: (id: number) => request(`/gateway/targets/${id}`, { method: 'DELETE' }),
};

export interface CopilotProviderStatus {
    state: 'not_installed' | 'not_authenticated' | 'not_connected' | 'not_active' | 'connected' | 'error';
    cli_installed: boolean | null;
    authenticated: boolean;
    auth_mode: 'host' | 'container' | 'session';
    extension_installed: boolean | null;
    session_connected: boolean;
    base_url: string | null;
    message: string;
}

export const copilotApi = {
    getStatus: () => request<CopilotProviderStatus>('/copilot/status'),
};

export const anonymizerApi = {
    getConfig: () => request<AnonymizerConfigData>('/anonymizer/config'),
    updateConfig: (data: Partial<AnonymizerConfigData>) =>
        request<AnonymizerConfigData>('/anonymizer/config', { method: 'POST', body: data }),
    getStats: () => request<AnonymizerStatsData>('/anonymizer/stats'),
    getPolicy: () => request<AnonymizerPolicyData>('/anonymizer/policy'),
    updatePolicy: (data: AnonymizerPolicyData) =>
        request<AnonymizerPolicyData>('/anonymizer/policy', { method: 'PUT', body: data }),
    getEffectivePolicy: (params?: { route_key?: string; tender_id?: number }) => {
        const query = params
            ? '?' + new URLSearchParams(
                Object.entries(params)
                    .filter(([, value]) => value !== undefined && value !== null)
                    .reduce((acc, [key, value]) => ({ ...acc, [key]: String(value) }), {} as Record<string, string>)
            ).toString()
            : '';
        return request<EffectiveAnonymizerPolicyData>(`/anonymizer/policy/effective${query}`);
    },
    getAudit: (params?: { limit?: number }) => {
        const query = params
            ? '?' + new URLSearchParams(
                Object.entries(params)
                    .filter(([, value]) => value !== undefined && value !== null)
                    .reduce((acc, [key, value]) => ({ ...acc, [key]: String(value) }), {} as Record<string, string>)
            ).toString()
            : '';
        return request<AnonymizerAuditEntryData[]>(`/anonymizer/audit${query}`);
    },
    getLastRagDebug: () => request<AnonymizerLastRagDebugData | null>('/anonymizer/debug/last-rag'),
    test: (data: { text: string; session_id?: string; config?: Partial<AnonymizerConfigData> }) =>
        request<AnonymizerTestResult>('/anonymizer/test', { method: 'POST', body: data }),
    deanonymize: (data: { text: string; session_id: string }) =>
        request<{ session_id: string; text: string; mapping_size: number }>('/anonymizer/deanonymize', {
            method: 'POST',
            body: data,
        }),
};

// ── Types ──

export interface User {
    id: number;
    email: string;
    name: string;
    role: string;
    auth_source?: string | null;
}

export interface AuthResponse {
    access_token: string;
    token_type: string;
    user: User;
}

export interface TenderLifecycleDecisionRecord {
    decision: string;
    decided_at: string | null;
    reason_code: string | null;
    notes: string | null;
    actor_id: number | null;
}

export interface TenderLifecycleBidPlanRecord {
    plan_status: string;
    planned_at: string | null;
    owner_user_ids: number[];
    milestone_count: number | null;
    notes: string | null;
    actor_id: number | null;
}

export interface TenderLifecycleContributionWaveRecord {
    opened_at: string | null;
    contribution_count: number | null;
    department_count: number | null;
    notes: string | null;
    actor_id: number | null;
}

export interface TenderLifecycleDraftReadyRecord {
    proposal_id: number | null;
    ready_at: string | null;
    approved_section_count: number | null;
    total_section_count: number | null;
    actor_id: number | null;
}

export interface TenderLifecycleSubmissionStatusRecord {
    proposal_id: number | null;
    submission_status: string;
    occurred_at: string | null;
    channel: string | null;
    reference_id: string | null;
    error_code: string | null;
    error_message: string | null;
    actor_id: number | null;
}

export interface TenderLifecycleOutcomeRecord {
    outcome: string;
    recorded_at: string | null;
    reason_code: string | null;
    notes: string | null;
    actor_id: number | null;
}

export interface TenderLifecycleClarificationRecord {
    request_id: string;
    status: string;
    request_summary: string | null;
    deadline_at: string | null;
    source_label: string | null;
    response_summary: string | null;
    requested_at: string | null;
    submitted_at: string | null;
    closed_at: string | null;
    updated_at: string | null;
    actor_id: number | null;
}

export interface TenderLifecycleMetadata {
    decision?: TenderLifecycleDecisionRecord | null;
    bid_plan?: TenderLifecycleBidPlanRecord | null;
    contribution_wave?: TenderLifecycleContributionWaveRecord | null;
    draft_ready?: TenderLifecycleDraftReadyRecord | null;
    submission_status?: TenderLifecycleSubmissionStatusRecord | null;
    structured_outcome?: TenderLifecycleOutcomeRecord | null;
    clarifications?: TenderLifecycleClarificationRecord[];
}

export interface Tender {
    id: number;
    title: string;
    client: string | null;
    description: string | null;
    deadline: string | null;
    status: string;
    category: string | null;
    tags: string[];
    budget_estimate: number | null;
    proposal_id?: number | null;
    created_at: string;
    created_by: number | null;
    created_by_name: string | null;
    requirement_count?: number;
    lifecycle_metadata?: TenderLifecycleMetadata | null;
    ingestion_status?: string | null;
    ingestion_progress?: number | null;
}

export interface TenderDetail extends Tender {
    requirements: Requirement[];
}

export interface Requirement {
    id: number;
    requirement_text: string;
    category: string | null;
    priority: string;
    compliance_status: string;
    mapped_section_id: number | null;
    mapped_section_title: string | null;
    coverage_source?: string;
}

export interface RequirementCandidateRecord {
    id: number;
    candidate_position: number;
    summary_text: string;
    normalized_text: string;
    category: string | null;
    priority: string;
    confidence: number | null;
    source_document_ref: string | null;
    source_reference: string | null;
    created_at: string | null;
}

export interface RequirementExtractionRunRecord {
    id: number;
    source_document_ref: string | null;
    filename: string | null;
    extraction_method: string;
    candidate_count: number;
    metadata_json?: Record<string, unknown> | null;
    created_at: string | null;
    candidates: RequirementCandidateRecord[];
}

export interface RequirementExtractionRunListResponse {
    items: RequirementExtractionRunRecord[];
    total_runs: number;
}

export interface TenderImportWarning {
    code: string;
    title?: string | null;
    message: string;
    source?: string | null;
    severity?: string | null;
    status_code?: number | null;
    fallback_applied?: boolean;
    fallback_method?: string | null;
    fallback_message?: string | null;
}

export interface TenderImportStats {
    status: string;
    chunks?: number;
    entities?: number;
    point_ids?: string[];
    requirements_detected?: number;
    requirement_candidates?: Array<Record<string, unknown>>;
    requirement_extraction_method?: string;
    sections_detected?: number;
    graph_synced?: number | boolean | null;
    warnings: TenderImportWarning[];
    [key: string]: unknown;
}

export interface TenderImportResponse {
    message: string;
    tender_id: number;
    document_id: number;
    task_id: string;
    filename: string;
    status: string;
}

export interface DocumentResponse {
    id: number;
    filename: string;
    file_url: string;
    doc_type: string | null;
    file_size: number | null;
    mime_type: string | null;
    ingestion_status: string;
    ingestion_progress: number | null;
    chunk_count: number;
    error_message: string | null;
    source_kind: string | null;
    ingestion_started_at: string | null;
    ingestion_completed_at: string | null;
    ingestion_job_id: string | null;
    created_at: string | null;
    metadata_json: Record<string, unknown> | null;
}


export interface ConsolidatedRequirementRecord {
    id: number;
    canonical_text: string;
    normalized_text: string;
    category: string | null;
    priority: string;
    confidence: number | null;
    source_count: number;
    consolidation_method: string;
    review_state: string;
    graph_state: string;
    parent_requirement_id: number | null;
    parent_requirement_key: string | null;
    applicability: Record<string, unknown> | null;
    conditions: string[];
    exceptions: string[];
    metadata_json: Record<string, unknown> | null;
    created_at: string | null;
}

export interface ConsolidatedRequirementListResponse {
    items: ConsolidatedRequirementRecord[];
    total_items: number;
}

export interface RequirementRelationRecord {
    id: number;
    source_requirement_id: number;
    source_requirement_text: string;
    target_requirement_id: number;
    target_requirement_text: string;
    relation_type: string;
    confidence: number | null;
    review_state: string;
    graph_state: string;
    metadata_json: Record<string, unknown> | null;
    created_at: string | null;
}

export interface RequirementRelationListResponse {
    items: RequirementRelationRecord[];
    total_items: number;
}

export interface RequirementRelationReviewRequest {
    action: string;
    notes?: string;
    edit?: {
        source_requirement_id?: number;
        target_requirement_id?: number;
        relation_type?: string;
        confidence?: number;
    };
}

export interface RequirementRelationReviewRecord {
    id: number;
    action: string;
    previous_review_state: string | null;
    new_review_state: string;
    notes: string | null;
    actor_id: number | null;
    metadata_json: Record<string, unknown> | null;
    created_at: string | null;
}

export interface RequirementRelationReviewActionResponse {
    relation: RequirementRelationRecord;
    review: RequirementRelationReviewRecord;
}

export interface ConsolidatedRequirementReviewRequest {
    action: string;
    notes?: string;
    edit?: {
        canonical_text?: string;
        category?: string;
        priority?: string;
        parent_requirement_key?: string;
        applicability?: Record<string, unknown>;
        conditions?: string[];
        exceptions?: string[];
    };
    target_requirement_id?: number;
    split_requirements?: Array<{
        canonical_text: string;
        category?: string;
        priority?: string;
        parent_requirement_key?: string;
        applicability?: Record<string, unknown>;
        conditions?: string[];
        exceptions?: string[];
    }>;
}

export interface RequirementReviewRecord {
    id: number;
    action: string;
    previous_review_state: string | null;
    new_review_state: string;
    notes: string | null;
    actor_id: number | null;
    metadata_json: Record<string, unknown> | null;
    created_at: string | null;
}

export interface ConsolidatedRequirementReviewActionResponse {
    requirement: ConsolidatedRequirementRecord;
    review: RequirementReviewRecord;
}

export interface TenderCreate {
    title: string;
    client?: string;
    description?: string;
    deadline?: string;
    category?: string;
    tags?: string[];
    budget_estimate?: number;
}

export interface TenderUpdate {
    title?: string;
    client?: string;
    description?: string;
    deadline?: string;
    status?: string;
    category?: string;
    tags?: string[];
    budget_estimate?: number;
}

export interface TenderDecisionRequest {
    decision: string;
    decided_at?: string;
    reason_code?: string;
    notes?: string;
}

export interface TenderBidPlanRequest {
    plan_status?: string;
    planned_at?: string;
    owner_user_ids?: number[];
    milestone_count?: number;
    notes?: string;
}

export interface ContributionWaveRequest {
    opened_at?: string;
    contribution_count?: number;
    department_count?: number;
    notes?: string;
}

export interface TenderOutcomeRecordRequest {
    outcome: string;
    recorded_at?: string;
    reason_code?: string;
    notes?: string;
}

export interface TenderCoordinationRiskRequest {
    external_rework_id?: string;
    external_contribution_id?: string;
    severity?: string;
    reason_code?: string;
    notes?: string;
    occurred_at?: string;
}

export interface TenderCoordinationRecoveryRequest {
    external_rework_id?: string;
    external_contribution_id?: string;
    severity?: string;
    reason_code?: string;
    notes?: string;
    occurred_at?: string;
}

export interface TenderGateLifecycleRequest {
    external_gate_id?: string;
    gate_name?: string;
    external_rework_id?: string;
    reason_code?: string;
    notes?: string;
    occurred_at?: string;
}

export interface TenderClarificationCreateRequest {
    request_id?: string;
    request_summary: string;
    deadline_at?: string;
    source_label?: string;
    occurred_at?: string;
}

export interface TenderClarificationUpdateRequest {
    response_summary?: string;
    occurred_at?: string;
    source_label?: string;
}

export interface TenderLifecycleActionResponse {
    status: string;
    event_type: string;
    tender_id: number;
    payload: Record<string, unknown>;
}

export interface ProposalDraftReadyRequest {
    ready_at?: string;
}

export interface ProposalSubmissionStatusRequest {
    submission_status: string;
    occurred_at?: string;
    channel?: string;
    reference_id?: string;
    error_code?: string;
    error_message?: string;
}

export interface ProposalLifecycleActionResponse {
    status: string;
    event_type: string;
    proposal_id: number;
    payload: Record<string, unknown>;
}

export interface Proposal {
    id: number;
    tender_id: number;
    title: string;
    status: string;
    version: number;
    notes: string | null;
    created_at: string;
    section_count?: number;
}

export interface ProposalDetail extends Proposal {
    sections: Section[];
}

export interface Section {
    id: number;
    title: string;
    content: Record<string, unknown>;
    order: number;
    status: string;
    assigned_to: number | null;
}

export interface ProposalCreate {
    tender_id: number;
    title: string;
    notes?: string;
}

export interface ContentBlock {
    id: number;
    title: string;
    content: string;
    category: string | null;
    tags: string[];
    usage_count: number;
    quality_rating: number;
    created_at: string;
}

export interface ContentBlockCreate {
    title: string;
    content: string;
    category?: string;
    tags?: string[];
}

export type RAGRouteKey = 'tender' | 'global';
export type RAGContextMode = 'chunks' | 'full_document';

export interface RagDocumentSummary {
    id: number;
    filename: string;
    doc_type: string | null;
    tender_id: number | null;
    chunk_count: number;
    ingestion_status: string | null;
}

export interface RAGQueryRequest {
    query: string;
    mode?: string;
    filters?: Record<string, unknown>;
    top_k?: number;
    retrieval_top_k?: number;
    temperature?: number;
    stream?: boolean;
    save_history?: boolean;
    retrievers?: {
        dense?: boolean;
        sparse?: boolean;
        graph?: boolean;
    };
    fusion_weights?: {
        dense?: number;
        sparse?: number;
        graph?: number;
    };
    route_key?: RAGRouteKey;
    tender_id?: number | null;
    document_id?: number | null;
    context_mode?: RAGContextMode;
}

export interface GenerateSectionRequest {
    query: string;
    section_title: string;
    instructions?: string;
    requirements?: string;
}

export interface ComplianceCheckRequest {
    requirement: string;
    section_content: string;
}

export interface RAGResponse {
    answer: string;
    sources: { text: string; score: number; metadata: Record<string, unknown>; retriever_sources: string[]; source_scores: Record<string, number> }[];
    mode: string;
}

export interface ComplianceResponse {
    assessment: {
        status: string;
        explanation: string;
        gaps: string[];
        suggestions: string[];
    };
    sources: unknown[];
}

export interface RequirementsResponse {
    requirements: { text: string; category: string; priority: string }[];
    count: number;
}

export interface AdminUser {
    id: number;
    email: string;
    name: string;
    role: string;
    is_active: boolean;
    is_verified: boolean;
    created_at: string | null;
}

export interface TenderPermissionEntry {
    id: number;
    tender_id: number;
    user_id: number;
    user_name: string;
    user_email: string;
    permission: string;
    granted_by: number | null;
    created_at: string | null;
}

export interface TenderPermissionOverview {
    tender_id: number;
    tender_title: string;
    owner_id: number | null;
    owner_name: string | null;
    permissions: TenderPermissionEntry[];
}

export interface KpiAnalysisMetadata {
    formula_bundle_version: string | null;
    model_bundle_version: string | null;
    prompt_bundle_version: string | null;
    contract_version: string | null;
    health_rule_version: string | null;
    score_scale_internal: string | null;
    score_scale_external: string | null;
    markov_phase_scope: string[];
    markov_reliable_phase_scope: string[];
    semantic_priority: string[];
    canonical_source_types: string[];
    rollout_policy: string | null;
    qualitative_engine_kind: string | null;
    qualitative_engine_mode: string | null;
    semantic_official_enabled: boolean;
    semantic_engine_kind: string | null;
    semantic_execution_mode: string | null;
    semantic_bundle_version: string | null;
    semantic_kpis: string[];
    semantic_fallback_kpis: string[];
    semantic_fallback_policy_version: string | null;
    shadow_rollout_enabled: boolean;
    markov_rollout_enabled: boolean;
    calibrated_forecast_enabled: boolean;
    shadow_mode_enabled: boolean;
    shadow_engine_kind: string | null;
    shadow_execution_mode: string | null;
    shadow_bundle_version: string | null;
    shadow_kpis: string[];
    forecast_engine_active: string | null;
    forecast_engine_candidates: string[];
    forecast_signal_type: string | null;
    forecast_fallback_reason: string | null;
    heuristic_bundle_version: string | null;
    markov_model_active: boolean;
    markov_model_version: string | null;
    markov_state_scope: string[];
    markov_absorbing_states: string[];
    markov_transition_samples: number | null;
    markov_dataset_tenders: number | null;
    markov_current_state_support: number | null;
    markov_source_mix: Record<string, number>;
    markov_bundle_kind: string | null;
    markov_full_journey_enabled: boolean;
    markov_coverage_ratio: number | null;
    markov_projected_path: string[];
    markov_backtest_version: string | null;
    markov_backtest_sample_count: number | null;
    markov_backtest_submission_accuracy: number | null;
    markov_backtest_calibration_gap: number | null;
    forecast_driver_kpis: string[];
    forecast_driver_scores: Record<string, number>;
    forecast_primary_action_code: string | null;
    forecast_primary_action_confidence: number | null;
    forecast_decision_bundle_version: string | null;
    engine_kind: string | null;
    scored_kpis: string[];
    event_count: number | null;
    requirements_tracked: number | null;
    sections_tracked: number | null;
    reconstructed: boolean;
    replay_until: string | null;
    replay_source_event_type: string | null;
    source_job_type: string | null;
    history_points: number | null;
}

export interface KpiSemanticCoverageGap {
    external_requirement_id: string;
    reference: string | null;
    summary: string | null;
    priority: string | null;
    status: string;
    mapped_section_id: string | null;
}

export interface KpiSemanticRiskItem {
    code: string;
    severity: string;
    summary: string;
    related_requirement_id: string | null;
    evidence: string | null;
}

export interface KpiSemanticDimensionItem {
    code: string;
    severity: string;
    summary: string;
    evidence: string | null;
}

export interface KpiSemanticEvaluation {
    enabled: boolean;
    status: string;
    engine_kind: string | null;
    execution_mode: string | null;
    semantic_score: number | null;
    proxy_score: number | null;
    delta_vs_proxy: number | null;
    health: string;
    confidence: number | null;
    source_type: string;
    evidences: string[];
    criticalities: string[];
    recommendations: string[];
    formula_version: string | null;
    model_version: string | null;
    prompt_version: string | null;
    fallback_reason: string | null;
    coverage_gaps: KpiSemanticCoverageGap[];
    risk_items: KpiSemanticRiskItem[];
    dimension_items: KpiSemanticDimensionItem[];
}

export interface KpiSemanticShadowEvaluation {
    enabled: boolean;
    status: string;
    engine_kind: string | null;
    execution_mode: string | null;
    shadow_score: number | null;
    proxy_score: number | null;
    delta_vs_proxy: number | null;
    health: string;
    confidence: number | null;
    source_type: string;
    evidences: string[];
    criticalities: string[];
    recommendations: string[];
    formula_version: string | null;
    model_version: string | null;
    prompt_version: string | null;
    coverage_gaps: KpiSemanticCoverageGap[];
    risk_items: KpiSemanticRiskItem[];
}

export interface KpiScore {
    kpi_code: string;
    score: number | null;
    value: number | null;
    label: string | null;
    health: string;
    severity: string;
    source_type: string;
    provenance: string;
    confidence: number | null;
    evidences: string[];
    evidence: string[];
    criticalities: string[];
    recommendations: string[];
    recommendation: string | null;
    formula_version: string | null;
    model_version: string | null;
    prompt_version: string | null;
    semantic: KpiSemanticEvaluation | null;
    shadow: KpiSemanticShadowEvaluation | null;
}

export interface KpiServiceResponse {
    status?: string;
    degraded?: boolean;
    degraded_reason?: string | null;
    error_message?: string | null;
    upstream_status_code?: number | null;
}

export interface KpiTenderSnapshot extends KpiServiceResponse {
    status: string;
    external_tender_id: string;
    analytical_phase: string | null;
    health: string;
    generated_at: string | null;
    kpis: KpiScore[];
    notes: string[];
    analysis_metadata: KpiAnalysisMetadata;
}

export interface KpiDiagnostics extends KpiServiceResponse {
    status: string;
    external_tender_id: string;
    generated_at: string | null;
    summary: string;
    findings: string[];
    analysis_metadata: KpiAnalysisMetadata;
}

export interface KpiTransitionItem {
    from_state: string;
    to_state: string;
    occurred_at: string | null;
    cause: string | null;
    confidence: number | null;
    source_event_type?: string | null;
    source_type: string;
    related_entity_id?: string | null;
}

export interface KpiRequirementTransitionItem {
    external_requirement_id: string;
    summary: string | null;
    priority: string | null;
    compliance_status: string | null;
    mapped_section_id: string | null;
    mapped_section_title: string | null;
    section_status: string | null;
    driver_phase: string | null;
    driver: string;
    last_event_type: string | null;
}

export interface KpiSnapshotHistoryItem {
    snapshot_id: number;
    generated_at: string | null;
    analytical_phase: string | null;
    health: string;
    summary: string | null;
    reconstructed: boolean;
    replay_until: string | null;
    source_type: string;
    source_job_type: string | null;
    replay_source_event_type: string | null;
}

export interface KpiTransitions extends KpiServiceResponse {
    status: string;
    external_tender_id: string;
    generated_at: string | null;
    summary: string;
    items: KpiTransitionItem[];
    requirement_items: KpiRequirementTransitionItem[];
    history_items: KpiSnapshotHistoryItem[];
}

export interface KpiForecastScenario {
    name: string;
    probability: number | null;
    description: string | null;
    confidence: number | null;
    drivers: string[];
    recommended_action: string | null;
}

export interface KpiForecastDecisionAction {
    code: string;
    title: string;
    priority: 'now' | 'next' | 'watch';
    rationale: string;
    expected_impact: string | null;
    confidence: number | null;
    drivers: string[];
}

export type RehearsalHealthProjection = 'green' | 'amber' | 'red';

export interface RehearsalSummary {
    run_id: number | null;
    tender_id?: number | null;
    proposal_id?: number | null;
    last_rehearsal_at: string | null;
    overall_score: number | null;
    persona_divergence: number | null;
    blocking_findings: number;
    high_severity_rework_suggestions: number;
    health_projection: RehearsalHealthProjection | null;
    version: string;
}

export interface KpiForecast extends KpiServiceResponse {
    status: string;
    external_tender_id: string;
    generated_at: string | null;
    summary: string | null;
    overall_confidence: number | null;
    scenarios: KpiForecastScenario[];
    next_best_actions: KpiForecastDecisionAction[];
    analysis_metadata: KpiAnalysisMetadata;
    rehearsal_summary?: RehearsalSummary | null;
}

export interface KpiAnalysisJob {
    external_tender_id: string;
    job_id: number | null;
    job_type: string | null;
    job_status: string;
    requested_by: string | null;
    priority: string | null;
    reason: string | null;
    created_at: string | null;
    started_at: string | null;
    completed_at: string | null;
    updated_at: string | null;
    latest_snapshot_generated_at: string | null;
    error_message: string | null;
}

export interface KpiPortfolioOverview extends KpiServiceResponse {
    status: string;
    generated_at: string | null;
    portfolio_health: string;
    total_tenders: number;
    tenders_by_health: Record<string, number>;
    analytical_phases: Record<string, number>;
    critical_tenders: string[];
}

export interface KpiBottleneckItem {
    external_tender_id: string;
    bottleneck_type: string;
    summary: string;
    description?: string | null;
    health: string;
    severity?: string;
}

export interface KpiPortfolioBottlenecks extends KpiServiceResponse {
    status: string;
    generated_at: string | null;
    items: KpiBottleneckItem[];
}

export interface KpiPortfolioPhaseHotspot {
    phase: string;
    count: number;
    summary: string;
}

export interface KpiPortfolioRiskHotspot {
    code: string;
    count: number;
    severity: string;
    summary: string;
}

export interface KpiPortfolioWatchlistItem {
    external_tender_id: string;
    title: string;
    analytical_phase: string | null;
    health: string;
    summary: string;
}

export interface KpiPortfolioIntelligence extends KpiServiceResponse {
    status: string;
    generated_at: string | null;
    phase_hotspots: KpiPortfolioPhaseHotspot[];
    risk_hotspots: KpiPortfolioRiskHotspot[];
    outcome_trends: Record<string, number>;
    watchlist: KpiPortfolioWatchlistItem[];
    notes: string[];
}

export interface KpiPortfolioResyncItem {
    tender_id: number;
    delivered: boolean;
    upstream_status_code: number | null;
    error_message: string | null;
}

export interface KpiPortfolioResyncResult {
    status: string;
    generated_at: string | null;
    total_tenders: number;
    synced_tenders: number;
    failed_tenders: number;
    items: KpiPortfolioResyncItem[];
    notes: string[];
}

export interface ChatRoom {
    id: number;
    tender_id: number;
    is_official: boolean;
    status: string;
    opened_at: string | null;
    created_at: string | null;
    participant_count: number;
}

export interface ChatAttachment {
    id: number;
    message_id: number;
    filename: string;
    mime_type: string | null;
    size_bytes: number | null;
    created_at: string | null;
}

export interface ChatMessage {
    id: number;
    chat_room_id: number;
    sender_id: number | null;
    sender_name: string | null;
    message_type: string;
    text: string;
    attachments: ChatAttachment[];
    created_at: string | null;
}

export interface ChatMessageList {
    items: ChatMessage[];
    next_before_id: number | null;
}

export interface ChatParticipant {
    user_id: number;
    user_name: string | null;
    user_email: string | null;
    role: string;
    source: string;
    is_active: boolean;
    joined_at: string | null;
    left_at: string | null;
}

export interface ChatRetrospectiveTimelineItem {
    kind: string;
    created_at: string | null;
    message: ChatMessage | null;
    event_id: number | null;
    event_type: string | null;
    actor_id: number | null;
    actor_name: string | null;
    payload: Record<string, unknown> | null;
}

export interface ChatRetrospective {
    room: ChatRoom;
    participants: ChatParticipant[];
    message_count: number;
    attachment_count: number;
    event_count: number;
    first_message_at: string | null;
    last_message_at: string | null;
    generated_at: string;
    timeline: ChatRetrospectiveTimelineItem[];
}

export interface TenderChatContextSnapshot {
    tender: TenderDetail;
    room: ChatRoom;
    messages: ChatMessage[];
    prefetched_at: number;
}
// LLM Settings
export const llmSettingsApi = {
    get: () => request<{ id?: number | null; max_tokens?: number | null; temperature?: number | null; stop_tokens?: string | null; }>("/gateway/llm-settings"),
    update: (data: { max_tokens?: number | null; temperature?: number | null; stop_tokens?: string | null; }) => request('/gateway/llm-settings', { method: 'PUT', body: data }),
};







export interface OperationalSummary {
    tender_id: number;
    contribution_count: number;
    request_count: number;
    open_rework_count: number;
    open_gate_count: number;
    call_count: number;
}

export interface ContributionUnitRecord {
    id: number;
    tender_id: number;
    title: string;
    description: string | null;
    department_name: string | null;
    owner_user_id: number | null;
    proposal_section_id: number | null;
    due_at: string | null;
    status: string;
}

export interface ContributionRequestRecord {
    id: number;
    contribution_unit_id: number;
    requested_to_user_id: number | null;
    requested_to_label: string | null;
    request_channel: string | null;
    requested_at: string | null;
    due_at: string | null;
    sla_target_hours: number | null;
    sla_max_hours: number | null;
    response_received_at: string | null;
    response_summary: string | null;
    status: string;
}

export interface ReviewCycleRecord {
    id: number;
    contribution_unit_id: number;
    reviewer_id: number | null;
    stage_name: string;
    started_at: string | null;
    completed_at: string | null;
    outcome: string | null;
    notes: string | null;
    status: string;
}

export interface ReworkRecord {
    id: number;
    contribution_unit_id: number;
    review_cycle_id: number | null;
    assigned_to_user_id: number | null;
    severity: string;
    is_blocking: boolean;
    reason: string | null;
    due_at: string | null;
    requested_at: string | null;
    resolved_at: string | null;
    resolution_notes: string | null;
    status: string;
}

export interface ComplianceGateRecord {
    id: number;
    tender_id: number;
    contribution_unit_id: number | null;
    owner_user_id: number | null;
    gate_name: string;
    due_at: string | null;
    evaluated_at: string | null;
    decision_notes: string | null;
    status: string;
}

export interface AttendanceRecordItem {
    id: number;
    call_session_id: number;
    user_id: number | null;
    attendee_label: string | null;
    attendance_status: string;
    recorded_at: string | null;
    notes: string | null;
}

export interface CallSessionRecord {
    id: number;
    tender_id: number;
    title: string;
    scheduled_at: string;
    started_at: string | null;
    ended_at: string | null;
    status: string;
    attendance?: AttendanceRecordItem[];
}

export interface OperationalWorkspace {
    summary: OperationalSummary;
    contributions: ContributionUnitRecord[];
    requests: ContributionRequestRecord[];
    reviews: ReviewCycleRecord[];
    reworks: ReworkRecord[];
    gates: ComplianceGateRecord[];
    calls: CallSessionRecord[];
}

export interface ContributionUnitCreateRequest {
    title: string;
    description?: string;
    department_name?: string;
    owner_user_id?: number;
    proposal_section_id?: number;
    due_at?: string;
}

export interface ContributionRequestCreateRequest {
    requested_to_user_id?: number;
    requested_to_label?: string;
    request_channel?: string;
    requested_at?: string;
    due_at?: string;
    sla_target_hours?: number;
    sla_max_hours?: number;
    response_summary?: string;
}

export interface ContributionRequestReceiveRequest {
    response_received_at?: string;
    response_summary?: string;
}

export interface ReviewCycleCreateRequest {
    reviewer_id?: number;
    stage_name?: string;
    started_at?: string;
    notes?: string;
}

export interface ReviewCycleCompleteRequest {
    completed_at?: string;
    outcome?: string;
    notes?: string;
}

export interface ReworkCreateRequest {
    review_cycle_id?: number;
    assigned_to_user_id?: number;
    severity?: string;
    is_blocking?: boolean;
    reason?: string;
    due_at?: string;
    requested_at?: string;
}

export interface ReworkResolveRequest {
    resolved_at?: string;
    resolution_notes?: string;
}

export interface ComplianceGateCreateRequest {
    gate_name: string;
    contribution_unit_id?: number;
    owner_user_id?: number;
    due_at?: string;
    decision_notes?: string;
}

export interface ComplianceGateDecisionRequest {
    status: string;
    evaluated_at?: string;
    decision_notes?: string;
}

export interface CallSessionCreateRequest {
    title: string;
    scheduled_at: string;
}

export interface AttendanceRecordUpsertRequest {
    user_id?: number;
    attendee_label?: string;
    attendance_status: string;
    recorded_at?: string;
    notes?: string;
}

// ── Data Explorer ──

export interface QdrantCollectionInfo {
    name: string;
    points_count: number;
    vectors_count: number;
    indexed_vectors_count: number;
    dimension: number | null;
    distance: string;
    status: string;
    segments_count: number;
    on_disk_payload: boolean;
}

export interface QdrantSamplePoint {
    id: string;
    text_preview: string;
    metadata: Record<string, unknown>;
}

export interface Neo4jLabelCount {
    label: string;
    count: number;
}

export interface Neo4jRelTypeCount {
    type: string;
    count: number;
}

export interface Neo4jConstraint {
    name: string;
    type: string;
    entity_type: string;
    labels_or_types: string[];
    properties: string[];
}

export interface Neo4jOverview {
    total_nodes: number;
    total_relationships: number;
    node_labels: Neo4jLabelCount[];
    relationship_types: Neo4jRelTypeCount[];
    constraints: Neo4jConstraint[];
}

export interface Neo4jGraphNode {
    id: string;
    label: string;
    name: string;
}

export interface Neo4jGraphEdge {
    source: string;
    target: string;
    type: string;
    properties: Record<string, unknown>;
}

export interface Neo4jNodeDetail {
    id: string;
    labels: string[];
    properties: Record<string, unknown>;
}

export interface Neo4jRelationshipDetail {
    source_id: string;
    rel_type: string;
    rel_props: Record<string, unknown>;
    target_id: string;
    target_labels: string[];
    target_name: string;
}

export interface DataExplorerStatus {
    engine_initialized: boolean;
    qdrant_connected: boolean;
    qdrant_collections: number;
    neo4j_connected: boolean;
    neo4j_has_schema: boolean;
    data_ready: boolean;
}

export const dataExplorerApi = {
    status: () => request<DataExplorerStatus>('/data-explorer/status'),
    initialize: () => request<{ status: string }>('/data-explorer/initialize', { method: 'POST' }),
    qdrantOverview: () =>
        request<{ collections: QdrantCollectionInfo[] }>('/data-explorer/qdrant/overview'),
    qdrantSample: (collection: string, limit = 10, offset?: string) => {
        const params = new URLSearchParams({ limit: String(limit) });
        if (offset) params.set('offset', offset);
        return request<{ collection: string; items: QdrantSamplePoint[]; next_offset: string | null; count: number }>(
            `/data-explorer/qdrant/collection/${collection}/sample?${params}`
        );
    },
    qdrantPayloadKeys: (collection: string) =>
        request<{ collection: string; sampled_points: number; keys: Record<string, { count: number; type: string; sample_values: (string | null)[] }> }>(
            `/data-explorer/qdrant/collection/${collection}/payload-keys`
        ),
    neo4jOverview: () => request<Neo4jOverview>('/data-explorer/neo4j/overview'),
    neo4jSample: (label: string, limit = 20) =>
        request<{ label: string; nodes: Neo4jNodeDetail[]; relationships: Neo4jRelationshipDetail[] }>(
            `/data-explorer/neo4j/sample/${label}?limit=${limit}`
        ),
    neo4jGraphSnapshot: (limit = 100) =>
        request<{ nodes: Neo4jGraphNode[]; edges: Neo4jGraphEdge[] }>(
            `/data-explorer/neo4j/graph-snapshot?limit=${limit}`
        ),
};

export interface GraphfyRunSummary {
    id: number;
    document_id: number;
    tender_id: number;
    status: string;
    stage: string;
    progress: number;
    minio_bucket: string | null;
    minio_object_name: string | null;
    graph_json_sha256: string | null;
    relations_imported: number;
    error_message: string | null;
    created_at: string | null;
    started_at: string | null;
    completed_at: string | null;
    metadata_json: Record<string, unknown>;
}

export interface GraphfyDocumentRow {
    document_id: number;
    filename: string;
    tender_id: number;
    tender_title: string | null;
    ingestion_status: string;
    ingestion_progress: number;
    latest_run: GraphfyRunSummary | null;
    can_start: boolean;
    blocked_reason: string | null;
}

export interface GraphfyDocumentListResponse {
    feature_enabled: boolean;
    items: GraphfyDocumentRow[];
}

export const graphfyEnrichmentApi = {
    listDocuments: async (): Promise<GraphfyDocumentListResponse> => {
        return request<GraphfyDocumentListResponse>('/graphfy-enrichment/documents');
    },
    setFeatureEnabled: async (enabled: boolean): Promise<{ enabled: boolean }> => {
        return request<{ enabled: boolean }>('/graphfy-enrichment/feature', {
            method: 'POST',
            body: { enabled },
        });
    },
    startRun: async (documentId: number): Promise<GraphfyRunSummary> => {
        return request<GraphfyRunSummary>(
            '/graphfy-enrichment/documents/' + documentId + '/runs',
            { method: 'POST' },
        );
    },
    getRun: async (runId: number): Promise<GraphfyRunSummary> => {
        return request<GraphfyRunSummary>('/graphfy-enrichment/runs/' + runId);
    },
};

export interface IngestionMonitorRecord {
    id: number;
    filename: string;
    status: string;
    progress: number;
    error_message: string | null;
    created_at: string;
    tender_id: number | null;
    tender_title: string | null;
    uploaded_by: number | null;
    metadata_json?: Record<string, unknown> | null;
    current_stage?: string | null;
    current_stage_label?: string | null;
    current_stage_status?: string | null;
    current_stage_detail?: string | null;
}

export interface IngestionStats {
    total: number;
    processing: number;
    completed: number;
    failed: number;
    success_rate: number;
}

export const ingestionApi = {
    list: async (status?: string): Promise<IngestionMonitorRecord[]> => {
        const params = new URLSearchParams();
        if (status) params.append('status', status);
        const query = params.toString();
        return request<IngestionMonitorRecord[]>(`/ingestions${query ? `?${query}` : ''}`);
    },
    retry: async (documentId: number): Promise<{ document_id: number; task_id: string; status: string; message: string }> =>
        request(`/ingestions/${documentId}/retry`, { method: 'POST' }),
    getStats: async (): Promise<IngestionStats> => {
        return request<IngestionStats>('/ingestions/stats');
    },
};

// ── Intelligence (Wave 1 read-only tools) ──

export interface IntelligenceToolDescriptor {
    name: string;
    description: string;
    input_keys: string[];
}

export interface IntelligenceEnvelope<T = unknown> {
    tool: string;
    status: string;
    result: T;
}

export interface CoverageAnalyzerResult {
    tender_id: number;
    summary: {
        total_requirements: number;
        fully_covered: number;
        partially_covered: number;
        uncovered: number;
        high_priority_uncovered: number;
    };
    by_domain: Array<{
        domain: string;
        total: number;
        covered: number;
        partial: number;
        uncovered: number;
    }>;
    gaps: Array<{
        requirement_id: number;
        summary: string;
        priority: string;
        ontology_domain: string;
        ontology_subdomain: string;
        mapped_section_id: number | null;
        mapped_section_title: string | null;
        coverage_status: string;
        coverage_source: string;
    }>;
}

export interface EvidenceAuditorFinding {
    requirement_id: number;
    summary: string;
    priority: string;
    evidence_status: 'strong' | 'weak' | 'missing';
    expected_evidence_type: string;
    owner_role: string;
    ontology_domain: string;
    ontology_subdomain: string;
    mapped_section_id: number | null;
    mapped_section_title: string | null;
    has_citation_metadata: boolean;
}

export interface EvidenceAuditorResult {
    tender_id: number;
    only_high_priority: boolean;
    summary: {
        requirements_checked: number;
        strong_evidence: number;
        weak_evidence: number;
        missing_evidence: number;
    };
    findings: EvidenceAuditorFinding[];
}

export interface CompliancePanoramaResult {
    tender_id: number;
    health: 'green' | 'amber' | 'red';
    analytical_phase: string | null;
    auto_gate_status: string | null;
    summary: {
        failed_gates: number;
        open_gates: number;
        blocking_reworks: number;
        unresolved_requirements: number;
        high_priority_unresolved: number;
    };
    top_risks: Array<{ code: string; severity: string; summary: string }>;
    kpi_snapshot_delivered: boolean;
}

export type ContradictionKind =
    | 'requirement_vs_proposal'
    | 'proposal_vs_evidence'
    | 'requirement_vs_requirement';

export interface ContradictionFinding {
    kind: ContradictionKind;
    severity: 'low' | 'medium' | 'high' | 'critical';
    requirement_id: number;
    summary: string;
    evidence: string[];
    section_id?: number | null;
    related_requirement_id?: number | null;
    topic?: string | null;
}

export interface ContradictionFinderResult {
    tender_id: number;
    summary: {
        total: number;
        requirement_vs_proposal: number;
        proposal_vs_evidence: number;
        requirement_vs_requirement: number;
    };
    findings: ContradictionFinding[];
}

export type GraphPathStepKind =
    | 'requirement'
    | 'section'
    | 'contribution'
    | 'review'
    | 'rework'
    | 'gate';

export interface GraphPathStep {
    kind: GraphPathStepKind;
    id: number;
    label: string;
    status?: string | null;
    priority?: string | null;
    compliance_status?: string | null;
    department?: string | null;
    outcome?: string | null;
    is_blocking?: boolean;
    severity?: string | null;
}

export interface GraphPathExplainerResult {
    tender_id: number;
    requirement_id: number;
    found: boolean;
    narrative: string;
    path: GraphPathStep[];
}

export type RehearsalMode = 'full' | 'section' | 'pre_gate';
export type RehearsalRunStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
export type RehearsalFindingCategory =
    | 'coverage_gap'
    | 'weak_evidence'
    | 'contradiction'
    | 'clarity_issue'
    | 'compliance_risk'
    | 'delivery_risk';
export type RehearsalFindingSeverity = 'high' | 'medium' | 'low';
export type RehearsalScopeType = 'proposal_section' | 'requirement' | 'evidence' | 'gate';
export type RehearsalRecommendationState = 'proposed' | 'accepted' | 'dismissed';

export interface RehearsalPersonaFinding {
    category: RehearsalFindingCategory;
    severity: RehearsalFindingSeverity;
    summary: string;
    scope_type: RehearsalScopeType;
    scope_id: string;
    supporting_refs: string[];
}

export interface RehearsalPersonaQuestion {
    question: string;
    rationale: string | null;
}

export interface RehearsalPersonaEvaluation {
    persona_id: string;
    display_name: string;
    reviewer_type: string;
    score: number;
    findings: RehearsalPersonaFinding[];
    questions: RehearsalPersonaQuestion[];
    metrics: Record<string, unknown>;
}

export interface RehearsalRecommendation {
    id: number | null;
    scope_type: RehearsalScopeType;
    scope_id: string;
    severity: RehearsalFindingSeverity;
    is_blocking: boolean;
    rationale: string;
    suggested_owner_role: string | null;
    source_persona_id: string;
    status: RehearsalRecommendationState;
    linked_rework_action_id: number | null;
}

export interface RehearsalRun {
    id: number;
    tender_id: number;
    proposal_id: number;
    mode: RehearsalMode;
    status: RehearsalRunStatus;
    overall_score: number | null;
    health_projection: RehearsalHealthProjection | null;
    persona_divergence: number | null;
    started_at: string | null;
    completed_at: string | null;
    persona_results: RehearsalPersonaEvaluation[];
    recommendations: RehearsalRecommendation[];
    error_message: string | null;
    version: string;
}

export interface RehearsalCreateRequest {
    tender_id: number;
    proposal_id: number;
    proposal_section_ids?: number[];
    persona_ids?: string[];
    mode?: RehearsalMode;
    include_forecast_context?: boolean;
}

export interface RehearsalRecommendationAcceptRequest {
    assigned_to_user_id?: number | null;
    due_at?: string | null;
    severity?: RehearsalFindingSeverity | null;
    is_blocking?: boolean | null;
    notes?: string | null;
}

export interface RehearsalRecommendationDismissRequest {
    reason?: string | null;
}

export interface RehearsalRecommendationActionResponse {
    recommendation: RehearsalRecommendation;
    rework_action_id: number | null;
}

export type ProposalWriterMode =
    | 'draft'
    | 'rewrite'
    | 'improve'
    | 'address_rehearsal_findings';

export interface ProposalWriterRequest {
    tender_id: number;
    proposal_id: number;
    section_id: number;
    mode?: ProposalWriterMode;
    instruction?: string | null;
    apply?: boolean;
    use_rehearsal_summary?: boolean;
    use_contradiction_check?: boolean;
    use_evidence_audit?: boolean;
    use_coverage_analyzer?: boolean;
}

export interface ProposalWriterResult {
    tender_id: number;
    proposal_id: number;
    section_id: number;
    mode: ProposalWriterMode;
    draft_text: string;
    coverage_summary: Record<string, unknown>;
    evidence_summary: Record<string, unknown>;
    contradictions: Array<Record<string, unknown>>;
    rehearsal_context: Record<string, unknown> | null;
    warnings: string[];
    applied: boolean;
    agent_version: string;
}

export const intelligenceApi = {
    listTools: () =>
        request<{ tools: IntelligenceToolDescriptor[] }>('/intelligence/tools'),
    runCoverageAnalyzer: (tenderId: number) =>
        request<IntelligenceEnvelope<CoverageAnalyzerResult>>(
            '/intelligence/tools/coverage-analyzer',
            { method: 'POST', body: { tender_id: tenderId } },
        ),
    runEvidenceAuditor: (tenderId: number, onlyHighPriority: boolean = false) =>
        request<IntelligenceEnvelope<EvidenceAuditorResult>>(
            '/intelligence/tools/evidence-auditor',
            {
                method: 'POST',
                body: { tender_id: tenderId, only_high_priority: onlyHighPriority },
            },
        ),
    runCompliancePanorama: (tenderId: number) =>
        request<IntelligenceEnvelope<CompliancePanoramaResult>>(
            '/intelligence/tools/compliance-panorama',
            { method: 'POST', body: { tender_id: tenderId } },
        ),
    runContradictionFinder: (tenderId: number) =>
        request<IntelligenceEnvelope<ContradictionFinderResult>>(
            '/intelligence/tools/contradiction-finder',
            { method: 'POST', body: { tender_id: tenderId } },
        ),
    runGraphPathExplainer: (tenderId: number, requirementId: number) =>
        request<IntelligenceEnvelope<GraphPathExplainerResult>>(
            '/intelligence/tools/graph-path-explainer',
            {
                method: 'POST',
                body: { tender_id: tenderId, requirement_id: requirementId },
            },
        ),
    query: (tenderId: number, question: string, onlyHighPriority: boolean = false) =>
        request<IntelligenceAgentQueryResult>('/intelligence/query', {
            method: 'POST',
            body: {
                tender_id: tenderId,
                question,
                only_high_priority: onlyHighPriority,
            },
        }),
    createRehearsal: (payload: RehearsalCreateRequest) =>
        request<RehearsalRun>('/intelligence/rehearsals', {
            method: 'POST',
            body: payload,
        }),
    listRehearsals: (
        tenderId: number,
        opts?: { proposalId?: number; limit?: number },
    ) => {
        const params = new URLSearchParams({ tender_id: String(tenderId) });
        if (opts?.proposalId !== undefined) params.set('proposal_id', String(opts.proposalId));
        if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
        return request<RehearsalRun[]>(`/intelligence/rehearsals?${params.toString()}`);
    },
    getRehearsal: (runId: number) =>
        request<RehearsalRun>(`/intelligence/rehearsals/${runId}`),
    acceptRecommendation: (
        runId: number,
        recommendationId: number,
        body?: RehearsalRecommendationAcceptRequest,
    ) =>
        request<RehearsalRecommendationActionResponse>(
            `/intelligence/rehearsals/${runId}/recommendations/${recommendationId}/accept`,
            { method: 'POST', body: body ?? {} },
        ),
    dismissRecommendation: (
        runId: number,
        recommendationId: number,
        body?: RehearsalRecommendationDismissRequest,
    ) =>
        request<RehearsalRecommendationActionResponse>(
            `/intelligence/rehearsals/${runId}/recommendations/${recommendationId}/dismiss`,
            { method: 'POST', body: body ?? {} },
        ),
    getRehearsalSummary: (tenderId: number) =>
        request<RehearsalSummary>(
            `/intelligence/tenders/${tenderId}/rehearsal-summary`,
        ),
    runProposalWriter: (payload: ProposalWriterRequest) =>
        request<ProposalWriterResult>('/intelligence/proposal-writer/draft', {
            method: 'POST',
            body: payload,
        }),
};

export type IntelligenceAgentIntent =
    | 'coverage'
    | 'evidence'
    | 'panorama'
    | 'diagnostic'
    | 'contradiction'
    | 'unknown';

export type IntelligenceFindingSeverity = 'low' | 'medium' | 'high' | 'critical';

export type IntelligenceRecommendedActionKind =
    | 'review_uncovered_requirement'
    | 'strengthen_evidence'
    | 'address_failed_gate'
    | 'resolve_blocking_rework'
    | 'inspect_panorama'
    | 'review_contradiction'
    | 'follow_up_question';

export interface IntelligenceAgentFinding {
    summary: string;
    severity: IntelligenceFindingSeverity;
    source_tool: string;
    requirement_id: number | null;
    ontology_domain: string | null;
    reference: Record<string, unknown>;
}

export interface IntelligenceAgentRecommendedAction {
    kind: IntelligenceRecommendedActionKind;
    summary: string;
    requirement_id: number | null;
    reference: Record<string, unknown>;
}

export interface IntelligenceAgentQueryResult {
    tender_id: number;
    intent: IntelligenceAgentIntent;
    question: string;
    tools_used: string[];
    answer: string;
    findings: IntelligenceAgentFinding[];
    recommended_actions: IntelligenceAgentRecommendedAction[];
    raw_tool_outputs: Record<string, unknown>;
}
