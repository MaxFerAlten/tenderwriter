import type { KpiForecastScenario, KpiSnapshotHistoryItem, KpiTransitionItem } from '../api/client';

export const MARKOV_PHASE_LABELS: Record<string, string> = {
    S0: 'Ingresso della gara',
    S1: 'Decisione Go / No-Go',
    S2: 'Pianificazione dell’offerta',
    S3: 'Richiesta dei contributi',
    S4: 'Coordinamento e raccolta',
    S5: 'Revisione qualità e tecnica',
    S6: 'Rilavorazione e chiarimenti',
    S7: 'Bozza integrata',
    S8: 'Verifica di conformità',
    S9: 'Invio della gara',
    S10: 'Chiarimenti dopo l’invio',
    S11: 'Gara aggiudicata',
    S12: 'Gara persa',
    S13: 'Esclusa, ritirata o interrotta',
};

export const EVENT_LABELS: Record<string, string> = {
    tender_document_ingested: 'Documento di gara acquisito',
    go_decision_recorded: 'Decisione di partecipare registrata',
    no_bid_decision_recorded: 'Decisione di non partecipare registrata',
    bid_plan_created: 'Piano dell’offerta creato',
    bid_plan_approved: 'Piano dell’offerta approvato',
    contribution_request_wave_opened: 'Richieste di contributo inviate',
    contribution_assignment_confirmed: 'Assegnazione del contributo confermata',
    contribution_received: 'Contributo ricevuto',
    contribution_review_started: 'Revisione del contributo avviata',
    review_cycle_started: 'Ciclo di revisione avviato',
    coordination_risk_raised: 'Rilevato un rischio di coordinamento',
    review_changes_requested: 'Richieste modifiche alla revisione',
    rework_requested: 'Rilavorazione richiesta',
    review_approved: 'Revisione approvata',
    draft_integrated_ready: 'Bozza integrata pronta',
    rework_resolved: 'Rilavorazione risolta',
    rework_reescalated_to_coordination: 'Rilavorazione riportata al coordinamento',
    compliance_gate_opened: 'Verifica di conformità avviata',
    compliance_gate_failed: 'Verifica di conformità non superata',
    compliance_gate_passed: 'Verifica di conformità superata',
    compliance_gate_rework_requested: 'Modifiche richieste dalla verifica',
    tender_submitted: 'Gara inviata',
    tender_stopped_at_gate: 'Gara interrotta alla verifica',
    submission_acknowledged: 'Invio confermato',
    submission_failed: 'Invio non riuscito',
    clarification_requested: 'Richiesta un chiarimento',
    award_confirmed: 'Aggiudicazione confermata',
    loss_reason_recorded: 'Esito negativo registrato',
    tender_excluded: 'Gara esclusa',
    tender_withdrawn: 'Gara ritirata',
    tender_stopped: 'Gara interrotta',
    clarification_response_drafted: 'Risposta al chiarimento preparata',
    clarification_submitted: 'Risposta al chiarimento inviata',
    clarification_closed: 'Chiarimento chiuso',
};

export const SOURCE_LABELS: Record<string, string> = {
    observed: 'Osservata',
    inferred: 'Inferita',
    reconstructed: 'Ricostruita',
    unknown: 'Non specificata',
};

export const HEALTH_LABELS: Record<string, string> = {
    green: 'Regolare',
    amber: 'Attenzione',
    red: 'Rischio alto',
    unknown: 'Non calcolata',
};

export const SCENARIO_LABELS: Record<string, string> = {
    submit_on_time: 'Invio nei tempi',
    extended_rework: 'Rilavorazione prolungata',
    pause_or_stop: 'Pausa o interruzione',
    win_locked: 'Esito registrato: aggiudicata',
    loss_locked: 'Esito registrato: persa',
    stop_locked: 'Esito registrato: interrotta',
};

export const FALLBACK_LABELS: Record<string, string> = {
    markov_dataset_insufficient: 'Campione storico Markov insufficiente',
    current_state_support_insufficient: 'Poche transizioni dalla fase attuale',
    markov_row_unavailable: 'Transizioni dalla fase attuale non disponibili',
    markov_rollout_disabled: 'Modello Markov non attivato',
    phase_out_of_scope: 'Fase fuori dal perimetro del modello',
};

export const SCENARIO_DESCRIPTIONS: Record<string, string> = {
    submit_on_time: 'La gara resta sul percorso di consegna e raggiunge l’invio senza deviazioni importanti.',
    extended_rework: 'La gara potrebbe continuare tra revisioni, chiarimenti o verifiche di conformità prima di stabilizzarsi.',
    pause_or_stop: 'La gara potrebbe essere sospesa, ridimensionata o interrotta se i rischi attuali non migliorano.',
    win_locked: 'L’aggiudicazione è già stata registrata.',
    loss_locked: 'L’esito negativo è già stato registrato.',
    stop_locked: 'La gara risulta già esclusa, ritirata o interrotta.',
};

const ACTION_COPY: Record<string, { title: string; rationale: string; impact?: string }> = {
    decide_viability_now: {
        title: 'Chiarire subito la sostenibilità della gara',
        rationale: 'La traiettoria propende per una pausa o un’interruzione: serve una decisione esplicita sulla fattibilità.',
        impact: 'Ridurre il lavoro evitabile e decidere se recuperare, ridimensionare o interrompere.',
    },
    compress_review_loop: {
        title: 'Ridurre il ciclo di revisione e rilavorazione',
        rationale: 'La gara rischia di restare bloccata nella rilavorazione se gli impedimenti non vengono ridotti.',
        impact: 'Spostare probabilità dalla rilavorazione verso il percorso di invio.',
    },
    protect_submission_corridor: {
        title: 'Proteggere il percorso verso l’invio',
        rationale: 'La traiettoria punta all’invio: occorre evitare che gli impedimenti principali si riaprano.',
        impact: 'Mantenere la gara sul percorso più diretto verso l’invio o i chiarimenti.',
    },
    close_requirement_gaps: {
        title: 'Chiudere i requisiti ancora scoperti',
        rationale: 'La copertura incompleta mantiene pressione sulla qualità e può prolungare la revisione.',
        impact: 'Migliorare A1 e ridurre la rilavorazione prima del prossimo gate.',
    },
    harden_compliance_closure: {
        title: 'Consolidare la conformità',
        rationale: 'Il rischio di conformità può ancora deviare il percorso e va ridotto prima della prossima decisione.',
        impact: 'Ridurre la pressione di stop e proteggere invio o chiusura dei chiarimenti.',
    },
    protect_deadline_window: {
        title: 'Proteggere la finestra di scadenza',
        rationale: 'La pressione del calendario sta diventando un fattore primario e richiede un presidio esplicito.',
        impact: 'Prevenire ritardi evitabili e rilavorazioni tardive.',
    },
    stabilize_contribution_loop: {
        title: 'Stabilizzare il ciclo dei contributi',
        rationale: 'La tempestività e la stabilità dei contributi possono ancora alimentare riaperture e rilavorazioni.',
        impact: 'Ridurre i passaggi ripetuti tra revisione e rilavorazione.',
    },
    stabilize_planning_and_assignment: {
        title: 'Stabilizzare pianificazione e assegnazioni',
        rationale: 'Nelle fasi iniziali serve una pianificazione esplicita prima di passare all’esecuzione.',
        impact: 'Aumentare la prevedibilità del passaggio da S1/S2/S3 a S4/S5.',
    },
    monitor_journey_signal: {
        title: 'Monitorare l’andamento della gara',
        rationale: 'Il segnale è abbastanza stabile: per ora è più utile monitorare che forzare un nuovo intervento.',
        impact: 'Conservare il percorso attuale e aggiornare l’analisi quando arrivano nuovi eventi.',
    },
    synchronize_tender: {
        title: 'Sincronizzare la gara',
        rationale: 'La gara non è ancora sincronizzata con il motore di analisi.',
        impact: 'Rendere disponibili snapshot, transizioni e previsioni.',
    },
    submit_on_time: {
        title: 'Proteggere il percorso verso l’invio',
        rationale: 'La gara resta sul percorso di invio senza deviazioni importanti.',
        impact: 'Proteggere il percorso attuale ed evitare che si riaprano impedimenti rilevanti.',
    },
    extended_rework: {
        title: 'Ridurre la rilavorazione prolungata',
        rationale: 'La gara potrebbe continuare tra revisioni, chiarimenti o verifiche prima di stabilizzarsi.',
        impact: 'Chiudere gli impedimenti e ridurre i cicli di revisione.',
    },
    pause_or_stop: {
        title: 'Valutare una pausa o interruzione',
        rationale: 'La gara potrebbe essere sospesa o interrotta se i rischi attuali non migliorano.',
        impact: 'Decidere se recuperare, ridimensionare o interrompere la partecipazione.',
    },
    win_locked: {
        title: 'Avviare la fase post-aggiudicazione',
        rationale: 'L’aggiudicazione è già stata registrata.',
        impact: 'Conservare la traccia analitica per audit e retrospettiva.',
    },
    loss_locked: {
        title: 'Conservare i motivi dell’esito',
        rationale: 'L’esito negativo è già stato registrato.',
        impact: 'Archiviare i driver per l’apprendimento retrospettivo.',
    },
    stop_locked: {
        title: 'Conservare la traccia dell’interruzione',
        rationale: 'La gara risulta già esclusa, ritirata o interrotta.',
        impact: 'Conservare l’esito per audit e analisi successive.',
    },
};

export function phaseLabelIt(phase: string | null | undefined): string {
    if (!phase) return 'Fase non disponibile';
    if (phase === 'Go / No-Go') return 'Decisione Go / No-Go';
    return MARKOV_PHASE_LABELS[phase] || phase;
}

export function eventLabelIt(eventType: string | null | undefined): string {
    if (!eventType) return 'Evento non specificato';
    return EVENT_LABELS[eventType] || eventType.replace(/_/g, ' ');
}

export type CanonicalTransitionTone = 'default' | 'feedback' | 'terminal' | 'structural';

export interface CanonicalTransitionEdge {
    from: string;
    to: string;
    event?: string;
    tone?: CanonicalTransitionTone;
}

export interface CanonicalTransitionGroup {
    from: string;
    to: string;
    events: string[];
    isSelfLoop: boolean;
    isStructural: boolean;
    tone: CanonicalTransitionTone;
}

export function groupCanonicalTransitions(edges: CanonicalTransitionEdge[]): CanonicalTransitionGroup[] {
    const groups = new Map<string, CanonicalTransitionGroup>();
    for (const edge of edges) {
        const key = `${edge.from}->${edge.to}`;
        const group = groups.get(key);
        if (group) {
            if (edge.event && !group.events.includes(edge.event)) group.events.push(edge.event);
            if (edge.tone === 'terminal') group.tone = 'terminal';
            else if (edge.tone === 'feedback' && group.tone !== 'terminal') group.tone = 'feedback';
            continue;
        }
        groups.set(key, {
            from: edge.from,
            to: edge.to,
            events: edge.event ? [edge.event] : [],
            isSelfLoop: edge.from === edge.to,
            isStructural: !edge.event,
            tone: edge.tone || 'default',
        });
    }
    return [...groups.values()];
}

export function canonicalModelCounts(states: string[], edges: CanonicalTransitionEdge[]) {
    const stateIds = new Set(states);
    const workflowGroups = groupCanonicalTransitions(edges)
        .filter((group) => stateIds.has(group.from) && stateIds.has(group.to));
    const eventTypes = new Set(edges.map((edge) => edge.event).filter((event): event is string => Boolean(event)));
    return {
        states: stateIds.size,
        transitions: workflowGroups.length,
        events: eventTypes.size,
    };
}

export interface ObservedTransitionGroup {
    from_state: string;
    to_state: string;
    items: KpiTransitionItem[];
}

export function groupObservedTransitions(items: KpiTransitionItem[]): ObservedTransitionGroup[] {
    const groups = new Map<string, ObservedTransitionGroup>();
    for (const item of items) {
        const key = `${item.from_state}->${item.to_state}`;
        const group = groups.get(key);
        if (group) group.items.push(item);
        else groups.set(key, { from_state: item.from_state, to_state: item.to_state, items: [item] });
    }
    return [...groups.values()];
}

export interface SnapshotPhaseGroup {
    phase: string | null;
    items: KpiSnapshotHistoryItem[];
}

export function groupSnapshotHistory(history: KpiSnapshotHistoryItem[]): SnapshotPhaseGroup[] {
    const groups: SnapshotPhaseGroup[] = [];
    for (const item of history) {
        const last = groups[groups.length - 1];
        if (last && last.phase === item.analytical_phase) last.items.push(item);
        else groups.push({ phase: item.analytical_phase, items: [item] });
    }
    return groups;
}

export function transitionCauseIt(eventType: string | null | undefined, cause: string | null | undefined): string {
    const event = eventType || '';
    if (event === 'tender_document_ingested') {
        const fileName = cause?.match(/Document (.+?) was ingested into the mirrored tender workflow/i)?.[1];
        return fileName
            ? `Il documento “${fileName}” è stato acquisito e ha aperto il percorso decisionale.`
            : 'Il documento di gara è stato acquisito e ha aperto il percorso decisionale.';
    }
    const fixed: Record<string, string> = {
        go_decision_recorded: 'È stata registrata la decisione di partecipare; si può passare alla pianificazione.',
        no_bid_decision_recorded: 'È stata registrata la decisione di non partecipare; il percorso termina qui.',
        bid_plan_created: 'È stato creato un piano per preparare l’offerta.',
        bid_plan_approved: 'Il piano dell’offerta è stato approvato.',
        contribution_request_wave_opened: 'Sono state aperte le richieste di contributo ai gruppi coinvolti.',
        contribution_assignment_confirmed: 'È stata confermata l’assegnazione dei contributi.',
        contribution_received: 'È stato ricevuto un contributo e la gara può proseguire verso la stesura.',
        review_approved: 'La revisione ha approvato il contributo.',
        review_changes_requested: 'La revisione ha richiesto modifiche al contributo.',
        rework_requested: 'È stata aperta una richiesta di rilavorazione.',
        rework_resolved: 'La rilavorazione è stata risolta e il contenuto torna in revisione.',
        coordination_risk_raised: 'È stato rilevato un rischio che richiede coordinamento aggiuntivo.',
        rework_reescalated_to_coordination: 'La rilavorazione è stata riportata al coordinamento.',
        draft_integrated_ready: 'La bozza integrata è pronta per la verifica di conformità.',
        compliance_gate_opened: 'È stata avviata la verifica di conformità.',
        compliance_gate_failed: 'La verifica di conformità non è stata superata.',
        compliance_gate_passed: 'La verifica di conformità è stata superata.',
        compliance_gate_rework_requested: 'La verifica di conformità ha richiesto altre modifiche.',
        tender_submitted: 'L’invio della gara è stato registrato.',
        tender_stopped_at_gate: 'La gara è stata interrotta durante la verifica.',
        submission_acknowledged: 'L’invio è stato confermato dal canale di destinazione.',
        submission_failed: 'L’invio non è riuscito ed è necessario intervenire.',
        clarification_requested: 'Dopo l’invio è stato richiesto un chiarimento.',
        clarification_response_drafted: 'È stata preparata una risposta al chiarimento.',
        clarification_submitted: 'La risposta al chiarimento è stata inviata.',
        clarification_closed: 'Il chiarimento è stato chiuso.',
        award_confirmed: 'È stata confermata l’aggiudicazione.',
        loss_reason_recorded: 'È stato registrato l’esito negativo della gara.',
        tender_excluded: 'La gara è stata esclusa.',
        tender_withdrawn: 'La gara è stata ritirata.',
        tender_stopped: 'La gara è stata interrotta.',
        contribution_review_started: 'È iniziato il ciclo di revisione del contributo.',
        review_cycle_started: 'È iniziato un nuovo ciclo di revisione.',
    };
    return fixed[event] || (cause ? 'Causa originale disponibile nel dettaglio tecnico.' : 'La causa dettagliata non è stata registrata.');
}

export function stateNarrativeIt(phase: string | null | undefined): string {
    const narratives: Record<string, string> = {
        S0: 'La gara è in ingresso: il documento non risulta ancora acquisito dal percorso analitico.',
        S1: 'La gara è nella fase di decisione: va formalizzato se partecipare o meno.',
        S2: 'La gara è in pianificazione: il piano e le assegnazioni preparano l’esecuzione.',
        S3: 'La gara è in raccolta contributi: il prossimo segnale atteso è la ricezione degli input.',
        S4: 'La gara è in coordinamento e raccolta dei contributi.',
        S5: 'La gara è in revisione qualitativa e tecnica.',
        S6: 'La gara è in rilavorazione o chiarimento prima di tornare in revisione.',
        S7: 'La bozza è integrata e può procedere alla verifica di conformità.',
        S8: 'La gara è alla verifica di conformità prima dell’invio o di un’eventuale rilavorazione.',
        S9: 'La gara è stata inviata; si attendono conferma, chiarimenti o esito.',
        S10: 'La gara è nella gestione dei chiarimenti successivi all’invio.',
        S11: 'L’aggiudicazione è stata registrata.',
        S12: 'L’esito negativo della gara è stato registrato.',
        S13: 'La gara risulta esclusa, ritirata o interrotta.',
    };
    return phase ? narratives[phase] || 'La fase corrente è stata restituita dal motore KPI.' : 'La fase corrente non è disponibile.';
}

export function transitionSummaryIt(transitions: { items: Array<{ from_state: string; to_state: string }> } | null): string {
    if (!transitions) return 'La sincronizzazione non ha ancora prodotto una sintesi del percorso.';
    const count = transitions.items.length;
    return count
        ? `Sono registrat${count === 1 ? 'o' : 'i'} ${count} ${count === 1 ? 'passaggio esplicito' : 'passaggi espliciti'}. La fase attuale è determinata dallo snapshot più recente e dalla cronologia della gara.`
        : 'Non risultano ancora passaggi espliciti; la fase viene letta dallo snapshot più recente.';
}

export function diagnosticTextIt(text: string): string {
    const exact: Record<string, string> = {
        'Analytical snapshot is available with official semantic A1..A4/Q and base tender telemetry.': 'Lo snapshot analitico è disponibile con gli indicatori semantici A1–A4/Q e i dati base della gara.',
        'Proposal sections tracked in mirror: 0 (0 completed).': 'Sezioni dell’offerta presenti nel mirror: 0 (0 completate).',
        'Contribution requests tracked: 0.': 'Richieste di contributo registrate: 0.',
        'Review cycles started/completed: 0/0.': 'Cicli di revisione avviati/completati: 0/0.',
        'Rework loops tracked: 0.': 'Cicli di rilavorazione registrati: 0.',
        'Call sessions tracked: 0.': 'Sessioni di coordinamento registrate: 0.',
        'Close the missing requirement coverage before using A1 as an official readiness signal.': 'Completa la copertura dei requisiti prima di usare A1 come indicatore ufficiale di prontezza.',
        'Create the proposal structure before using semantic A2 as an official quality score.': 'Crea la struttura dell’offerta prima di usare A2 come punteggio ufficiale di qualità.',
        'No proposal sections are available for editorial review.': 'Non ci sono sezioni dell’offerta da sottoporre a revisione editoriale.',
        'Semantic A2 cannot score because no proposal sections are tracked yet.': 'A2 non può essere calcolato: non risultano ancora sezioni dell’offerta.',
        'Requirements with section mapping: 0/25.': 'Requisiti associati a una sezione: 0/25.',
        'Semantic partial or mapped-only coverage: 0/25.': 'Copertura semantica parziale o basata solo su associazioni: 0/25.',
        'Semantic coverage gaps surfaced: 25.': 'Lacune di copertura semantica rilevate: 25.',
        'Stored events: 3.': 'Eventi memorizzati: 3.',
        'Stored document contexts: 0.': 'Contesti documentali memorizzati: 0.',
        'Tracked analysis jobs: 0.': 'Attività di analisi registrate: 0.',
        'Track contribution requests and due dates before evaluating delivery adherence.': 'Registra richieste di contributo e scadenze prima di valutare il rispetto dei tempi.',
        'Track request timestamps and SLA thresholds before evaluating responsiveness.': 'Registra orari delle richieste e soglie SLA prima di valutare la tempestività.',
        'Track call attendance before using participation as an operational health signal.': 'Registra la partecipazione alle riunioni prima di usarla come indicatore operativo.',
        'Track review and rework loops before using contribution stability as an operational KPI.': 'Registra cicli di revisione e rilavorazione prima di valutare la stabilità dei contributi.',
        'Track B1..B4 telemetry before using operational efficiency as a summary index.': 'Raccogli i dati B1–B4 prima di calcolare un indice sintetico di efficienza operativa.',
        'No operational KPI is currently scoreable.': 'Al momento non è possibile calcolare KPI operativi.',
    };
    if (exact[text]) return exact[text];
    if (text.startsWith('{') && text.endsWith('}')) return 'Metadati tecnici strutturati: apri il dettaglio del payload KPI.';
    const requirementCount = text.match(/^Requirements tracked in mirror: (\d+)\.$/);
    if (requirementCount) return `Requisiti presenti nel mirror: ${requirementCount[1]}.`;
    const sectionCount = text.match(/^Observed `proposal_section_updated` events: (\d+)\.$/);
    if (sectionCount) return `Eventi osservati di aggiornamento delle sezioni: ${sectionCount[1]}.`;
    const fullCoverage = text.match(/^Semantic full coverage: (\d+)\/(\d+)\.$/);
    if (fullCoverage) return `Copertura semantica completa: ${fullCoverage[1]}/${fullCoverage[2]}.`;
    const unresolved = text.match(/^Semantic unresolved requirements: (\d+)\/(\d+)\.$/);
    if (unresolved) return `Requisiti ancora scoperti nella revisione semantica: ${unresolved[1]}/${unresolved[2]}.`;
    const high = text.match(/^Semantic unresolved high-priority requirements: (\d+)\.$/);
    if (high) return `Requisiti prioritari ancora scoperti: ${high[1]}.`;
    const score = text.match(/^(A1|A2|A3|A4|Q): ([\d.]+) \((red|amber|green)\) \[(observed|inferred|reconstructed)\]$/i);
    if (score) return `${score[1]}: ${Number(score[2]).toLocaleString('it-IT', { maximumFractionDigits: 1 })} (${healthLabelIt(score[3])}; dato ${sourceLabelIt(score[4]).toLowerCase()}).`;
    const simpleScore = text.match(/^(A1|A2|A3|A4|Q): ([\d.]+) \((red|amber|green)\)\s*(?:\[(observed|inferred|reconstructed)\])?\.?$/i);
    if (simpleScore) {
        const origin = simpleScore[4] ? `; dato ${sourceLabelIt(simpleScore[4]).toLowerCase()}` : '';
        return `${simpleScore[1]}: ${Number(simpleScore[2]).toLocaleString('it-IT', { maximumFractionDigits: 1 })} (${healthLabelIt(simpleScore[3])}${origin}).`;
    }
    const scored = text.match(/^(\d+) high-priority requirement still lacks solid semantic coverage\.$/i);
    if (scored) return `${scored[1]} requisiti ad alta priorità non hanno ancora una copertura semantica adeguata.`;
    const missing = text.match(/^(\d+) requirement still lacks substantive coverage in the official semantic review\.$/i);
    if (missing) return `Nella revisione semantica ufficiale restano ${missing[1]} requisiti senza copertura sostanziale.`;
    const formula = text.match(/^formula=([^,]+), model=([^,]+), prompt=(.+)$/);
    if (formula) return `Versioni tecniche — formula: ${formula[1]}; modello: ${formula[2]}; prompt: ${formula[3]}.`;
    return 'Riscontro tecnico restituito dal motore KPI; il testo originale è disponibile nel payload completo.';
}

export function forecastSummaryIt(
    forecast: { scenarios: KpiForecastScenario[]; analysis_metadata: { forecast_engine_active: string | null } } | null,
): string {
    if (!forecast) return 'La previsione non è disponibile.';
    const leading = forecast.scenarios
        .filter((scenario) => scenario.probability !== null)
        .sort((left, right) => (right.probability || 0) - (left.probability || 0))[0];
    if (!leading) return 'Il motore non ha restituito scenari con probabilità utilizzabili.';
    const engine = forecast.analysis_metadata.forecast_engine_active === 'markov_full_lifecycle_v1'
        ? 'modello Markov'
        : 'motore euristico';
    return `Il ${engine} indica come scenario più probabile “${scenarioLabelIt(leading.name)}” (${formatPercent(leading.probability)}).`;
}

export function requirementDriverIt(driver: string): string {
    if (/Requirement was extracted but is not mapped to any proposal section yet\./i.test(driver)) {
        return 'Il requisito è stato estratto ma non è ancora associato a una sezione dell’offerta.';
    }
    return driver;
}

export function snapshotSummaryIt(summary: string | null | undefined): string {
    if (!summary) return 'Nessun riepilogo associato allo snapshot.';
    if (/Tender mirror is available, but the tender document has not been ingested yet\./i.test(summary)) {
        return 'La gara è presente nel mirror, ma il documento non risulta ancora acquisito.';
    }
    if (/Analytical snapshot is available with official semantic/i.test(summary)) {
        return 'Snapshot analitico disponibile con indicatori semantici e telemetria di base della gara.';
    }
    return 'Riepilogo originale disponibile nel payload tecnico completo.';
}

export function kpiLabelIt(code: string, label: string | null): string {
    const labels: Record<string, string> = {
        A1: 'Copertura dei requisiti',
        A2: 'Qualità editoriale',
        A3: 'Valore competitivo',
        A4: 'Conformità',
        Q: 'Qualità complessiva',
        B1: 'Rispetto delle scadenze',
        B2: 'Tempestività delle risposte',
        B3: 'Partecipazione operativa',
        B4: 'Stabilità dei contributi',
        E: 'Efficienza operativa',
    };
    return labels[code] || label || code;
}

export function severityLabelIt(severity: string | null | undefined): string {
    const labels: Record<string, string> = {
        critical: 'Critica',
        high: 'Alta',
        medium: 'Media',
        low: 'Bassa',
        unknown: 'Non calcolata',
    };
    return severity ? labels[severity.toLowerCase()] || severity : 'Non calcolata';
}

export function complianceStatusIt(status: string | null | undefined): string {
    if (!status) return 'Stato non disponibile';
    const labels: Record<string, string> = {
        not_addressed: 'Non coperto',
        partially_addressed: 'Parzialmente coperto',
        fully_addressed: 'Coperto',
        mapped_only: 'Associato, da verificare',
        unknown: 'Non valutato',
    };
    return labels[status.toLowerCase()] || status.replace(/_/g, ' ');
}

export function tenderStatusIt(status: string | null | undefined): string {
    if (!status) return 'Stato non specificato';
    const labels: Record<string, string> = {
        draft: 'Bozza',
        active: 'Attiva',
        in_progress: 'In corso',
        completed: 'Completata',
        closed: 'Chiusa',
        archived: 'Archiviata',
        cancelled: 'Annullata',
        pending: 'In attesa',
    };
    return labels[status.toLowerCase()] || status.replace(/_/g, ' ');
}

export function portfolioNoticeIt(notice: string): string {
    const failed = notice.match(/^Portfolio resync completed: (\d+)\/(\d+) synced, (\d+) failed\.$/i);
    if (failed) return `Sincronizzazione completata: ${failed[1]}/${failed[2]} gare aggiornate, ${failed[3]} non riuscite.`;
    const synced = notice.match(/^Portfolio resync completed: (\d+)\/(\d+) tenders synced into the KPI engine\.$/i);
    if (synced) return `Sincronizzazione completata: ${synced[1]}/${synced[2]} gare aggiornate nel motore KPI.`;
    return 'La sincronizzazione è terminata; consulta i dati aggiornati o riprova.';
}

export function kpiRecommendationIt(recommendation: string | null | undefined): string | null {
    if (!recommendation) return null;
    const translations: Record<string, string> = {
        'Close the missing requirement coverage before using A1 as an official readiness signal.': 'Completa la copertura dei requisiti prima di usare A1 come indicatore ufficiale di prontezza.',
        'Create the proposal structure before using semantic A2 as an official quality score.': 'Crea la struttura dell’offerta prima di usare A2 come punteggio ufficiale di qualità.',
        'Refocus the proposal on the highest-priority requirements and remove unresolved blockers that weaken technical credibility.': 'Concentra l’offerta sui requisiti prioritari e rimuovi gli impedimenti che ne riducono la credibilità tecnica.',
        'Reduce semantic requirement gaps and deadline pressure before the next compliance decision.': 'Riduci le lacune sui requisiti e la pressione della scadenza prima della prossima decisione di conformità.',
        'Unlock forecast and decision-support again.': 'Ripristina la previsione e il supporto alle decisioni.',
        'Track contribution requests and due dates before evaluating delivery adherence.': 'Registra richieste di contributo e scadenze prima di valutare il rispetto dei tempi.',
        'Track request timestamps and SLA thresholds before evaluating responsiveness.': 'Registra orari delle richieste e soglie SLA prima di valutare la tempestività.',
        'Track call attendance before using participation as an operational health signal.': 'Registra la partecipazione alle riunioni prima di usarla come indicatore operativo.',
        'Track review and rework loops before using contribution stability as an operational KPI.': 'Registra i cicli di revisione e rilavorazione prima di valutare la stabilità dei contributi.',
        'Track B1..B4 telemetry before using operational efficiency as a summary index.': 'Raccogli i dati B1–B4 prima di calcolare un indice sintetico di efficienza operativa.',
    };
    return translations[recommendation] || 'Raccomandazione originale disponibile nel payload tecnico completo.';
}

export function sourceLabelIt(sourceType: string | null | undefined): string {
    if (!sourceType) return SOURCE_LABELS.unknown;
    return SOURCE_LABELS[sourceType] || sourceType;
}

export function healthLabelIt(health: string | null | undefined): string {
    if (!health) return HEALTH_LABELS.unknown;
    return HEALTH_LABELS[health.toLowerCase()] || health;
}

export function scenarioLabelIt(name: string | null | undefined): string {
    if (!name) return 'Scenario non specificato';
    return SCENARIO_LABELS[name] || name.replace(/_/g, ' ');
}

export function scenarioDescriptionIt(name: string | null | undefined, fallback?: string | null): string {
    if (name && SCENARIO_DESCRIPTIONS[name]) return SCENARIO_DESCRIPTIONS[name];
    return fallback ? 'Descrizione originale disponibile nel payload tecnico.' : 'Descrizione dello scenario non disponibile.';
}

export function actionCopyIt(code: string | null | undefined, field: 'title' | 'rationale' | 'impact', fallback?: string | null): string {
    const copy = code ? ACTION_COPY[code] : undefined;
    const localized = copy?.[field];
    if (localized) return localized;
    return fallback ? 'Dettaglio originale disponibile nel payload tecnico.' : 'Informazione non disponibile.';
}

export function forecastDriverIt(driver: string): string {
    const normalized = driver.trim();
    const match = normalized.match(/^Current health is (green|amber|red), which raises the chance of rework or stop decisions\.$/i);
    if (match) return `La salute ${healthLabelIt(match[1]).toLowerCase()} aumenta la possibilità di rilavorazione o interruzione.`;
    const quality = normalized.match(/^Qualitative index Q is only ([\d.]+), which weakens offer readiness\.$/i);
    if (quality) return `L’indice qualitativo Q è ${quality[1]} e riduce la prontezza dell’offerta.`;
    if (/^There is still enough calendar buffer to recover before submission\.$/i.test(normalized)) {
        return 'Il motore segnala margine per recuperare prima dell’invio; verifica la data di scadenza registrata.';
    }
    const a1Gap = normalized.match(/^A1 ([\d.]+) leaves material requirement gaps open\.$/i);
    if (a1Gap) return `A1 a ${a1Gap[1]} lascia aperti importanti requisiti.`;
    if (/^Submission probability increases when Q\/E remain stable and blockers do not re-open\.$/i.test(normalized)) {
        return 'La probabilità di invio cresce se Q/E restano stabili e gli impedimenti non si riaprono.';
    }
    if (/^Review, rework and gate pressure are the strongest predictors of this scenario\.$/i.test(normalized)) {
        return 'Pressione di revisione, rilavorazione e gate sono i segnali più forti di questo scenario.';
    }
    if (/^This scenario grows when deadline pressure and poor health stay unresolved\.$/i.test(normalized)) {
        return 'Questo scenario cresce se la pressione della scadenza e la salute critica restano irrisolte.';
    }
    const primary = normalized.match(/^Primary KPI drivers are (.+)\.$/i);
    if (primary) return `Indicatori KPI principali: ${primary[1]}.`;
    const probability = normalized.match(/^(Pause\/stop|Extended rework|Submit-on-time) probability is ([\d.]+)\.$/i);
    if (probability) {
        const names: Record<string, string> = {
            'pause/stop': 'Pausa o interruzione',
            'extended rework': 'Rilavorazione prolungata',
            'submit-on-time': 'Invio nei tempi',
        };
        return `Probabilità “${names[probability[1].toLowerCase()]}”: ${formatPercent(Number(probability[2]))}.`;
    }
    if (/^Requirement coverage gaps remain open\.$/i.test(normalized)) return 'Restano requisiti senza copertura.';
    const kpi = normalized.match(/^(A1|A4|B1|B2|B4|Q|E) is ([\d.]+)\.$/i);
    if (kpi) return `Indicatore ${kpi[1]}: ${kpi[2]}.`;
    if (/^B\d is not available\.$/i.test(normalized)) return 'Indicatore operativo non disponibile.';
    const phase = normalized.match(/^Current phase is (S\d+|[A-Za-z /-]+)\.$/i);
    if (phase) return `Fase attuale: ${phaseLabelIt(phase[1])}.`;
    const path = normalized.match(/^Projected path: (.+)\.$/i);
    if (path) return `Percorso proiettato: ${path[1].split(' -> ').map(phaseLabelIt).join(' → ')}.`;
    const deadline = normalized.match(/^Deadline buffer is ([\d.]+) days\.$/i);
    if (deadline) return `Margine indicato rispetto alla scadenza: ${deadline[1]} giorni. Verifica la data configurata.`;
    const projected = normalized.match(/^Projected path is (.+)\.$/i);
    if (projected) return `Percorso proiettato: ${projected[1].split(' -> ').map(phaseLabelIt).join(' → ')}.`;
    if (/^Early lifecycle orchestration is still active\.$/i.test(normalized)) return 'La gara è ancora nella fase iniziale di pianificazione e coordinamento.';
    return 'Dettaglio del driver disponibile nel payload tecnico completo.';
}

export function fallbackLabelIt(reason: string | null | undefined): string | null {
    if (!reason) return null;
    return FALLBACK_LABELS[reason] || reason.replace(/_/g, ' ');
}

export function confidencePercent(value: number | null | undefined): number | null {
    if (value === null || value === undefined || !Number.isFinite(value)) return null;
    return Math.max(0, Math.min(100, Math.round(value * 100)));
}

export function scenarioProbabilityPercent(scenario: KpiForecastScenario): number | null {
    if (scenario.probability === null || scenario.probability === undefined || !Number.isFinite(scenario.probability)) {
        return null;
    }
    return Math.max(0, Math.min(100, scenario.probability * 100));
}

export function formatPercent(value: number | null | undefined): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return 'Non disponibile';
    return `${(value * 100).toLocaleString('it-IT', { maximumFractionDigits: 1 })}%`;
}

export function metadataEntries<T extends object>(metadata: T | null | undefined): Array<[string, unknown]> {
    if (!metadata) return [];
    return Object.entries(metadata);
}
