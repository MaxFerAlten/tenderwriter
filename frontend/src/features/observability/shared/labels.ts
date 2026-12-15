export const PHASE_LABELS: Record<string, string> = {
    S0: 'New opportunity',
    S1: 'Go / No-Go',
    S2: 'Proposal planning',
    S3: 'Contribution request',
    S4: 'Collection and coordination',
    S5: 'Qualitative and technical review',
    S6: 'Rework and clarifications',
    S7: 'Integrated draft',
    S8: 'Compliance check',
    S9: 'Submission',
    S10: 'Post-submission clarifications',
    S11: 'Awarded',
    S12: 'Lost',
    S13: 'Excluded / withdrawn / no-bid',
};

export function phaseLabel(phase: string | null): string {
    if (!phase) return 'Phase unavailable';
    return PHASE_LABELS[phase] || phase;
}

export function semanticStatusLabel(status: string | null | undefined): string {
    switch (status) {
        case 'official':
            return 'official semantic';
        case 'fallback':
            return 'fallback semantic';
        case 'shadow':
            return 'semantic shadow';
        default:
            return status || 'semantic';
    }
}

export function analysisJobLabel(jobStatus: string | null | undefined): string {
    switch (jobStatus) {
        case 'not_requested':
            return 'No job available';
        case 'queued':
            return 'Queued';
        case 'running':
            return 'Running';
        case 'succeeded':
            return 'Completed';
        case 'failed':
            return 'Failed';
        case 'degraded':
            return 'Degraded service';
        default:
            return jobStatus ? 'Unknown status' : 'No job available';
    }
}

export function forecastSignalLabel(signalType: string | null | undefined): string {
    switch (signalType) {
        case 'predicted':
            return 'Estimated forecast';
        case 'calibrated':
            return 'Calibrated forecast';
        case 'locked':
            return 'Outcome locked';
        case 'not_ready':
            return 'Forecast pending';
        default:
            return signalType || 'Signal unavailable';
    }
}

export function forecastMethodLabel(metadata: {
    forecast_engine_active?: string | null;
    forecast_fallback_reason?: string | null;
    markov_model_active?: boolean;
} | null | undefined): string {
    const engine = metadata?.forecast_engine_active;
    if (!engine) {
        return 'Method unavailable';
    }

    const isHeuristic = engine.toLowerCase().includes('heuristic');
    const markovUnavailable = metadata.markov_model_active === false
        || metadata.forecast_fallback_reason === 'markov_dataset_insufficient';

    if (isHeuristic && markovUnavailable) {
        return 'Heuristic · Markov unavailable';
    }
    return isHeuristic ? 'Heuristic' : engine;
}

export function forecastFallbackLabel(reason: string | null | undefined): string | null {
    if (!reason) {
        return null;
    }
    if (reason === 'markov_dataset_insufficient') {
        return 'Markov unavailable: insufficient data';
    }
    return reason.replace(/_/g, ' ');
}

export function forecastScenarioLabel(name: string | null | undefined): string | null {
    switch (name) {
        case 'pause_or_stop':
            return 'Pause or stop';
        case 'extended_rework':
            return 'Rework';
        case 'submit_on_time':
            return 'On-time submission';
        case null:
        case undefined:
            return null;
        default:
            return name.replace(/_/g, ' ');
    }
}