export const PHASE_LABELS: Record<string, string> = {
    S0: 'Nuova opportunità',
    S1: 'Go / No-Go',
    S2: 'Pianificazione offerta',
    S3: 'Richiesta contributi',
    S4: 'Raccolta e coordinamento',
    S5: 'Verifica qualitativa e tecnica',
    S6: 'Rilavorazione e chiarimenti',
    S7: 'Bozza integrata',
    S8: 'Verifica di conformità',
    S9: 'Invio',
    S10: 'Chiarimenti post-invio',
    S11: 'Aggiudicata',
    S12: 'Persa',
    S13: 'Esclusa / ritirata / no-bid',
};

export function phaseLabel(phase: string | null): string {
    if (!phase) return 'Fase non disponibile';
    return PHASE_LABELS[phase] || phase;
}

export function semanticStatusLabel(status: string | null | undefined): string {
    switch (status) {
        case 'official':
            return 'semantic ufficiale';
        case 'fallback':
            return 'semantic di fallback';
        case 'shadow':
            return 'semantic shadow';
        default:
            return status || 'semantic';
    }
}

export function analysisJobLabel(jobStatus: string | null | undefined): string {
    switch (jobStatus) {
        case 'not_requested':
            return 'Nessun job disponibile';
        case 'queued':
            return 'In coda';
        case 'running':
            return 'In esecuzione';
        case 'succeeded':
            return 'Completato';
        case 'failed':
            return 'Fallito';
        case 'degraded':
            return 'Servizio degradato';
        default:
            return jobStatus ? 'Stato sconosciuto' : 'Nessun job disponibile';
    }
}

export function forecastSignalLabel(signalType: string | null | undefined): string {
    switch (signalType) {
        case 'predicted':
            return 'Previsione stimata';
        case 'calibrated':
            return 'Previsione calibrata';
        case 'locked':
            return 'Esito acquisito';
        case 'not_ready':
            return 'Previsione in attesa';
        default:
            return signalType || 'Segnale non disponibile';
    }
}

export function forecastMethodLabel(metadata: {
    forecast_engine_active?: string | null;
    forecast_fallback_reason?: string | null;
    markov_model_active?: boolean;
} | null | undefined): string {
    const engine = metadata?.forecast_engine_active;
    if (!engine) {
        return 'Metodo non disponibile';
    }

    const isHeuristic = engine.toLowerCase().includes('heuristic');
    const markovUnavailable = metadata.markov_model_active === false
        || metadata.forecast_fallback_reason === 'markov_dataset_insufficient';

    if (isHeuristic && markovUnavailable) {
        return 'Euristico · Markov non disponibile';
    }
    return isHeuristic ? 'Euristico' : engine;
}

export function forecastFallbackLabel(reason: string | null | undefined): string | null {
    if (!reason) {
        return null;
    }
    if (reason === 'markov_dataset_insufficient') {
        return 'Markov non disponibile: dati insufficienti';
    }
    return reason.replace(/_/g, ' ');
}

export function forecastScenarioLabel(name: string | null | undefined): string | null {
    switch (name) {
        case 'pause_or_stop':
            return 'Pausa o stop';
        case 'extended_rework':
            return 'Rilavorazione';
        case 'submit_on_time':
            return 'Invio nei tempi';
        case null:
        case undefined:
            return null;
        default:
            return name.replace(/_/g, ' ');
    }
}
