import { useState, useEffect, useRef, FC } from 'react';
import { motion } from 'framer-motion';
import {
    Save,
    RefreshCw,
    CheckCircle,
    XCircle,
    Loader2,
    AlertCircle,
    Server,
    Shield,
    Clock,
    Plus,
    Trash2,
    ToggleRight,
    ToggleLeft,
    Github,
} from 'lucide-react';
import {
    ragApi,
    systemApi,
    gatewayApi,
    copilotApi,
    llmSettingsApi,
    authApi,
    anonymizerApi,
    GatewayTarget,
    type SystemCapabilitiesData,
    type AnonymizerConfigData,
    type AnonymizerStatsData,
    type AnonymizerPolicyData,
    type AnonymizerPolicyRuleData,
    type EffectiveAnonymizerPolicyData,
    type AnonymizerAuditEntryData,
    type AnonymizerLastRagDebugData,
    type AnonymizerTestResult,
    CopilotProviderStatus,
} from '../api/client';
import { useAuth } from '../contexts/AuthContext';

interface RAGHealth {
    status: string;
    components?: Record<string, unknown>;
    model?: string;
    [key: string]: unknown;
}

let tempIdCounter = -1;

const ANONYMIZER_ENTITY_OPTIONS = [
    { key: 'PERSON', label: 'Persone' },
    { key: 'ORGANIZATION', label: 'Organizzazioni' },
    { key: 'LOCATION', label: 'Luoghi' },
    { key: 'CODICE_FISCALE', label: 'Codice fiscale' },
    { key: 'PARTITA_IVA', label: 'Partita IVA' },
    { key: 'IBAN', label: 'IBAN' },
] as const;

const DEFAULT_ANONYMIZER_CONFIG: AnonymizerConfigData = {
    entities: ['PERSON', 'CODICE_FISCALE', 'PARTITA_IVA', 'IBAN'],
    ttl_seconds: 3600,
    strategy: 'redaction',
    min_confidence: 0.35,
    mask_cig: false,
};

const DEFAULT_ANONYMIZER_POLICY: AnonymizerPolicyData = {
    default: {},
    routes: {},
    tenders: {},
};

const ROUTE_POLICY_OPTIONS = ['tender', 'opencode'] as const;
const GATEWAY_METHOD_OPTIONS = [
    { value: 'llama_cpp', label: 'Metodo attuale (llama.cpp / LM Studio)' },
    { value: 'openrouter', label: 'OpenRouter' },
    { value: 'copilot_cli', label: 'GitHub Copilot (sessione app)' },
] as const;

type GatewayConnectionMethod = (typeof GATEWAY_METHOD_OPTIONS)[number]['value'];

const isOpenRouterBaseUrl = (value?: string | null): boolean =>
    (value || '').toLowerCase().includes('openrouter.ai');

const getGatewayConnectionMethod = (target: Partial<GatewayTarget>): GatewayConnectionMethod =>
    target.connection_method === 'copilot_cli' || target.provider === 'copilot'
        ? 'copilot_cli'
        : target.connection_method === 'openrouter' || target.provider === 'openrouter' || isOpenRouterBaseUrl(target.base_url)
            ? 'openrouter'
            : 'llama_cpp';

const getGatewayProviderForMethod = (method: GatewayConnectionMethod): string =>
    method === 'openrouter' ? 'openrouter' : method === 'copilot_cli' ? 'copilot' : 'llama';

const formatGatewayMethodLabel = (method: GatewayConnectionMethod): string =>
    method === 'openrouter' ? 'OpenRouter' : method === 'copilot_cli' ? 'GitHub Copilot (sessione app)' : 'Metodo attuale';

const normalizeGatewayTarget = (target: GatewayTarget): GatewayTarget => {
    const connectionMethod = getGatewayConnectionMethod(target);
    return {
        ...target,
        connection_method: connectionMethod,
        provider: getGatewayProviderForMethod(connectionMethod),
        has_api_key: target.has_api_key ?? Boolean(target.api_key),
    };
};

const Settings: FC = () => {
    const { user } = useAuth();
    const [health, setHealth] = useState<RAGHealth | null>(null);
    const [loadingHealth, setLoadingHealth] = useState(true);
    const [healthError, setHealthError] = useState<string | null>(null);

    // ── All settings state ──
    const [profileName, setProfileName] = useState(user?.name || '');
    const [profileEmail, setProfileEmail] = useState(user?.email || '');
    const [ragModel, setRagModel] = useState('Llama 3 (8b)');
    const [readTimeout, setReadTimeout] = useState(300);
    const [connectTimeout, setConnectTimeout] = useState(300);
    const [sendTimeout, setSendTimeout] = useState(300);
    const [adminEnabled, setAdminEnabled] = useState(true);
    const [anonymizerEnabled, setAnonymizerEnabled] = useState(false);
    const [llmMaxTokens, setLlmMaxTokens] = useState<number | ''>(256);
    const [llmTemperature, setLlmTemperature] = useState<number | ''>(0.3);
    const [llmStopTokens, setLlmStopTokens] = useState<string>('');
    const [systemCapabilities, setSystemCapabilities] = useState<SystemCapabilitiesData | null>(null);
    const [capabilitiesLoading, setCapabilitiesLoading] = useState(false);
    const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
    const [anonymizerConfig, setAnonymizerConfig] = useState<AnonymizerConfigData>(DEFAULT_ANONYMIZER_CONFIG);
    const [anonymizerStats, setAnonymizerStats] = useState<AnonymizerStatsData | null>(null);
    const [anonymizerPolicy, setAnonymizerPolicy] = useState<AnonymizerPolicyData>(DEFAULT_ANONYMIZER_POLICY);
    const [anonymizerEffectivePolicy, setAnonymizerEffectivePolicy] = useState<EffectiveAnonymizerPolicyData | null>(null);
    const [anonymizerAuditEntries, setAnonymizerAuditEntries] = useState<AnonymizerAuditEntryData[]>([]);
    const [anonymizerLastRagDebug, setAnonymizerLastRagDebug] = useState<AnonymizerLastRagDebugData | null>(null);
    const [anonymizerLoading, setAnonymizerLoading] = useState(false);
    const [anonymizerError, setAnonymizerError] = useState<string | null>(null);
    const [anonymizerTesting, setAnonymizerTesting] = useState(false);
    const [anonymizerTestInput, setAnonymizerTestInput] = useState(
        'Mario Rossi ha CF RSSMRA85M01H501Z e coordina la gara CIG A1B2C3D4E5.'
    );
    const [anonymizerTestResult, setAnonymizerTestResult] = useState<AnonymizerTestResult | null>(null);
    const [anonymizerTestError, setAnonymizerTestError] = useState<string | null>(null);
    const [policyPreviewRouteKey, setPolicyPreviewRouteKey] = useState<'tender' | 'opencode'>('tender');
    const [policyPreviewTenderId, setPolicyPreviewTenderId] = useState<number | ''>('');
    const [policyDraftTenderId, setPolicyDraftTenderId] = useState<number | ''>('');

    // ── Global save state ──
    const [isSaving, setIsSaving] = useState(false);
    const [saveResult, setSaveResult] = useState<{ tone: 'success' | 'warning' | 'error'; message: string } | null>(null);

    // ── Gateway targets (local state, saved globally) ──
    const [gatewayTargets, setGatewayTargets] = useState<GatewayTarget[]>([]);
    const savedTargetsRef = useRef<GatewayTarget[]>([]);  // snapshot of DB state
    const [gwLoading, setGwLoading] = useState(false);
    const [gwError, setGwError] = useState<string | null>(null);
    const [copilotStatus, setCopilotStatus] = useState<CopilotProviderStatus | null>(null);
    const [copilotLoading, setCopilotLoading] = useState(false);
    const [copilotActionError, setCopilotActionError] = useState<string | null>(null);
    const [copilotTargetSaving, setCopilotTargetSaving] = useState(false);
    const [gwForm, setGwForm] = useState<Partial<Omit<GatewayTarget, 'id'>>>({
        route_key: 'tender',
        target_kind: 'docker',
        connection_method: 'llama_cpp',
        provider: 'llama',
        base_url: '',
        model_name: '',
        api_key: '',
        priority: 1,
        timeout_ms: 30000,
        enabled: true,
        use_anonymizer: false,
    });

    // ── Load functions ──

    const checkHealth = async () => {
        try {
            setLoadingHealth(true);
            setHealthError(null);
            const data = await ragApi.health();
            setHealth(data as RAGHealth);
        } catch (err) {
            setHealthError(err instanceof Error ? err.message : 'Could not reach backend');
        } finally {
            setLoadingHealth(false);
        }
    };

    const loadAllSettings = async () => {
        // Load profile
        try {
            const me = await authApi.me();
            setProfileName(me.name || '');
            setProfileEmail(me.email || '');
        } catch {
            // fallback to context user
        }

        // Load app settings
        try {
            const s = await systemApi.getAppSettings();
            if (s.rag_model) setRagModel(s.rag_model);
            if (s.nginx_read_timeout !== undefined) setReadTimeout(s.nginx_read_timeout);
            if (s.nginx_connect_timeout !== undefined) setConnectTimeout(s.nginx_connect_timeout);
            if (s.nginx_send_timeout !== undefined) setSendTimeout(s.nginx_send_timeout);
            if (s.admin_enabled !== undefined) setAdminEnabled(s.admin_enabled);
            if (s.anonymizer_enabled !== undefined) setAnonymizerEnabled(s.anonymizer_enabled);
        } catch {
            // defaults already set
        }

        // Load LLM settings (admin only)
        if (user?.role === 'admin') {
            try {
                const res = await llmSettingsApi.get();
                setLlmMaxTokens(res.max_tokens ?? '');
                setLlmTemperature(res.temperature ?? '');
                setLlmStopTokens(res.stop_tokens ?? '');
            } catch {
                // defaults
            }
        }
    };

    const loadAnonymizerPanel = async () => {
        if (user?.role !== 'admin') {
            return;
        }
        try {
            setAnonymizerLoading(true);
            setAnonymizerError(null);
            const [config, stats, policy, audit, lastRagDebug] = await Promise.all([
                anonymizerApi.getConfig(),
                anonymizerApi.getStats(),
                anonymizerApi.getPolicy(),
                anonymizerApi.getAudit({ limit: 8 }),
                anonymizerApi.getLastRagDebug(),
            ]);
            setAnonymizerConfig({
                entities: config.entities?.length ? config.entities : DEFAULT_ANONYMIZER_CONFIG.entities,
                ttl_seconds: config.ttl_seconds ?? DEFAULT_ANONYMIZER_CONFIG.ttl_seconds,
                strategy: config.strategy ?? DEFAULT_ANONYMIZER_CONFIG.strategy,
                min_confidence: config.min_confidence ?? DEFAULT_ANONYMIZER_CONFIG.min_confidence,
                mask_cig: config.mask_cig ?? DEFAULT_ANONYMIZER_CONFIG.mask_cig,
            });
            setAnonymizerStats(stats);
            setAnonymizerPolicy({
                default: policy.default || {},
                routes: policy.routes || {},
                tenders: policy.tenders || {},
            });
            setAnonymizerAuditEntries(audit);
            setAnonymizerLastRagDebug(lastRagDebug);
        } catch (err) {
            setAnonymizerError(err instanceof Error ? err.message : 'Impossibile caricare il modulo anonymizer.');
        } finally {
            setAnonymizerLoading(false);
        }
    };

    const loadEffectiveAnonymizerPolicy = async () => {
        if (user?.role !== 'admin') {
            return;
        }
        try {
            const effective = await anonymizerApi.getEffectivePolicy({
                route_key: policyPreviewRouteKey,
                tender_id: policyPreviewTenderId === '' ? undefined : Number(policyPreviewTenderId),
            });
            setAnonymizerEffectivePolicy(effective);
        } catch (err) {
            setAnonymizerError(err instanceof Error ? err.message : 'Impossibile calcolare la policy effettiva.');
        }
    };

    const loadGatewayTargets = async () => {
        try {
            setGwLoading(true);
            setGwError(null);
            const items = await gatewayApi.listTargets();
            const sorted = items
                .map((item) => normalizeGatewayTarget(item))
                .sort((a, b) => a.priority - b.priority);
            setGatewayTargets(sorted);
            savedTargetsRef.current = sorted.map((t) => ({ ...t })); // deep copy snapshot
        } catch {
            setGwError('Impossibile caricare le configurazioni del gateway.');
        } finally {
            setGwLoading(false);
        }
    };

    const loadCopilotStatus = async () => {
        setCopilotLoading(true);
        try {
            const status = await copilotApi.getStatus();
            setCopilotStatus(status);
            setCopilotActionError(null);
        } catch (err) {
            setCopilotStatus({
                state: 'error',
                cli_installed: null,
                authenticated: false,
                auth_mode: 'session',
                extension_installed: null,
                session_connected: false,
                base_url: null,
                message: err instanceof Error ? err.message : 'Bridge Copilot non raggiungibile.',
            });
        } finally {
            setCopilotLoading(false);
        }
    };

    const activateCopilotTarget = async (routeKey: 'tender' | 'global') => {
        if (!copilotStatus?.authenticated) return;
        try {
            setCopilotTargetSaving(true);
            setCopilotActionError(null);
            const currentTarget = gatewayTargets.find((target) =>
                target.route_key === routeKey && target.provider === 'copilot'
            );
            const enabledRoutePriorities = gatewayTargets
                .filter((target) =>
                    target.route_key === routeKey
                    && target.enabled
                    && target.id !== currentTarget?.id
                )
                .map((target) => target.priority);
            const priority = enabledRoutePriorities.length
                ? Math.min(1, ...enabledRoutePriorities) - 1
                : 1;
            if (currentTarget) {
                await gatewayApi.updateTarget(currentTarget.id, {
                    route_key: routeKey,
                    connection_method: 'copilot_cli',
                    provider: 'copilot',
                    base_url: copilotStatus?.base_url || 'http://host.docker.internal:8091',
                    model_name: 'auto',
                    enabled: true,
                    priority,
                    use_anonymizer: false,
                });
            } else {
                await gatewayApi.createTarget({
                    route_key: routeKey,
                    target_kind: 'docker',
                    connection_method: 'copilot_cli',
                    provider: 'copilot',
                    base_url: copilotStatus?.base_url || 'http://host.docker.internal:8091',
                    model_name: 'auto',
                    api_key: '',
                    enabled: true,
                    priority,
                    timeout_ms: 120000,
                    use_anonymizer: false,
                    metadata_json: {},
                });
            }
            await loadGatewayTargets();
            setSaveResult({
                tone: 'success',
                message: routeKey === 'global'
                    ? 'GitHub Copilot è attivo per AI Search globale.'
                    : 'GitHub Copilot è attivo come provider Tender.',
            });
        } catch (err) {
            setCopilotActionError(err instanceof Error ? err.message : 'Non è stato possibile attivare GitHub Copilot.');
        } finally {
            setCopilotTargetSaving(false);
        }
    };

    const loadSystemCapabilities = async () => {
        if (user?.role !== 'admin') {
            return;
        }
        try {
            setCapabilitiesLoading(true);
            setCapabilitiesError(null);
            const capabilities = await systemApi.getCapabilities();
            setSystemCapabilities(capabilities);
        } catch (err) {
            setCapabilitiesError(err instanceof Error ? err.message : 'Impossibile rilevare le capability infrastrutturali.');
        } finally {
            setCapabilitiesLoading(false);
        }
    };

    useEffect(() => {
        checkHealth();
        loadAllSettings();
        if (user?.role === 'admin') {
            loadGatewayTargets();
            loadCopilotStatus();
            loadSystemCapabilities();
            loadAnonymizerPanel();
            loadEffectiveAnonymizerPolicy();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user?.role]);

    useEffect(() => {
        if (user?.role === 'admin') {
            loadEffectiveAnonymizerPolicy();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [policyPreviewRouteKey, policyPreviewTenderId, user?.role]);

    // ── Gateway local-only operations ──

    const handleAddTarget = () => {
        const connectionMethod = getGatewayConnectionMethod(gwForm);
        if (!gwForm.base_url) {
            setGwError('Base URL obbligatoria');
            return;
        }
        if (connectionMethod === 'copilot_cli' && !copilotStatus?.authenticated) {
            setGwError('Autentica prima il tuo account GitHub Copilot.');
            return;
        }
        if (connectionMethod === 'openrouter' && !gwForm.model_name) {
            setGwError('Per OpenRouter devi indicare il modello.');
            return;
        }
        if (connectionMethod === 'openrouter' && !gwForm.api_key) {
            setGwError('Per OpenRouter devi inserire la API key.');
            return;
        }
        setGwError(null);
        const newTarget: GatewayTarget = {
            id: tempIdCounter--,  // negative temporary ID
            route_key: gwForm.route_key || 'tender',
            target_kind: gwForm.target_kind || 'docker',
            connection_method: connectionMethod,
            provider: getGatewayProviderForMethod(connectionMethod),
            base_url: gwForm.base_url,
            model_name: gwForm.model_name || '',
            api_key: gwForm.api_key || '',
            has_api_key: Boolean(gwForm.api_key),
            enabled: gwForm.enabled ?? true,
            priority: gwForm.priority ?? 1,
            timeout_ms: gwForm.timeout_ms ?? 30000,
            use_anonymizer: gwForm.use_anonymizer ?? false,
            metadata_json: {},
        };
        setGatewayTargets((prev) => [...prev, newTarget].sort((a, b) => a.priority - b.priority));
        setSaveResult({
            tone: 'warning',
            message: 'Target aggiunto in bozza locale. Premi "Salva Impostazioni" per salvarlo davvero nel database.',
        });
        setGwForm((f) => ({
            ...f,
            base_url: '',
            model_name: '',
            api_key: '',
        }));
    };

    const toggleEnable = (t: GatewayTarget) => {
        setGatewayTargets((prev) =>
            prev.map((x) => (x.id === t.id ? { ...x, enabled: !x.enabled } : x))
        );
    };

    const toggleTargetAnonymizer = (t: GatewayTarget) => {
        setGatewayTargets((prev) =>
            prev.map((x) => (x.id === t.id ? { ...x, use_anonymizer: !x.use_anonymizer } : x))
        );
    };

    const removeTarget = (id: number) => {
        setGatewayTargets((prev) => prev.filter((x) => x.id !== id));
    };

    const toggleAnonymizerEntity = (entity: string) => {
        setAnonymizerConfig((prev) => {
            const alreadyEnabled = prev.entities.includes(entity);
            return {
                ...prev,
                entities: alreadyEnabled
                    ? prev.entities.filter((item) => item !== entity)
                    : [...prev.entities, entity],
            };
        });
    };

    const updatePolicyRule = (
        scope: 'default' | 'routes' | 'tenders',
        key: string | null,
        field: 'mode' | 'anonymizer_enabled',
        value: string
    ) => {
        setAnonymizerPolicy((prev) => {
            const next: AnonymizerPolicyData = {
                default: { ...prev.default },
                routes: { ...prev.routes },
                tenders: { ...prev.tenders },
            };
            const rule: AnonymizerPolicyRuleData =
                scope === 'default'
                    ? { ...next.default }
                    : scope === 'routes'
                        ? { ...(next.routes[key || ''] || {}) }
                        : { ...(next.tenders[key || ''] || {}) };

            if (field === 'mode') {
                if (!value) {
                    delete rule.mode;
                } else {
                    rule.mode = value as AnonymizerPolicyRuleData['mode'];
                }
            } else if (value === 'inherit') {
                delete rule.anonymizer_enabled;
            } else {
                rule.anonymizer_enabled = value === 'enabled';
            }

            if (scope === 'default') {
                next.default = rule;
            } else if (scope === 'routes' && key) {
                next.routes[key] = rule;
            } else if (scope === 'tenders' && key) {
                if (Object.keys(rule).length === 0) {
                    delete next.tenders[key];
                } else {
                    next.tenders[key] = rule;
                }
            }

            return next;
        });
    };

    const addTenderPolicyOverride = () => {
        const tenderId = Number(policyDraftTenderId);
        if (!Number.isFinite(tenderId) || tenderId <= 0) {
            setAnonymizerError('Tender ID non valido per la policy override.');
            return;
        }
        setAnonymizerError(null);
        setAnonymizerPolicy((prev) => ({
            ...prev,
            tenders: {
                ...prev.tenders,
                [String(tenderId)]: prev.tenders[String(tenderId)] || {},
            },
        }));
        setPolicyDraftTenderId('');
    };

    const removeTenderPolicyOverride = (tenderKey: string) => {
        setAnonymizerPolicy((prev) => {
            const nextTenders = { ...prev.tenders };
            delete nextTenders[tenderKey];
            return {
                ...prev,
                tenders: nextTenders,
            };
        });
    };

    const handleRunAnonymizerTest = async () => {
        try {
            setAnonymizerTesting(true);
            setAnonymizerTestError(null);
            const result = await anonymizerApi.test({
                text: anonymizerTestInput,
                config: anonymizerConfig,
            });
            setAnonymizerTestResult(result);
            await loadAnonymizerPanel();
        } catch (err) {
            setAnonymizerTestError(err instanceof Error ? err.message : 'Test anonymizer fallito.');
        } finally {
            setAnonymizerTesting(false);
        }
    };

    // ── Single global save ──

    const handleSaveAll = async () => {
        setIsSaving(true);
        setSaveResult(null);
        const errors: string[] = [];
        const warnings: string[] = [];

        // 1) Save profile
        try {
            await authApi.updateProfile({ name: profileName, email: profileEmail });
        } catch (err) {
            errors.push(err instanceof Error ? err.message : 'Errore salvataggio profilo');
        }

        // 2) Save app settings
        try {
                await systemApi.updateAppSettings({
                    rag_model: ragModel,
                    nginx_read_timeout: readTimeout,
                    nginx_connect_timeout: connectTimeout,
                    nginx_send_timeout: sendTimeout,
                    admin_enabled: adminEnabled,
                    anonymizer_enabled: anonymizerEnabled,
                });
        } catch (err) {
            errors.push(err instanceof Error ? err.message : 'Errore salvataggio impostazioni app');
        }

        // 3) Save LLM settings (admin only)
        if (user?.role === 'admin') {
            try {
                await llmSettingsApi.update({
                    max_tokens: llmMaxTokens === '' ? null : Number(llmMaxTokens),
                    temperature: llmTemperature === '' ? null : Number(llmTemperature),
                    stop_tokens: llmStopTokens || null,
                });
            } catch (err) {
                errors.push(err instanceof Error ? err.message : 'Errore salvataggio LLM settings');
            }

            try {
                await anonymizerApi.updateConfig(anonymizerConfig);
            } catch (err) {
                errors.push(err instanceof Error ? err.message : 'Errore salvataggio configurazione anonymizer');
            }

            try {
                await anonymizerApi.updatePolicy(anonymizerPolicy);
            } catch (err) {
                errors.push(err instanceof Error ? err.message : 'Errore salvataggio policy anonymizer');
            }
        }

        // 4) Apply nginx hot-reload (best-effort, only when available)
        if (user?.role === 'admin' && systemCapabilities?.nginx_hot_reload.available) {
            try {
                await systemApi.updateNginx({
                    read_timeout: readTimeout,
                    connect_timeout: connectTimeout,
                    send_timeout: sendTimeout,
                });
            } catch (err) {
                warnings.push(err instanceof Error ? `Timeout salvati, ma non applicati live: ${err.message}` : 'Timeout salvati, ma hot-reload Nginx non disponibile.');
            }
        }

        // 5) Sync gateway targets
        if (user?.role === 'admin') {
            const saved = savedTargetsRef.current;
            const current = gatewayTargets;
            const savedIds = new Set(saved.map((t) => t.id));
            const currentIds = new Set(current.map((t) => t.id));

            for (const t of current) {
                const method = getGatewayConnectionMethod(t);
                if (!t.base_url?.trim()) {
                    errors.push(`Target gateway senza Base URL (${t.route_key})`);
                    continue;
                }
                if (method === 'openrouter' && !t.model_name?.trim()) {
                    errors.push(`Target OpenRouter ${t.base_url} senza model_name`);
                }
                if (method === 'openrouter' && !(t.api_key?.trim() || t.has_api_key)) {
                    errors.push(`Target OpenRouter ${t.base_url} senza API key`);
                }
            }

            if (errors.length > 0) {
                setSaveResult({ tone: 'error', message: errors.join(' · ') });
                setIsSaving(false);
                return;
            }

            // Delete: in saved but not in current
            for (const t of saved) {
                if (!currentIds.has(t.id)) {
                    try {
                        await gatewayApi.deleteTarget(t.id);
                    } catch (err) {
                        errors.push(`Errore cancellazione target ${t.base_url}`);
                    }
                }
            }

            // Create: in current with negative IDs (new)
            for (const t of current) {
                if (t.id < 0) {
                    try {
                        await gatewayApi.createTarget({
                            route_key: t.route_key,
                            target_kind: t.target_kind,
                            connection_method: t.connection_method,
                            provider: t.provider,
                            base_url: t.base_url,
                            model_name: t.model_name || '',
                            api_key: t.api_key || '',
                            enabled: t.enabled,
                            priority: t.priority,
                            timeout_ms: t.timeout_ms,
                            use_anonymizer: t.use_anonymizer,
                            metadata_json: {},
                        } as any);
                    } catch (err) {
                        errors.push(`Errore creazione target ${t.base_url}`);
                    }
                }
            }

            // Update: in both but with changed persisted flags
            for (const t of current) {
                if (t.id > 0 && savedIds.has(t.id)) {
                    const original = saved.find((s) => s.id === t.id);
                    const updatePayload: Partial<Omit<GatewayTarget, 'id'>> = {};
                    if (original && original.enabled !== t.enabled) {
                        updatePayload.enabled = t.enabled;
                    }
                    if (original && original.use_anonymizer !== t.use_anonymizer) {
                        updatePayload.use_anonymizer = t.use_anonymizer;
                    }
                    if (Object.keys(updatePayload).length > 0) {
                        try {
                            await gatewayApi.updateTarget(t.id, updatePayload);
                        } catch (err) {
                            errors.push(`Errore aggiornamento target ${t.base_url}`);
                        }
                    }
                }
            }

            // Reload gateway targets from DB to get real IDs
            try {
                const items = await gatewayApi.listTargets();
                const sorted = items
                    .map((item) => normalizeGatewayTarget(item))
                    .sort((a, b) => a.priority - b.priority);
                setGatewayTargets(sorted);
                savedTargetsRef.current = sorted.map((t) => ({ ...t }));
            } catch {
                // ignore reload error
            }

            try {
                await loadAnonymizerPanel();
            } catch {
                // ignore refresh error
            }
            try {
                await loadEffectiveAnonymizerPolicy();
            } catch {
                // ignore refresh error
            }
        }

        if (errors.length > 0) {
            const message = warnings.length > 0 ? `${errors.join(' · ')} · ${warnings.join(' · ')}` : errors.join(' · ');
            setSaveResult({ tone: 'error', message });
        } else if (warnings.length > 0) {
            setSaveResult({ tone: 'warning', message: `Impostazioni salvate. ${warnings.join(' · ')}` });
        } else {
            setSaveResult({ tone: 'success', message: 'Tutte le impostazioni sono state salvate con successo!' });
        }
        setIsSaving(false);
    };

    const statusIcon = (ok: boolean) =>
        ok ? <CheckCircle size={16} color="#10b981" /> : <XCircle size={16} color="#ef4444" />;

    return (
        <motion.div
            className="animate-in"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            transition={{ duration: 0.3 }}
            style={{ maxWidth: '56rem', margin: '0 auto' }}
        >
            <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                    <h1 className="page-title">Settings</h1>
                    <p className="page-subtitle">Manage your application preferences and configurations.</p>
                </div>
                <button
                    className="btn btn-primary"
                    onClick={handleSaveAll}
                    disabled={isSaving}
                    style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: '180px', justifyContent: 'center' }}
                >
                    {isSaving ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
                    {isSaving ? 'Salvataggio...' : 'Salva Impostazioni'}
                </button>
            </div>

            {/* Global save feedback */}
            {saveResult && (
                <div style={{
                    padding: '0.75rem 1rem',
                    borderRadius: 'var(--radius-sm)',
                    background: saveResult.tone === 'success'
                        ? 'rgba(16, 185, 129, 0.1)'
                        : saveResult.tone === 'warning'
                            ? 'rgba(245, 158, 11, 0.1)'
                            : 'rgba(239, 68, 68, 0.1)',
                    color: saveResult.tone === 'success'
                        ? '#10b981'
                        : saveResult.tone === 'warning'
                            ? '#d97706'
                            : '#ef4444',
                    fontSize: '0.85rem',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    marginBottom: '1.5rem',
                    border: saveResult.tone === 'success'
                        ? '1px solid rgba(16, 185, 129, 0.3)'
                        : saveResult.tone === 'warning'
                            ? '1px solid rgba(245, 158, 11, 0.3)'
                            : '1px solid rgba(239, 68, 68, 0.3)',
                }}>
                    {saveResult.tone === 'success' ? <CheckCircle size={16} /> : <AlertCircle size={16} />}
                    {saveResult.message}
                </div>
            )}

            <div style={{ display: 'grid', gap: '1.5rem' }}>
                {/* System Status */}
                <div className="card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                        <h2 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '1.1rem' }}>
                            <Server size={20} />
                            System Status
                        </h2>
                        <button className="btn btn-ghost btn-sm" onClick={checkHealth} disabled={loadingHealth}>
                            {loadingHealth ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                            Refresh
                        </button>
                    </div>

                    {healthError && (
                        <div style={{ padding: '0.75rem', borderRadius: 'var(--radius-sm)', background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '1rem' }}>
                            <AlertCircle size={16} />
                            Backend unreachable — make sure the API server is running.
                        </div>
                    )}

                    {loadingHealth && !healthError && (
                        <div style={{ textAlign: 'center', padding: '1.5rem 0' }}>
                            <div className="spinner" style={{ margin: '0 auto' }} />
                            <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', marginTop: '0.5rem' }}>Checking system health...</p>
                        </div>
                    )}

                    {health && !loadingHealth && (
                        <div style={{ display: 'grid', gap: '0.5rem' }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.75rem', background: 'var(--bg-glass)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)' }}>
                                <span style={{ fontWeight: 500 }}>API Server</span>
                                <span style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.85rem' }}>
                                    {statusIcon(true)} Online
                                </span>
                            </div>

                            {health.components && typeof health.components === 'object' && (
                                Object.entries(health.components).map(([key, value]) => (
                                    <div key={key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.75rem', background: 'var(--bg-glass)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)' }}>
                                        <span style={{ fontWeight: 500, textTransform: 'capitalize' }}>{key.replace('_', ' ')}</span>
                                        <span style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.85rem' }}>
                                            {statusIcon(value === 'ok' || value === true || value === 'healthy')}
                                            {String(value)}
                                        </span>
                                    </div>
                                ))
                            )}

                            {!health.components && (
                                Object.entries(health)
                                    .filter(([key]) => key !== 'status')
                                    .map(([key, value]) => (
                                        <div key={key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.75rem', background: 'var(--bg-glass)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)' }}>
                                            <span style={{ fontWeight: 500, textTransform: 'capitalize' }}>{key.replace(/_/g, ' ')}</span>
                                            <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>{String(value)}</span>
                                        </div>
                                    ))
                            )}
                        </div>
                    )}
                </div>

                {/* Profile Section */}
                <div className="card">
                    <h2 style={{ fontSize: '1.1rem', marginBottom: '1rem' }}>Profile Settings</h2>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                        <div className="form-group">
                            <label className="form-label">Full Name</label>
                            <input
                                type="text"
                                className="form-input"
                                placeholder="John Doe"
                                value={profileName}
                                onChange={(e) => setProfileName(e.target.value)}
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">Email Address</label>
                            <input
                                type="email"
                                className="form-input"
                                placeholder="john@example.com"
                                value={profileEmail}
                                onChange={(e) => setProfileEmail(e.target.value)}
                            />
                        </div>
                    </div>
                </div>

                {/* RAG Configuration */}
                <div className="card">
                    <h2 style={{ fontSize: '1.1rem', marginBottom: '1rem' }}>RAG Engine Configuration</h2>
                    <div style={{ display: 'grid', gap: '0.75rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '1rem', background: 'var(--bg-glass)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)' }}>
                            <div>
                                <h3 style={{ fontWeight: 500, fontSize: '0.9rem' }}>LLM Model</h3>
                                <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Select the model used for text generation</p>
                            </div>
                            <select
                                className="form-select"
                                style={{ maxWidth: 200 }}
                                value={ragModel}
                                onChange={(e) => setRagModel(e.target.value)}
                            >
                                <option>Llama 3 (8b)</option>
                                <option>Mistral 7b</option>
                                <option>Qwen 2.5</option>
                            </select>
                        </div>
                    </div>
                </div>

                {/* Admin Only: Infrastructure Settings */}
                {user?.role === 'admin' && (
                    <div className="card" style={{ borderColor: 'var(--accent-blue)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem' }}>
                            <h2 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '1.1rem', color: 'var(--accent-blue)', margin: 0 }}>
                                <Shield size={20} />
                                Infrastruttura (Admin)
                            </h2>
                            <button className="btn btn-ghost btn-sm" onClick={loadSystemCapabilities} disabled={capabilitiesLoading}>
                                {capabilitiesLoading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                                Ops Status
                            </button>
                        </div>
                        <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginBottom: '1.5rem' }}>
                            Configurazione avanzata dei componenti di sistema.
                        </p>

                        {capabilitiesError && (
                            <div style={{ marginBottom: '1rem', padding: '0.75rem', borderRadius: 'var(--radius-sm)', background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444', fontSize: '0.85rem' }}>
                                {capabilitiesError}
                            </div>
                        )}

                        {systemCapabilities && (
                            <div style={{ display: 'grid', gap: '0.75rem', marginBottom: '1.25rem' }}>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', alignItems: 'center', padding: '0.85rem 1rem', background: 'var(--bg-glass)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)' }}>
                                    <div>
                                        <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Ops Agent</div>
                                        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                                            {systemCapabilities.ops_agent.reason || 'Servizio privilegiato interno disponibile.'}
                                        </div>
                                    </div>
                                    <span style={{ fontSize: '0.8rem', color: systemCapabilities.ops_agent.available ? '#10b981' : '#d97706' }}>
                                        {systemCapabilities.ops_agent.available ? 'Connected' : 'Unavailable'}
                                    </span>
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', alignItems: 'center', padding: '0.85rem 1rem', background: 'var(--bg-glass)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)' }}>
                                    <div>
                                        <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Live Nginx Apply</div>
                                        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                                            {systemCapabilities.nginx_hot_reload.reason || 'I timeout possono essere applicati live sul container frontend.'}
                                        </div>
                                    </div>
                                    <span style={{ fontSize: '0.8rem', color: systemCapabilities.nginx_hot_reload.available ? '#10b981' : '#d97706' }}>
                                        {systemCapabilities.nginx_hot_reload.available ? 'Enabled' : 'Disabled'}
                                    </span>
                                </div>
                            </div>
                        )}

                        <div style={{ display: 'grid', gap: '1.25rem' }}>
                            {/* Nginx Timeouts */}
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1rem', background: 'var(--bg-glass)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                    <Clock size={16} />
                                    <h3 style={{ fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>Nginx Proxy Timeouts (secondi)</h3>
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '1rem' }}>
                                    <div className="form-group">
                                        <label className="form-label" style={{ fontSize: '0.75rem' }}>Read Timeout</label>
                                        <input type="number" className="form-input" value={readTimeout} onChange={(e) => setReadTimeout(Number(e.target.value))} />
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label" style={{ fontSize: '0.75rem' }}>Connect Timeout</label>
                                        <input type="number" className="form-input" value={connectTimeout} onChange={(e) => setConnectTimeout(Number(e.target.value))} />
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label" style={{ fontSize: '0.75rem' }}>Send Timeout</label>
                                        <input type="number" className="form-input" value={sendTimeout} onChange={(e) => setSendTimeout(Number(e.target.value))} />
                                    </div>
                                </div>
                            </div>

                            {/* Admin Toggle */}
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '1rem', background: 'var(--bg-glass)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)' }}>
                                <div>
                                    <h3 style={{ fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>Utenza Tecnica Admin</h3>
                                    <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '0.25rem 0 0 0' }}>Abilita o disabilita l'utenza admin/admin</p>
                                </div>
                                <label className="switch">
                                    <input
                                        type="checkbox"
                                        checked={adminEnabled}
                                        onChange={(e) => setAdminEnabled(e.target.checked)}
                                    />
                                    <span className="slider round"></span>
                                </label>
                            </div>

                            {/* LLM Settings */}
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1rem', background: 'var(--bg-glass)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)' }}>
                                <h3 style={{ fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>LLM Settings (tender)</h3>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                                    <div className="form-group">
                                        <label className="form-label">Max tokens</label>
                                        <input type="number" className="form-input" value={llmMaxTokens} onChange={(e) => setLlmMaxTokens(e.target.value === '' ? '' : Number(e.target.value))} />
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label">Temperature</label>
                                        <input type="number" step="0.01" className="form-input" value={llmTemperature} onChange={(e) => setLlmTemperature(e.target.value === '' ? '' : Number(e.target.value))} />
                                    </div>
                                    <div className="form-group" style={{ gridColumn: 'span 2' }}>
                                        <label className="form-label">Stop tokens (comma-separated)</label>
                                        <input className="form-input" value={llmStopTokens} onChange={(e) => setLlmStopTokens(e.target.value)} />
                                    </div>
                                </div>
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem', padding: '1rem', background: 'var(--bg-glass)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem' }}>
                                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.65rem' }}>
                                        <Github size={19} aria-hidden="true" />
                                        <div>
                                            <h3 style={{ fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>GitHub Copilot (sessione app)</h3>
                                            <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '0.3rem 0 0 0' }}>
                                                Usa una sessione Copilot dell’app GitHub già aperta; non richiede login CLI né token da inserire.
                                            </p>
                                        </div>
                                    </div>
                                    <button
                                        className="btn btn-ghost btn-sm"
                                        onClick={() => void loadCopilotStatus()}
                                        disabled={copilotLoading}
                                        aria-label="Aggiorna stato GitHub Copilot"
                                    >
                                        {copilotLoading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                                        Aggiorna
                                    </button>
                                </div>

                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', padding: '0.7rem 0.8rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', background: 'var(--bg-secondary)' }}>
                                    <span style={{ minWidth: 0, overflowWrap: 'anywhere', fontSize: '0.83rem', color: 'var(--text-secondary)' }}>
                                        {copilotStatus?.message || 'Verifica del bridge Copilot in corso.'}
                                    </span>
                                    <span
                                        role="status"
                                        style={{
                                            flexShrink: 0,
                                            fontSize: '0.72rem',
                                            fontWeight: 600,
                                            color: copilotStatus?.state === 'connected'
                                                ? '#10b981'
                                                : copilotStatus?.state === 'error'
                                                    ? '#ef4444'
                                                    : copilotStatus?.state === 'not_authenticated'
                                                        || copilotStatus?.state === 'not_connected'
                                                        || copilotStatus?.state === 'not_active'
                                                        ? '#d97706'
                                                        : 'var(--text-muted)',
                                        }}
                                    >
                                        {copilotStatus?.state === 'connected'
                                            ? 'Connesso'
                                            : copilotStatus?.state === 'not_authenticated'
                                                ? 'Accesso host richiesto'
                                                : copilotStatus?.state === 'not_connected'
                                                    ? 'Sessione non collegata'
                                                    : copilotStatus?.state === 'not_active'
                                                        ? 'Sessione non attiva'
                                                    : copilotStatus?.state === 'not_installed'
                                                        ? 'Estensione non disponibile'
                                                        : copilotStatus?.state === 'error'
                                                            ? 'Bridge non disponibile'
                                                            : 'Verifica…'}
                                    </span>
                                </div>

                                {copilotActionError && (
                                    <div role="alert" style={{ padding: '0.7rem 0.8rem', borderRadius: 'var(--radius-sm)', background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444', fontSize: '0.82rem' }}>
                                        {copilotActionError}
                                    </div>
                                )}

                                {copilotStatus?.auth_mode === 'session' && !copilotStatus.session_connected && (
                                    <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                                        {copilotStatus.state === 'not_active'
                                            ? <>Sessione Copilot non attiva: apri la sessione nell’app GitHub Copilot e invoca <code>tenderwriter_copilot_bridge_connect</code>, poi ripeti la richiesta. Il relay attende la riconnessione per la richiesta corrente.</>
                                            : copilotStatus.state === 'error'
                                            ? <>Il relay host non risponde. Avvia <code>start_copilot_bridge.bat</code>; il watchdog lo riavvia automaticamente dopo l’installazione. Se la sessione app non è più collegata, invoca <code>tenderwriter_copilot_bridge_connect</code> e aggiorna lo stato.</>
                                            : <>Avvia <code>build_and_start.bat</code>, apri nell’app GitHub Copilot la sessione da usare e invoca il tool <code>tenderwriter_copilot_bridge_connect</code>. Poi aggiorna questo stato.</>}
                                    </div>
                                )}

                                {copilotStatus?.auth_mode === 'host' && !copilotStatus.authenticated && (
                                    <div role="status" style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                                        Modalità CLI opzionale: autentica la CLI sul PC host, poi aggiorna lo stato.
                                    </div>
                                )}

                                <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                                    {copilotStatus?.state === 'connected' && (
                                        <>
                                        <button
                                            className="btn btn-primary btn-sm"
                                            onClick={() => void activateCopilotTarget('tender')}
                                            disabled={copilotTargetSaving || gatewayTargets.some((target) =>
                                                target.route_key === 'tender' && target.provider === 'copilot' && target.enabled
                                            )}
                                        >
                                            {copilotTargetSaving ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                                            {gatewayTargets.some((target) => target.route_key === 'tender' && target.provider === 'copilot' && target.enabled)
                                                ? 'Provider già attivo per Tender'
                                                : 'Attiva per Tender'}
                                        </button>
                                        <button
                                            className="btn btn-ghost btn-sm"
                                            onClick={() => void activateCopilotTarget('global')}
                                            disabled={copilotTargetSaving || gatewayTargets.some((target) =>
                                                target.route_key === 'global' && target.provider === 'copilot' && target.enabled
                                            )}
                                        >
                                            {copilotTargetSaving ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                                            {gatewayTargets.some((target) => target.route_key === 'global' && target.provider === 'copilot' && target.enabled)
                                                ? 'Provider già attivo per AI Search'
                                                : 'Attiva per AI Search globale'}
                                        </button>
                                        </>
                                    )}
                                </div>

                                <p style={{ fontSize: '0.76rem', lineHeight: 1.45, color: 'var(--text-muted)', margin: 0 }}>
                                    Le richieste Tender useranno la sessione Copilot collegata e il modello selezionato nell’app. Durante una richiesta i tool esterni sono bloccati, ma la cronologia della sessione resta quella dell’app. Verifica le policy sui dati di gara prima di attivare il provider; nessun token o API key viene chiesto o mostrato qui.
                                </p>
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1rem', background: 'var(--bg-glass)', borderRadius: 'var(--radius-md)', border: '1px solid rgba(14, 116, 144, 0.28)' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem' }}>
                                    <div>
                                        <h3 style={{ fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>Privacy Gateway / Anonymizer</h3>
                                        <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '0.35rem 0 0 0' }}>
                                            Governa anonimizzazione, strategy, entita da mascherare e test rapido prima di usare LLM esterne.
                                        </p>
                                    </div>
                                    <button className="btn btn-ghost btn-sm" onClick={loadAnonymizerPanel} disabled={anonymizerLoading}>
                                        {anonymizerLoading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                                        Aggiorna
                                    </button>
                                </div>

                                {anonymizerError && (
                                    <div style={{ padding: '0.75rem', borderRadius: 'var(--radius-sm)', background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444', fontSize: '0.85rem' }}>
                                        {anonymizerError}
                                    </div>
                                )}

                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '1rem', background: 'rgba(14, 116, 144, 0.08)', borderRadius: 'var(--radius-md)', border: '1px solid rgba(14, 116, 144, 0.2)' }}>
                                    <div>
                                        <h4 style={{ fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>Anonymizer globale</h4>
                                        <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '0.25rem 0 0 0' }}>
                                            Se attivo, il backend prova a anonimizzare prima di usare route esterne e ripiega sull&apos;LLM interna in caso di errore.
                                        </p>
                                    </div>
                                    <label className="switch">
                                        <input
                                            type="checkbox"
                                            checked={anonymizerEnabled}
                                            onChange={(e) => setAnonymizerEnabled(e.target.checked)}
                                        />
                                        <span className="slider round"></span>
                                    </label>
                                </div>

                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                                    <div className="form-group">
                                        <label className="form-label">Strategy</label>
                                        <select
                                            className="form-select"
                                            value={anonymizerConfig.strategy}
                                            onChange={(e) => setAnonymizerConfig((prev) => ({ ...prev, strategy: e.target.value as AnonymizerConfigData['strategy'] }))}
                                        >
                                            <option value="redaction">Redaction</option>
                                            <option value="faking">Faking</option>
                                        </select>
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label">TTL sessione (s)</label>
                                        <input
                                            type="number"
                                            className="form-input"
                                            min={1}
                                            value={anonymizerConfig.ttl_seconds}
                                            onChange={(e) => setAnonymizerConfig((prev) => ({ ...prev, ttl_seconds: Math.max(1, Number(e.target.value) || 1) }))}
                                        />
                                    </div>
                                    <div className="form-group" style={{ gridColumn: 'span 2' }}>
                                        <label className="form-label">Soglia confidence: {anonymizerConfig.min_confidence.toFixed(2)}</label>
                                        <input
                                            type="range"
                                            min={0}
                                            max={1}
                                            step={0.05}
                                            value={anonymizerConfig.min_confidence}
                                            onChange={(e) => setAnonymizerConfig((prev) => ({ ...prev, min_confidence: Number(e.target.value) }))}
                                            style={{ width: '100%' }}
                                        />
                                    </div>
                                </div>

                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.75rem' }}>
                                    {ANONYMIZER_ENTITY_OPTIONS.map((option) => (
                                        <label
                                            key={option.key}
                                            style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.75rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)', background: 'var(--bg-secondary)', fontSize: '0.85rem' }}
                                        >
                                            <input
                                                type="checkbox"
                                                checked={anonymizerConfig.entities.includes(option.key)}
                                                onChange={() => toggleAnonymizerEntity(option.key)}
                                            />
                                            {option.label}
                                        </label>
                                    ))}
                                    <label
                                        style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.75rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)', background: 'var(--bg-secondary)', fontSize: '0.85rem' }}
                                    >
                                        <input
                                            type="checkbox"
                                            checked={anonymizerConfig.mask_cig}
                                            onChange={(e) => setAnonymizerConfig((prev) => ({ ...prev, mask_cig: e.target.checked }))}
                                        />
                                        Maschera CIG
                                    </label>
                                </div>

                                {anonymizerStats && (
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0.75rem' }}>
                                        {[
                                            { label: 'Richieste', value: anonymizerStats.requests },
                                            { label: 'Sessioni', value: anonymizerStats.sessions },
                                            { label: 'Entita rilevate', value: anonymizerStats.entities_detected },
                                            { label: 'Deanonymize', value: anonymizerStats.deanonymize_requests },
                                            { label: 'Fallback backend', value: anonymizerStats.fallback_events ?? 0 },
                                            { label: 'Faking requests', value: anonymizerStats.faking_requests ?? 0 },
                                        ].map((item) => (
                                            <div key={item.label} style={{ padding: '0.85rem 1rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)', background: 'var(--bg-secondary)' }}>
                                                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{item.label}</div>
                                                <div style={{ fontWeight: 700, fontSize: '1.1rem', marginTop: '0.15rem' }}>{item.value}</div>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {anonymizerStats && (
                                    <div style={{ padding: '0.85rem 1rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)', background: 'var(--bg-secondary)', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                                        Circuit breaker: <strong style={{ color: anonymizerStats.circuit_open ? '#ef4444' : 'var(--text-primary)' }}>{anonymizerStats.circuit_open ? 'OPEN' : 'CLOSED'}</strong>
                                        {' · '}failure count: <strong style={{ color: 'var(--text-primary)' }}>{anonymizerStats.runtime_failure_count ?? 0}</strong>
                                        {' · '}last error: <strong style={{ color: 'var(--text-primary)' }}>{anonymizerStats.last_error_reason || 'none'}</strong>
                                    </div>
                                )}

                                <div style={{ display: 'grid', gap: '0.75rem', padding: '1rem', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)', background: 'var(--bg-secondary)' }}>
                                    <div>
                                        <h4 style={{ fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>Area test</h4>
                                        <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '0.25rem 0 0 0' }}>
                                            Prova la resa della configurazione corrente senza toccare il flusso utente.
                                        </p>
                                    </div>
                                    <textarea
                                        className="form-input"
                                        rows={5}
                                        value={anonymizerTestInput}
                                        onChange={(e) => setAnonymizerTestInput(e.target.value)}
                                        style={{ resize: 'vertical' }}
                                    />
                                    <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                                        <button className="btn btn-primary btn-sm" onClick={handleRunAnonymizerTest} disabled={anonymizerTesting || !anonymizerTestInput.trim()}>
                                            {anonymizerTesting ? <Loader2 size={14} className="animate-spin" /> : <Shield size={14} />}
                                            Test Anonimizzazione
                                        </button>
                                        {anonymizerTestError && <span style={{ color: '#ef4444', fontSize: '0.85rem' }}>{anonymizerTestError}</span>}
                                    </div>
                                    {anonymizerTestResult && (
                                        <div style={{ display: 'grid', gap: '0.75rem' }}>
                                            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                                                Sessione: <strong style={{ color: 'var(--text-primary)' }}>{anonymizerTestResult.session_id}</strong>
                                            </div>
                                            <div style={{ padding: '0.85rem 1rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)', background: '#0f172a', color: '#e2e8f0', fontFamily: 'monospace', whiteSpace: 'pre-wrap' }}>
                                                {anonymizerTestResult.chunk?.anonymized_text || anonymizerTestResult.chunks?.map((item) => item.anonymized_text).join('\n\n---\n\n') || 'Nessun output'}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                <div style={{ display: 'grid', gap: '1rem', padding: '1rem', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)', background: 'var(--bg-secondary)' }}>
                                    <div>
                                        <h4 style={{ fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>Policy Privacy V3</h4>
                                        <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '0.25rem 0 0 0' }}>
                                            Definisci la regola di default, gli override per route e gli override mirati per tender.
                                        </p>
                                    </div>

                                    <div style={{ display: 'grid', gap: '0.75rem' }}>
                                        <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr', gap: '0.75rem', alignItems: 'center' }}>
                                            <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>Default globale</div>
                                            <select
                                                className="form-select"
                                                value={anonymizerPolicy.default.mode || ''}
                                                onChange={(e) => updatePolicyRule('default', null, 'mode', e.target.value)}
                                            >
                                                <option value="">Inherit</option>
                                                <option value="internal_only">internal_only</option>
                                                <option value="external_anonymized">external_anonymized</option>
                                            </select>
                                            <select
                                                className="form-select"
                                                value={
                                                    anonymizerPolicy.default.anonymizer_enabled === undefined
                                                        ? 'inherit'
                                                        : anonymizerPolicy.default.anonymizer_enabled
                                                            ? 'enabled'
                                                            : 'disabled'
                                                }
                                                onChange={(e) => updatePolicyRule('default', null, 'anonymizer_enabled', e.target.value)}
                                            >
                                                <option value="inherit">inherit</option>
                                                <option value="enabled">enabled</option>
                                                <option value="disabled">disabled</option>
                                            </select>
                                        </div>

                                        {ROUTE_POLICY_OPTIONS.map((routeKey) => (
                                            <div key={routeKey} style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr', gap: '0.75rem', alignItems: 'center' }}>
                                                <div style={{ fontWeight: 500, fontSize: '0.85rem' }}>{`Route ${routeKey}`}</div>
                                                <select
                                                    className="form-select"
                                                    value={anonymizerPolicy.routes[routeKey]?.mode || ''}
                                                    onChange={(e) => updatePolicyRule('routes', routeKey, 'mode', e.target.value)}
                                                >
                                                    <option value="">Inherit</option>
                                                    <option value="internal_only">internal_only</option>
                                                    <option value="external_anonymized">external_anonymized</option>
                                                </select>
                                                <select
                                                    className="form-select"
                                                    value={
                                                        anonymizerPolicy.routes[routeKey]?.anonymizer_enabled === undefined
                                                            ? 'inherit'
                                                            : anonymizerPolicy.routes[routeKey]?.anonymizer_enabled
                                                                ? 'enabled'
                                                                : 'disabled'
                                                    }
                                                    onChange={(e) => updatePolicyRule('routes', routeKey, 'anonymizer_enabled', e.target.value)}
                                                >
                                                    <option value="inherit">inherit</option>
                                                    <option value="enabled">enabled</option>
                                                    <option value="disabled">disabled</option>
                                                </select>
                                            </div>
                                        ))}
                                    </div>

                                    <div style={{ display: 'grid', gap: '0.75rem' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
                                            <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>Override per Tender</div>
                                            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                                                <input
                                                    type="number"
                                                    className="form-input"
                                                    placeholder="Tender ID"
                                                    value={policyDraftTenderId}
                                                    onChange={(e) => setPolicyDraftTenderId(e.target.value === '' ? '' : Number(e.target.value))}
                                                    style={{ width: '140px' }}
                                                />
                                                <button className="btn btn-primary btn-sm" onClick={addTenderPolicyOverride}>
                                                    <Plus size={14} /> Aggiungi
                                                </button>
                                            </div>
                                        </div>

                                        {Object.keys(anonymizerPolicy.tenders).length === 0 && (
                                            <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>Nessun override tender configurato.</div>
                                        )}

                                        {Object.entries(anonymizerPolicy.tenders)
                                            .sort(([left], [right]) => Number(left) - Number(right))
                                            .map(([tenderKey, rule]) => (
                                                <div key={tenderKey} style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr auto', gap: '0.75rem', alignItems: 'center' }}>
                                                    <div style={{ fontWeight: 500, fontSize: '0.85rem' }}>Tender #{tenderKey}</div>
                                                    <select
                                                        className="form-select"
                                                        value={rule.mode || ''}
                                                        onChange={(e) => updatePolicyRule('tenders', tenderKey, 'mode', e.target.value)}
                                                    >
                                                        <option value="">Inherit</option>
                                                        <option value="internal_only">internal_only</option>
                                                        <option value="external_anonymized">external_anonymized</option>
                                                    </select>
                                                    <select
                                                        className="form-select"
                                                        value={
                                                            rule.anonymizer_enabled === undefined
                                                                ? 'inherit'
                                                                : rule.anonymizer_enabled
                                                                    ? 'enabled'
                                                                    : 'disabled'
                                                        }
                                                        onChange={(e) => updatePolicyRule('tenders', tenderKey, 'anonymizer_enabled', e.target.value)}
                                                    >
                                                        <option value="inherit">inherit</option>
                                                        <option value="enabled">enabled</option>
                                                        <option value="disabled">disabled</option>
                                                    </select>
                                                    <button className="btn btn-ghost btn-sm" onClick={() => removeTenderPolicyOverride(tenderKey)} title="Rimuovi override">
                                                        <Trash2 size={16} />
                                                    </button>
                                                </div>
                                            ))}
                                    </div>
                                </div>

                                <div style={{ display: 'grid', gap: '1rem', padding: '1rem', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)', background: 'var(--bg-secondary)' }}>
                                    <div>
                                        <h4 style={{ fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>Policy Effettiva</h4>
                                        <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '0.25rem 0 0 0' }}>
                                            Verifica come il backend risolve davvero il routing privacy per route e tender selezionati.
                                        </p>
                                    </div>

                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: '0.75rem', alignItems: 'center' }}>
                                        <select
                                            className="form-select"
                                            value={policyPreviewRouteKey}
                                            onChange={(e) => setPolicyPreviewRouteKey(e.target.value as 'tender' | 'opencode')}
                                        >
                                            {ROUTE_POLICY_OPTIONS.map((routeKey) => (
                                                <option key={routeKey} value={routeKey}>{routeKey}</option>
                                            ))}
                                        </select>
                                        <input
                                            type="number"
                                            className="form-input"
                                            placeholder="Tender ID opzionale"
                                            value={policyPreviewTenderId}
                                            onChange={(e) => setPolicyPreviewTenderId(e.target.value === '' ? '' : Number(e.target.value))}
                                        />
                                        <button className="btn btn-ghost btn-sm" onClick={loadEffectiveAnonymizerPolicy}>
                                            <RefreshCw size={14} /> Preview
                                        </button>
                                    </div>

                                    {anonymizerEffectivePolicy && (
                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.75rem' }}>
                                            {[
                                                { label: 'Mode', value: anonymizerEffectivePolicy.mode },
                                                { label: 'Anonymizer', value: anonymizerEffectivePolicy.anonymizer_enabled ? 'enabled' : 'disabled' },
                                                { label: 'Provider', value: anonymizerEffectivePolicy.target_provider || 'internal' },
                                                { label: 'Target ID', value: anonymizerEffectivePolicy.target_id ?? 'n/a' },
                                                { label: 'Target URL', value: anonymizerEffectivePolicy.target_base_url || 'internal only' },
                                                { label: 'Timeout', value: anonymizerEffectivePolicy.target_timeout_ms ? `${anonymizerEffectivePolicy.target_timeout_ms} ms` : 'n/a' },
                                            ].map((item) => (
                                                <div key={item.label} style={{ padding: '0.85rem 1rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)', background: 'var(--bg-glass)' }}>
                                                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{item.label}</div>
                                                    <div style={{ fontSize: '0.88rem', color: 'var(--text-primary)', marginTop: '0.2rem', wordBreak: 'break-word' }}>{String(item.value)}</div>
                                                </div>
                                            ))}
                                            <div style={{ gridColumn: 'span 2', padding: '0.85rem 1rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)', background: 'var(--bg-glass)' }}>
                                                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Sources</div>
                                                <div style={{ fontSize: '0.82rem', color: 'var(--text-primary)', marginTop: '0.2rem' }}>
                                                    {anonymizerEffectivePolicy.sources.length > 0 ? anonymizerEffectivePolicy.sources.join(' · ') : 'none'}
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </div>

                                <div style={{ display: 'grid', gap: '0.75rem', padding: '1rem', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)', background: 'var(--bg-secondary)' }}>
                                    <div>
                                        <h4 style={{ fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>Audit Recente</h4>
                                        <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '0.25rem 0 0 0' }}>
                                            Ultimi eventi di routing privacy, test e operazioni admin sensibili.
                                        </p>
                                    </div>

                                    {anonymizerAuditEntries.length === 0 && (
                                        <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>Nessun evento audit disponibile.</div>
                                    )}

                                    {anonymizerAuditEntries.map((entry) => (
                                        <div key={entry.id} style={{ display: 'grid', gap: '0.25rem', padding: '0.85rem 1rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)', background: 'var(--bg-glass)' }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
                                                <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>{entry.action}</div>
                                                <div style={{ fontSize: '0.78rem', color: entry.success ? '#10b981' : '#ef4444' }}>
                                                    {entry.success ? 'success' : 'failed'}
                                                </div>
                                            </div>
                                            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                                                {entry.created_at ? new Date(entry.created_at).toLocaleString('it-IT') : 'timestamp n/a'}
                                                {' · '}route {entry.route_key || 'n/a'}
                                                {' · '}llm {entry.llm_route || 'n/a'}
                                                {' · '}provider {entry.target_provider || 'n/a'}
                                            </div>
                                            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                                                utente {entry.user_email || 'system'}
                                                {entry.session_token ? ` · session ${entry.session_token}` : ''}
                                                {entry.error_message ? ` · errore ${entry.error_message}` : ''}
                                            </div>
                                        </div>
                                    ))}
                                </div>

                                <div style={{ display: 'grid', gap: '0.75rem', padding: '1rem', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)', background: 'var(--bg-secondary)' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                                        <div>
                                            <h4 style={{ fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>Ultima Request RAG Anonimizzata</h4>
                                            <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '0.25rem 0 0 0' }}>
                                                Viewer admin-only del prompt gia anonimizzato inviato dal backend nell&apos;ultimo routing RAG.
                                            </p>
                                        </div>
                                        <button className="btn btn-ghost btn-sm" onClick={loadAnonymizerPanel} disabled={anonymizerLoading}>
                                            <RefreshCw size={14} /> Aggiorna
                                        </button>
                                    </div>

                                    {!anonymizerLastRagDebug && (
                                        <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                                            Nessuna trace disponibile. Esegui prima una query RAG e poi aggiorna questa sezione.
                                        </div>
                                    )}

                                    {anonymizerLastRagDebug && (
                                        <div style={{ display: 'grid', gap: '0.75rem' }}>
                                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.75rem' }}>
                                                {[
                                                    { label: 'Timestamp', value: new Date(anonymizerLastRagDebug.timestamp).toLocaleString('it-IT') },
                                                    { label: 'Mode', value: anonymizerLastRagDebug.mode },
                                                    { label: 'Route', value: anonymizerLastRagDebug.route_key },
                                                    { label: 'LLM Route', value: anonymizerLastRagDebug.llm_route },
                                                    { label: 'Anonymizer', value: anonymizerLastRagDebug.anonymizer_enabled ? 'enabled' : 'disabled' },
                                                    { label: 'Anonymized', value: anonymizerLastRagDebug.anonymized ? 'true' : 'false' },
                                                    { label: 'Provider', value: anonymizerLastRagDebug.target_provider || 'internal' },
                                                    { label: 'Session', value: anonymizerLastRagDebug.session_token || 'n/a' },
                                                ].map((item) => (
                                                    <div key={item.label} style={{ padding: '0.85rem 1rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)', background: 'var(--bg-glass)' }}>
                                                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{item.label}</div>
                                                        <div style={{ fontSize: '0.88rem', color: 'var(--text-primary)', marginTop: '0.2rem', wordBreak: 'break-word' }}>{item.value}</div>
                                                    </div>
                                                ))}
                                            </div>

                                            <div style={{ padding: '0.85rem 1rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)', background: 'var(--bg-glass)' }}>
                                                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Note</div>
                                                <div style={{ fontSize: '0.82rem', color: 'var(--text-primary)', marginTop: '0.2rem', wordBreak: 'break-word' }}>
                                                    {anonymizerLastRagDebug.note || 'n/a'}
                                                </div>
                                            </div>

                                            <div style={{ padding: '0.85rem 1rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)', background: '#0f172a', color: '#e2e8f0' }}>
                                                <div style={{ fontSize: '0.75rem', color: '#94a3b8', marginBottom: '0.5rem' }}>Prompt variables anonimizzate</div>
                                                <pre style={{ margin: 0, fontFamily: 'monospace', fontSize: '0.8rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                                                    {JSON.stringify(anonymizerLastRagDebug.anonymized_prompt_variables || {}, null, 2)}
                                                </pre>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Gateway Targets */}
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1rem', background: 'var(--bg-glass)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-default)' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <h3 style={{ fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>AI Gateway Targets</h3>
                                    <button className="btn btn-ghost btn-sm" onClick={loadGatewayTargets} disabled={gwLoading}>
                                        <RefreshCw size={14} /> Aggiorna
                                    </button>
                                </div>
                                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                                    I target aggiunti qui compaiono subito nella lista, ma diventano persistenti solo dopo
                                    aver premuto <strong>Salva Impostazioni</strong>.
                                </div>
                                {gwError && <div style={{ color: '#ef4444', fontSize: '0.85rem' }}>{gwError}</div>}
                                <div style={{ display: 'grid', gap: '0.5rem' }}>
                                    {gatewayTargets.map((t) => (
                                        <div
                                            key={t.id}
                                            style={{
                                                display: 'grid',
                                                gridTemplateColumns: '1fr auto auto',
                                                gap: '0.5rem',
                                                alignItems: 'center',
                                                padding: '0.75rem',
                                                border: `1px solid ${t.id < 0 ? 'rgba(59, 130, 246, 0.4)' : 'var(--border-default)'}`,
                                                borderRadius: 'var(--radius-sm)',
                                                background: t.id < 0 ? 'rgba(59, 130, 246, 0.05)' : 'var(--bg-secondary)',
                                            }}
                                        >
                                            <div>
                                                <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                                    {t.route_key} · {formatGatewayMethodLabel(getGatewayConnectionMethod(t))}
                                                    {t.id < 0 && (
                                                        <span style={{ fontSize: '0.7rem', background: 'var(--accent-blue)', color: '#fff', padding: '0.1rem 0.4rem', borderRadius: '4px' }}>
                                                            nuovo
                                                        </span>
                                                    )}
                                                </div>
                                                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{t.base_url}</div>
                                                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                                    prio {t.priority} · timeout {t.timeout_ms}ms · kind {t.target_kind} · anonymizer {t.use_anonymizer ? 'on' : 'off'}
                                                    {t.model_name ? ` · model ${t.model_name}` : ''}
                                                    {t.has_api_key ? ' · API key configurata' : ''}
                                                </div>
                                            </div>
                                            <button
                                                className="btn btn-ghost btn-sm"
                                                onClick={() => toggleTargetAnonymizer(t)}
                                                title={t.use_anonymizer ? 'Disabilita anonymizer per questo target' : 'Abilita anonymizer per questo target'}
                                            >
                                                <Shield size={16} color={t.use_anonymizer ? '#10b981' : 'var(--text-muted)'} />
                                            </button>
                                            <button className="btn btn-ghost btn-sm" onClick={() => toggleEnable(t)} title="Abilita/Disabilita">
                                                {t.enabled ? <ToggleRight size={18} color="#10b981" /> : <ToggleLeft size={18} color="#ef4444" />}
                                            </button>
                                            <button className="btn btn-ghost btn-sm" onClick={() => removeTarget(t.id)} title="Elimina">
                                                <Trash2 size={16} />
                                            </button>
                                        </div>
                                    ))}
                                    {gatewayTargets.length === 0 && !gwLoading && (
                                        <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>Nessun target configurato.</div>
                                    )}
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', alignItems: 'center' }}>
                                    <select className="form-select" value={gwForm.route_key} onChange={(e) => setGwForm({ ...gwForm, route_key: e.target.value })}>
                                        <option value="tender">tender</option>
                                        <option value="global">AI Search globale</option>
                                        <option value="opencode">opencode</option>
                                    </select>
                                    <select
                                        className="form-select"
                                        value={getGatewayConnectionMethod(gwForm)}
                                        onChange={(e) => {
                                            const method = e.target.value as GatewayConnectionMethod;
                                            setGwForm({
                                                ...gwForm,
                                                connection_method: method,
                                                provider: getGatewayProviderForMethod(method),
                                                base_url: method === 'copilot_cli'
                                                    ? (copilotStatus?.base_url || 'http://host.docker.internal:8091')
                                                    : gwForm.base_url,
                                                model_name: method === 'copilot_cli' ? 'auto' : gwForm.model_name,
                                                api_key: method === 'copilot_cli' ? '' : gwForm.api_key,
                                            });
                                        }}
                                    >
                                        {GATEWAY_METHOD_OPTIONS.map((option) => (
                                            <option key={option.value} value={option.value}>{option.label}</option>
                                        ))}
                                    </select>
                                    <input className="form-input" placeholder="Base URL" value={gwForm.base_url || ''} onChange={(e) => setGwForm({ ...gwForm, base_url: e.target.value })} />
                                    <input className="form-input" placeholder="Modello (opzionale)" value={gwForm.model_name || ''} onChange={(e) => setGwForm({ ...gwForm, model_name: e.target.value })} />
                                    {getGatewayConnectionMethod(gwForm) !== 'copilot_cli' && (
                                        <input
                                            type="password"
                                            className="form-input"
                                            placeholder={getGatewayConnectionMethod(gwForm) === 'openrouter' ? 'API key OpenRouter' : 'API key (solo se richiesta)'}
                                            value={gwForm.api_key || ''}
                                            onChange={(e) => setGwForm({ ...gwForm, api_key: e.target.value })}
                                        />
                                    )}
                                    <input type="number" className="form-input" placeholder="Priorità" value={gwForm.priority ?? 1} onChange={(e) => setGwForm({ ...gwForm, priority: Number(e.target.value) })} />
                                    <input type="number" className="form-input" placeholder="Timeout ms" value={gwForm.timeout_ms ?? 30000} onChange={(e) => setGwForm({ ...gwForm, timeout_ms: Number(e.target.value) })} />
                                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.85rem' }}>
                                        <input type="checkbox" checked={gwForm.enabled ?? true} onChange={(e) => setGwForm({ ...gwForm, enabled: e.target.checked })} />
                                        Enabled
                                    </label>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.85rem' }}>
                                        <input type="checkbox" checked={gwForm.use_anonymizer ?? false} onChange={(e) => setGwForm({ ...gwForm, use_anonymizer: e.target.checked })} />
                                        Usa anonymizer
                                    </label>
                                    <div style={{ gridColumn: 'span 2', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                                        {getGatewayConnectionMethod(gwForm) === 'copilot_cli'
                                            ? 'Usa la sessione Copilot app collegata tramite tenderwriter_copilot_bridge_connect. Non inserire API key o token; collega la sessione nel riquadro dedicato.'
                                            : getGatewayConnectionMethod(gwForm) === 'openrouter'
                                            ? 'Per OpenRouter puoi usare `https://openrouter.ai/api/v1` oppure l\'endpoint completo `https://openrouter.ai/api/v1/chat/completions`; il valore viene mantenuto come inserito. Seleziona il modello e inserisci la API key.'
                                            : 'Il metodo attuale usa il flusso llama.cpp esistente, ma accetta anche endpoint OpenAI-compatible di LM Studio come `http://127.0.0.1:1234/v1/chat/completions`. Se il backend gira in Docker, gli indirizzi `localhost/127.0.0.1` vengono raggiunti automaticamente via `host.docker.internal`. La API key resta opzionale.'}
                                    </div>
                                    <button className="btn btn-primary btn-sm" onClick={handleAddTarget} style={{ gridColumn: 'span 2', justifySelf: 'flex-start' }}>
                                        <Plus size={14} /> Aggiungi target
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* Bottom save button */}
                <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: '0.5rem', paddingBottom: '2rem' }}>
                    <button
                        className="btn btn-primary"
                        onClick={handleSaveAll}
                        disabled={isSaving}
                        style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: '180px', justifyContent: 'center' }}
                    >
                        {isSaving ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
                        {isSaving ? 'Salvataggio...' : 'Salva Impostazioni'}
                    </button>
                </div>
            </div>
        </motion.div>
    );
};

export default Settings;
