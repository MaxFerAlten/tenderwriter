import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { Loader2, AlertCircle } from 'lucide-react';

declare global {
    interface Window {
        DocsAPI: {
            // Use any to avoid strict TypeScript constructor constraints with the OnlyOffice API
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            DocEditor: any;
        };
    }
}

export interface OnlyOfficeEditorProps {
    mode?: 'proposal' | 'library' | 'create' | 'tender_document';
    proposalId?: number;
    sectionId?: number;
    libraryBlockId?: number;
    documentId?: number;
    title: string;
    onlyofficeApiUrl: string;
    onConfigLoaded?: (config: any) => void;
    onDocumentStateChange?: (isDirty: boolean) => void;
}

interface EditorConfig {
    config: any;
    token: string;
    onlyoffice_url: string;
}

const ONLYOFFICE_LOAD_TIMEOUT_MS = 30_000;
const ONLYOFFICE_SCRIPT_LOAD_TIMEOUT_MS = 15_000;

const onlyOfficeScriptLoaders = new Map<string, Promise<void>>();

export function resetOnlyOfficeScriptLoadersForTest(): void {
    onlyOfficeScriptLoaders.clear();
}

export function loadOnlyOfficeApiScript(onlyofficeApiUrl: string): Promise<void> {
    if (window.DocsAPI) {
        return Promise.resolve();
    }

    const src = `${onlyofficeApiUrl}/web-apps/apps/api/documents/api.js`;
    const existingLoader = onlyOfficeScriptLoaders.get(src);
    if (existingLoader) {
        return existingLoader;
    }

    const loader = new Promise<void>((resolve, reject) => {
        let timeoutId: ReturnType<typeof setTimeout> | null = null;
        let scriptToRemove: HTMLScriptElement | null = null;
        const cleanup = () => {
            if (timeoutId !== null) {
                clearTimeout(timeoutId);
                timeoutId = null;
            }
            scriptToRemove?.removeEventListener('load', handleLoad);
            scriptToRemove?.removeEventListener('error', handleError);
        };
        const handleLoad = () => {
            cleanup();
            if (window.DocsAPI) {
                resolve();
                return;
            }

            if (scriptToRemove?.dataset.onlyofficeApi === 'true') {
                scriptToRemove.remove();
            }
            reject(
                new Error(
                    `OnlyOffice API loaded but DocsAPI is unavailable at ${onlyofficeApiUrl}`
                )
            );
        };

        const handleError = () => {
            cleanup();
            if (scriptToRemove?.dataset.onlyofficeApi === 'true') {
                scriptToRemove.remove();
            }
            reject(
                new Error(
                    `Cannot load OnlyOffice. Verify the server is running at ${onlyofficeApiUrl}`
                )
            );
        };

        timeoutId = setTimeout(() => {
            cleanup();
            if (scriptToRemove?.dataset.onlyofficeApi === 'true') {
                scriptToRemove.remove();
            }
            reject(
                new Error(
                    `OnlyOffice API did not load within ${ONLYOFFICE_SCRIPT_LOAD_TIMEOUT_MS / 1000} seconds. Verify the server is running at ${onlyofficeApiUrl}`
                )
            );
        }, ONLYOFFICE_SCRIPT_LOAD_TIMEOUT_MS);

        const existingScript = document.querySelector<HTMLScriptElement>(
            `script[src="${src}"], script[data-onlyoffice-api="true"]`
        );

        if (existingScript) {
            scriptToRemove = existingScript;
            existingScript.addEventListener('load', handleLoad, { once: true });
            existingScript.addEventListener('error', handleError, { once: true });
            return;
        }

        const script = document.createElement('script');
        scriptToRemove = script;
        script.src = src;
        script.setAttribute('data-onlyoffice-api', 'true');
        script.async = true;
        script.addEventListener('load', handleLoad, { once: true });
        script.addEventListener('error', handleError, { once: true });
        document.head.appendChild(script);
    }).catch((error) => {
        onlyOfficeScriptLoaders.delete(src);
        throw error;
    });

    onlyOfficeScriptLoaders.set(src, loader);
    return loader;
}

export default function OnlyOfficeEditor({
    mode = 'proposal',
    proposalId,
    sectionId,
    libraryBlockId,
    documentId,
    title,
    onlyofficeApiUrl,
    onConfigLoaded,
    onDocumentStateChange,
}: OnlyOfficeEditorProps) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const editorRef = useRef<any>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const initRunRef = useRef(0);
    const loadTimeoutRef = useRef<number | null>(null);
    const requestControllerRef = useRef<AbortController | null>(null);
    const onConfigLoadedRef = useRef(onConfigLoaded);
    const onDocumentStateChangeRef = useRef(onDocumentStateChange);
    onConfigLoadedRef.current = onConfigLoaded;
    onDocumentStateChangeRef.current = onDocumentStateChange;
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const editorContainerId = useMemo(() => {
        if (mode === 'create') return `onlyoffice-editor-create-${Math.random().toString(36).substring(7)}`;
        if (mode === 'library') return `onlyoffice-editor-lib-${libraryBlockId}`;
        if (mode === 'tender_document') return `onlyoffice-editor-doc-${documentId}`;
        return `onlyoffice-editor-${proposalId}-${sectionId}`;
    }, [mode, libraryBlockId, documentId, proposalId, sectionId]);

    // Initialize editor when script is loaded
    const initEditor = useCallback(async () => {
        const runId = ++initRunRef.current;
        if (loadTimeoutRef.current !== null) {
            window.clearTimeout(loadTimeoutRef.current);
        }
        requestControllerRef.current?.abort();
        const requestController = new AbortController();
        requestControllerRef.current = requestController;

        let didTimeOut = false;
        const timeoutId = window.setTimeout(() => {
            if (runId !== initRunRef.current) {
                return;
            }

            didTimeOut = true;
            loadTimeoutRef.current = null;
            requestController.abort();
            if (requestControllerRef.current === requestController) {
                requestControllerRef.current = null;
            }
            if (editorRef.current) {
                try {
                    editorRef.current.destroyEditor();
                } catch {
                    // ignore
                }
                editorRef.current = null;
            }

            setError(
                "L'editor OnlyOffice non ha completato il caricamento entro 30 secondi. Verifica la connessione al servizio e riprova."
            );
            setLoading(false);
        }, ONLYOFFICE_LOAD_TIMEOUT_MS);
        loadTimeoutRef.current = timeoutId;
        const clearLoadTimeout = () => {
            window.clearTimeout(timeoutId);
            if (loadTimeoutRef.current === timeoutId) {
                loadTimeoutRef.current = null;
            }
        };

        try {
            setLoading(true);
            setError(null);

            await loadOnlyOfficeApiScript(onlyofficeApiUrl);
            if (runId !== initRunRef.current || !window.DocsAPI) {
                return;
            }

            // Fetch document config from backend
            const token = localStorage.getItem('token');
            let apiUrl = '';
            if (mode === 'create') {
                apiUrl = '/api/onlyoffice/document/create';
            } else if (mode === 'library') {
                apiUrl = `/api/onlyoffice/document/library/${libraryBlockId}`;
            } else if (mode === 'tender_document') {
                apiUrl = `/api/onlyoffice/document/tender/${documentId}`;
            } else {
                apiUrl = `/api/onlyoffice/document/proposal/${proposalId}/${sectionId}`;
            }

            const response = await fetch(apiUrl, {
                headers: token
                    ? { Authorization: `Bearer ${token}` }
                    : {},
                signal: requestController.signal,
            });

            if (!response.ok) {
                const err = await response
                    .json()
                    .catch(() => ({ detail: 'Unknown error' }));

                if (runId !== initRunRef.current) {
                    return;
                }

                let errorMsg = err.detail;
                if (Array.isArray(err.detail)) {
                    errorMsg = err.detail.map((e: any) => `${e.loc?.join('.') || ''}: ${e.msg}`).join(', ');
                } else if (typeof err.detail === 'object') {
                    errorMsg = JSON.stringify(err.detail);
                }

                throw new Error(errorMsg || `HTTP ${response.status}`);
            }

            const config: EditorConfig = await response.json();
            if (requestControllerRef.current === requestController) {
                requestControllerRef.current = null;
            }
            if (runId !== initRunRef.current || didTimeOut) {
                return;
            }

            onConfigLoadedRef.current?.(config);

            // Destroy previous editor instance
            if (editorRef.current) {
                try {
                    editorRef.current.destroyEditor();
                } catch {
                    // ignore
                }
                editorRef.current = null;
            }

            // Clear container
            const container = document.getElementById(editorContainerId);
            if (container) {
                container.innerHTML = '';
            } else {
                throw new Error('OnlyOffice editor container not found');
            }

            // Initialize OnlyOffice editor
            // Note: The token from the backend contains the full configuration.
            // When JWT is enabled, the parameters in the token overwrite the parameters in the config object.
            editorRef.current = new window.DocsAPI.DocEditor(
                editorContainerId,
                {
                    ...config.config,
                    token: config.token,
                    events: {
                        onAppReady: () => {
                            if (runId !== initRunRef.current || didTimeOut) {
                                return;
                            }
                            clearLoadTimeout();
                            setError(null);
                            setLoading(false);
                        },
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        onDocumentStateChange: (event: any) => {
                            // event.data is true when document has unsaved changes
                            onDocumentStateChangeRef.current?.(!!event?.data);
                        },
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        onError: (event: any) => {
                            if (runId !== initRunRef.current || didTimeOut) {
                                return;
                            }
                            clearLoadTimeout();
                            console.error('OnlyOffice Error:', event);
                            // Detail error for debugging if it's an object
                            const detail = typeof event === 'object'
                                ? JSON.stringify(event)
                                : String(event);
                            setError(`OnlyOffice Error: ${detail}`);
                            setLoading(false);
                        },
                    },
                }
            );
        } catch (err) {
            if (requestControllerRef.current === requestController) {
                requestControllerRef.current = null;
            }
            if (runId !== initRunRef.current || didTimeOut) {
                return;
            }

            clearLoadTimeout();
            setError(
                err instanceof Error
                    ? err.message
                    : 'Error loading document'
            );
            setLoading(false);
        }
    }, [
        mode,
        proposalId,
        sectionId,
        libraryBlockId,
        documentId,
        editorContainerId,
        onlyofficeApiUrl,
    ]);

    useEffect(() => {
        void initEditor();

        return () => {
            initRunRef.current += 1;
            requestControllerRef.current?.abort();
            requestControllerRef.current = null;
            if (loadTimeoutRef.current !== null) {
                window.clearTimeout(loadTimeoutRef.current);
                loadTimeoutRef.current = null;
            }
            if (editorRef.current) {
                try {
                    editorRef.current.destroyEditor();
                } catch {
                    // ignore
                }
                editorRef.current = null;
            }
        };
    }, [initEditor]);

    return (
        <div
            ref={containerRef}
            style={{
                position: 'relative',
                width: '100%',
                height: '100%',
                borderRadius: 'var(--radius-md)',
                overflow: 'hidden',
                border: '1px solid var(--border-default)',
                background: 'var(--bg-secondary)',
            }}
        >
            {/* Loading overlay */}
            {loading && (
                <div
                    style={{
                        position: 'absolute',
                        inset: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        background: 'var(--bg-primary)',
                        zIndex: 10,
                        gap: '0.75rem',
                    }}
                >
                    <Loader2
                        size={28}
                        className="spin"
                        color="var(--accent-blue)"
                    />
                    <p
                        role="status"
                        aria-live="polite"
                        style={{
                            color: 'var(--text-muted)',
                            fontSize: '0.875rem',
                        }}
                    >
                        Loading editor for "{title}"...
                    </p>
                </div>
            )}

            {/* Error state */}
            {error && (
                <div
                    style={{
                        position: 'absolute',
                        inset: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        background: 'var(--bg-primary)',
                        zIndex: 10,
                        gap: '0.75rem',
                        padding: '2rem',
                    }}
                >
                    <AlertCircle size={32} color="#ef4444" />
                    <p
                        role="alert"
                        style={{
                            color: '#ef4444',
                            fontSize: '0.875rem',
                            textAlign: 'center',
                            maxWidth: '400px',
                        }}
                    >
                        {error}
                    </p>
                    <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => initEditor()}
                        style={{ marginTop: '0.5rem' }}
                    >
                        Riprova
                    </button>
                </div>
            )}

            {/* OnlyOffice editor container (Uncontrolled by React to prevent unmount crashes) */}
            <div
                style={{ width: '100%', height: '100%' }}
                dangerouslySetInnerHTML={{
                    __html: `<div id="${editorContainerId}" style="width: 100%; height: 100%;"></div>`
                }}
            />
        </div>
    );
}
