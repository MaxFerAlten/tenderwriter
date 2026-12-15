import type { KpiForecastScenario, KpiSnapshotHistoryItem, KpiTransitionItem } from '../api/client';

export const MARKOV_PHASE_LABELS: Record<string, string> = {
    S0: 'Tender entry',
    S1: 'Go / No-Go decision',
    S2: 'Proposal planning',
    S3: 'Contribution request',
    S4: 'Coordination and collection',
    S5: 'Quality and technical review',
    S6: 'Rework and clarifications',
    S7: 'Integrated draft',
    S8: 'Compliance check',
    S9: 'Tender submission',
    S10: 'Post-submission clarifications',
    S11: 'Tender awarded',
    S12: 'Tender lost',
    S13: 'Excluded, withdrawn or stopped',
};

export const EVENT_LABELS: Record<string, string> = {
    tender_document_ingested: 'Tender document ingested',
    go_decision_recorded: 'Participate decision recorded',
    no_bid_decision_recorded: 'No-bid decision recorded',
    bid_plan_created: 'Proposal plan created',
    bid_plan_approved: 'Proposal plan approved',
    contribution_request_wave_opened: 'Contribution requests sent',
    contribution_assignment_confirmed: 'Contribution assignment confirmed',
    contribution_received: 'Contribution received',
    contribution_review_started: 'Contribution review started',
    review_cycle_started: 'Review cycle started',
    coordination_risk_raised: 'Coordination risk detected',
    review_changes_requested: 'Review changes requested',
    rework_requested: 'Rework requested',
    review_approved: 'Review approved',
    draft_integrated_ready: 'Integrated draft ready',
    rework_resolved: 'Rework resolved',
    rework_reescalated_to_coordination: 'Rework escalated back to coordination',
    compliance_gate_opened: 'Compliance check started',
    compliance_gate_failed: 'Compliance check failed',
    compliance_gate_passed: 'Compliance check passed',
    compliance_gate_rework_requested: 'Changes requested by the check',
    tender_submitted: 'Tender submitted',
    tender_stopped_at_gate: 'Tender stopped at the check',
    submission_acknowledged: 'Submission confirmed',
    submission_failed: 'Submission failed',
    clarification_requested: 'Clarification requested',
    award_confirmed: 'Award confirmed',
    loss_reason_recorded: 'Loss outcome recorded',
    tender_excluded: 'Tender excluded',
    tender_withdrawn: 'Tender withdrawn',
    tender_stopped: 'Tender stopped',
    clarification_response_drafted: 'Clarification response prepared',
    clarification_submitted: 'Clarification response submitted',
    clarification_closed: 'Clarification closed',
};

export const SOURCE_LABELS: Record<string, string> = {
    observed: 'Observed',
    inferred: 'Inferred',
    reconstructed: 'Reconstructed',
    unknown: 'Not specified',
};

export const HEALTH_LABELS: Record<string, string> = {
    green: 'Regular',
    amber: 'Caution',
    red: 'High risk',
    unknown: 'Not computed',
};

export const SCENARIO_LABELS: Record<string, string> = {
    submit_on_time: 'On-time submission',
    extended_rework: 'Extended rework',
    pause_or_stop: 'Pause or stop',
    win_locked: 'Outcome recorded: awarded',
    loss_locked: 'Outcome recorded: lost',
    stop_locked: 'Outcome recorded: stopped',
};

export const FALLBACK_LABELS: Record<string, string> = {
    markov_dataset_insufficient: 'Insufficient Markov historical sample',
    current_state_support_insufficient: 'Few transitions from the current phase',
    markov_row_unavailable: 'Transitions from the current phase unavailable',
    markov_rollout_disabled: 'Markov model not activated',
    phase_out_of_scope: 'Phase outside the model scope',
};

export const SCENARIO_DESCRIPTIONS: Record<string, string> = {
    submit_on_time: 'The tender stays on the delivery path and reaches submission without major deviations.',
    extended_rework: 'The tender may continue through reviews, clarifications or compliance checks before stabilizing.',
    pause_or_stop: 'The tender may be suspended, downscoped or stopped if the current risks do not improve.',
    win_locked: 'The award has already been recorded.',
    loss_locked: 'The loss outcome has already been recorded.',
    stop_locked: 'The tender is already excluded, withdrawn or stopped.',
};

const ACTION_COPY: Record<string, { title: string; rationale: string; impact?: string }> = {
    decide_viability_now: {
        title: 'Clarify tender viability now',
        rationale: 'The trajectory leans toward a pause or a stop: an explicit feasibility decision is needed.',
        impact: 'Reduce avoidable work and decide whether to recover, downscope or stop.',
    },
    compress_review_loop: {
        title: 'Shorten the review and rework loop',
        rationale: 'The tender risks staying stuck in rework if the blockers are not reduced.',
        impact: 'Shift probability from rework toward the submission path.',
    },
    protect_submission_corridor: {
        title: 'Protect the path to submission',
        rationale: 'The trajectory points to submission: keep the main blockers from reopening.',
        impact: 'Keep the tender on the most direct path toward submission or clarifications.',
    },
    close_requirement_gaps: {
        title: 'Close the uncovered requirements',
        rationale: 'Incomplete coverage keeps pressure on quality and can prolong the review.',
        impact: 'Improve A1 and reduce rework before the next gate.',
    },
    harden_compliance_closure: {
        title: 'Consolidate compliance',
        rationale: 'Compliance risk can still divert the path and should be reduced before the next decision.',
        impact: 'Reduce stop pressure and protect submission or clarification closure.',
    },
    protect_deadline_window: {
        title: 'Protect the deadline window',
        rationale: 'Calendar pressure is becoming a primary factor and needs explicit handling.',
        impact: 'Prevent avoidable delays and late rework.',
    },
    stabilize_contribution_loop: {
        title: 'Stabilize the contribution loop',
        rationale: 'Timeliness and stability of contributions can still feed reopenings and rework.',
        impact: 'Reduce repeated passes between review and rework.',
    },
    stabilize_planning_and_assignment: {
        title: 'Stabilize planning and assignments',
        rationale: 'Early phases need explicit planning before moving to execution.',
        impact: 'Increase predictability of the move from S1/S2/S3 to S4/S5.',
    },
    monitor_journey_signal: {
        title: 'Monitor the tender trajectory',
        rationale: 'The signal is fairly stable: monitoring is more useful for now than forcing a new intervention.',
        impact: 'Keep the current path and refresh the analysis when new events arrive.',
    },
    synchronize_tender: {
        title: 'Synchronize the tender',
        rationale: 'The tender is not yet synchronized with the analysis engine.',
        impact: 'Make snapshots, transitions and forecasts available.',
    },
    submit_on_time: {
        title: 'Protect the path to submission',
        rationale: 'The tender stays on the submission path without major deviations.',
        impact: 'Protect the current path and keep relevant blockers from reopening.',
    },
    extended_rework: {
        title: 'Reduce prolonged rework',
        rationale: 'The tender may continue through reviews, clarifications or checks before stabilizing.',
        impact: 'Close the blockers and reduce review cycles.',
    },
    pause_or_stop: {
        title: 'Assess a pause or stop',
        rationale: 'The tender may be suspended or stopped if the current risks do not improve.',
        impact: 'Decide whether to recover, downscope or stop participating.',
    },
    win_locked: {
        title: 'Start the post-award phase',
        rationale: 'The award has already been recorded.',
        impact: 'Keep the analytical trail for audit and retrospective.',
    },
    loss_locked: {
        title: 'Keep the outcome reasons',
        rationale: 'The loss outcome has already been recorded.',
        impact: 'Archive the drivers for retrospective learning.',
    },
    stop_locked: {
        title: 'Keep the stop trail',
        rationale: 'The tender is already excluded, withdrawn or stopped.',
        impact: 'Keep the outcome for audit and later analysis.',
    },
};

export function phaseLabelIt(phase: string | null | undefined): string {
    if (!phase) return 'Phase unavailable';
    if (phase === 'Go / No-Go') return 'Go / No-Go decision';
    return MARKOV_PHASE_LABELS[phase] || phase;
}

export function eventLabelIt(eventType: string | null | undefined): string {
    if (!eventType) return 'Event not specified';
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
        const existing = groups.get(key);
        if (existing) existing.items.push(item);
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
            ? `Document "${fileName}" was ingested and opened the decision path.`
            : 'The tender document was ingested and opened the decision path.';
    }
    const fixed: Record<string, string> = {
        go_decision_recorded: 'The participate decision was recorded; planning can begin.',
        no_bid_decision_recorded: 'The no-bid decision was recorded; the path ends here.',
        bid_plan_created: 'A plan to prepare the proposal was created.',
        bid_plan_approved: 'The proposal plan was approved.',
        contribution_request_wave_opened: 'Contribution requests were opened to the involved groups.',
        contribution_assignment_confirmed: 'The contribution assignment was confirmed.',
        contribution_received: 'A contribution was received and the tender can proceed to drafting.',
        review_approved: 'The review approved the contribution.',
        review_changes_requested: 'The review requested changes to the contribution.',
        rework_requested: 'A rework request was opened.',
        rework_resolved: 'The rework was resolved and the content returns to review.',
        coordination_risk_raised: 'A risk requiring additional coordination was detected.',
        rework_reescalated_to_coordination: 'The rework was escalated back to coordination.',
        draft_integrated_ready: 'The integrated draft is ready for the compliance check.',
        compliance_gate_opened: 'The compliance check was started.',
        compliance_gate_failed: 'The compliance check was not passed.',
        compliance_gate_passed: 'The compliance check was passed.',
        compliance_gate_rework_requested: 'The compliance check requested further changes.',
        tender_submitted: 'The tender submission was recorded.',
        tender_stopped_at_gate: 'The tender was stopped during the check.',
        submission_acknowledged: 'The submission was confirmed by the destination channel.',
        submission_failed: 'The submission failed and intervention is needed.',
        clarification_requested: 'A clarification was requested after submission.',
        clarification_response_drafted: 'A clarification response was prepared.',
        clarification_submitted: 'The clarification response was submitted.',
        clarification_closed: 'The clarification was closed.',
        award_confirmed: 'The award was confirmed.',
        loss_reason_recorded: 'The loss outcome of the tender was recorded.',
        tender_excluded: 'The tender was excluded.',
        tender_withdrawn: 'The tender was withdrawn.',
        tender_stopped: 'The tender was stopped.',
        contribution_review_started: 'The contribution review cycle started.',
        review_cycle_started: 'A new review cycle started.',
    };
    return fixed[event] || (cause ? 'Original cause available in the technical detail.' : 'The detailed cause was not recorded.');
}

export function stateNarrativeIt(phase: string | null | undefined): string {
    const narratives: Record<string, string> = {
        S0: 'The tender is at entry: the document has not been ingested by the analytical path yet.',
        S1: 'The tender is in the decision phase: whether to participate must be formalized.',
        S2: 'The tender is in planning: the plan and assignments prepare execution.',
        S3: 'The tender is collecting contributions: the next expected signal is receipt of the inputs.',
        S4: 'The tender is in coordination and contribution collection.',
        S5: 'The tender is in qualitative and technical review.',
        S6: 'The tender is in rework or clarification before returning to review.',
        S7: 'The draft is integrated and can proceed to the compliance check.',
        S8: 'The tender is at the compliance check before submission or a possible rework.',
        S9: 'The tender has been submitted; confirmation, clarifications or an outcome are pending.',
        S10: 'The tender is in post-submission clarification handling.',
        S11: 'The award has been recorded.',
        S12: 'The loss outcome of the tender has been recorded.',
        S13: 'The tender is excluded, withdrawn or stopped.',
    };
    return phase ? narratives[phase] || 'The current phase was returned by the KPI engine.' : 'The current phase is unavailable.';
}

export function transitionSummaryIt(transitions: { items: Array<{ from_state: string; to_state: string }> } | null): string {
    if (!transitions) return 'Synchronization has not produced a path summary yet.';
    const count = transitions.items.length;
    return count
        ? `${count} explicit ${count === 1 ? 'transition' : 'transitions'} recorded. The current phase is determined by the latest snapshot and the tender history.`
        : 'No explicit transitions yet; the phase is read from the latest snapshot.';
}

export function diagnosticTextIt(text: string): string {
    const exact: Record<string, string> = {
        'Analytical snapshot is available with official semantic A1..A4/Q and base tender telemetry.': 'Analytical snapshot available with semantic indicators A1-A4/Q and base tender data.',
        'Proposal sections tracked in mirror: 0 (0 completed).': 'Proposal sections present in mirror: 0 (0 completed).',
        'Contribution requests tracked: 0.': 'Contribution requests recorded: 0.',
        'Review cycles started/completed: 0/0.': 'Review cycles started/completed: 0/0.',
        'Rework loops tracked: 0.': 'Rework loops recorded: 0.',
        'Call sessions tracked: 0.': 'Coordination sessions recorded: 0.',
        'Close the missing requirement coverage before using A1 as an official readiness signal.': 'Complete the requirement coverage before using A1 as the official readiness signal.',
        'Create the proposal structure before using semantic A2 as an official quality score.': 'Create the proposal structure before using A2 as the official quality score.',
        'No proposal sections are available for editorial review.': 'No proposal sections are available for editorial review.',
        'Semantic A2 cannot score because no proposal sections are tracked yet.': 'A2 cannot be scored: no proposal sections are tracked yet.',
        'Requirements with section mapping: 0/25.': 'Requirements mapped to a section: 0/25.',
        'Semantic partial or mapped-only coverage: 0/25.': 'Semantic partial or mapping-only coverage: 0/25.',
        'Semantic coverage gaps surfaced: 25.': 'Semantic coverage gaps detected: 25.',
        'Stored events: 3.': 'Stored events: 3.',
        'Stored document contexts: 0.': 'Stored document contexts: 0.',
        'Tracked analysis jobs: 0.': 'Tracked analysis jobs: 0.',
        'Track contribution requests and due dates before evaluating delivery adherence.': 'Track contribution requests and due dates before evaluating delivery adherence.',
        'Track request timestamps and SLA thresholds before evaluating responsiveness.': 'Track request timestamps and SLA thresholds before evaluating responsiveness.',
        'Track call attendance before using participation as an operational health signal.': 'Track call attendance before using participation as an operational health signal.',
        'Track review and rework loops before using contribution stability as an operational KPI.': 'Track review and rework loops before using contribution stability as an operational KPI.',
        'Track B1..B4 telemetry before using operational efficiency as a summary index.': 'Track B1-B4 telemetry before using operational efficiency as a summary index.',
        'No operational KPI is currently scoreable.': 'No operational KPI is currently scoreable.',
    };
    if (exact[text]) return exact[text];
    if (text.startsWith('{') && text.endsWith('}')) return 'Structured technical metadata: open the KPI payload detail.';
    const requirementCount = text.match(/^Requirements tracked in mirror: (\d+)\.$/);
    if (requirementCount) return `Requirements present in mirror: ${requirementCount[1]}.`;
    const sectionCount = text.match(/^Observed `proposal_section_updated` events: (\d+)\.$/);
    if (sectionCount) return `Observed proposal-section update events: ${sectionCount[1]}.`;
    const fullCoverage = text.match(/^Semantic full coverage: (\d+)\/(\d+)\.$/);
    if (fullCoverage) return `Semantic full coverage: ${fullCoverage[1]}/${fullCoverage[2]}.`;
    const unresolved = text.match(/^Semantic unresolved requirements: (\d+)\/(\d+)\.$/);
    if (unresolved) return `Requirements still uncovered in the semantic review: ${unresolved[1]}/${unresolved[2]}.`;
    const high = text.match(/^Semantic unresolved high-priority requirements: (\d+)\.$/);
    if (high) return `High-priority requirements still uncovered: ${high[1]}.`;
    const score = text.match(/^(A1|A2|A3|A4|Q): ([\d.]+) \((red|amber|green)\) \[(observed|inferred|reconstructed)\]$/i);
    if (score) return `${score[1]}: ${Number(score[2]).toLocaleString('en-GB', { maximumFractionDigits: 1 })} (${healthLabelIt(score[3])}; data ${sourceLabelIt(score[4]).toLowerCase()}).`;
    const simpleScore = text.match(/^(A1|A2|A3|A4|Q): ([\d.]+) \((red|amber|green)\)\s*(?:\[(observed|inferred|reconstructed)\])?\.?$/i);
    if (simpleScore) {
        const origin = simpleScore[4] ? `; data ${sourceLabelIt(simpleScore[4]).toLowerCase()}` : '';
        return `${simpleScore[1]}: ${Number(simpleScore[2]).toLocaleString('en-GB', { maximumFractionDigits: 1 })} (${healthLabelIt(simpleScore[3])}${origin}).`;
    }
    const scored = text.match(/^(\d+) high-priority requirement still lacks solid semantic coverage\.$/i);
    if (scored) return `${scored[1]} high-priority requirements still lack solid semantic coverage.`;
    const missing = text.match(/^(\d+) requirement still lacks substantive coverage in the official semantic review\.$/i);
    if (missing) return `${missing[1]} requirements still lack substantive coverage in the official semantic review.`;
    const formula = text.match(/^formula=([^,]+), model=([^,]+), prompt=(.+)$/);
    if (formula) return `Technical versions — formula: ${formula[1]}; model: ${formula[2]}; prompt: ${formula[3]}.`;
    return 'Technical finding returned by the KPI engine; the original text is available in the full payload.';
}

export function forecastSummaryIt(
    forecast: { scenarios: KpiForecastScenario[]; analysis_metadata: { forecast_engine_active: string | null } } | null,
): string {
    if (!forecast) return 'The forecast is unavailable.';
    const leading = forecast.scenarios
        .filter((scenario) => scenario.probability !== null)
        .sort((left, right) => (right.probability || 0) - (left.probability || 0))[0];
    if (!leading) return 'The engine returned no scenarios with usable probabilities.';
    const engine = forecast.analysis_metadata.forecast_engine_active === 'markov_full_lifecycle_v1'
        ? 'Markov model'
        : 'heuristic engine';
    return `The ${engine} indicates "${scenarioLabelIt(leading.name)}" as the most probable scenario (${formatPercent(leading.probability)}).`;
}

export function requirementDriverIt(driver: string): string {
    if (/Requirement was extracted but is not mapped to any proposal section yet\./i.test(driver)) {
        return 'The requirement was extracted but is not yet mapped to a proposal section.';
    }
    return driver;
}

export function snapshotSummaryIt(summary: string | null | undefined): string {
    if (!summary) return 'No summary associated with the snapshot.';
    if (/Tender mirror is available, but the tender document has not been ingested yet\./i.test(summary)) {
        return 'The tender is present in the mirror, but the document has not been ingested yet.';
    }
    if (/Analytical snapshot is available with official semantic/i.test(summary)) {
        return 'Analytical snapshot available with semantic indicators and basic tender telemetry.';
    }
    return 'Original summary available in the full technical payload.';
}

export function kpiLabelIt(code: string, label: string | null): string {
    const labels: Record<string, string> = {
        A1: 'Requirements coverage',
        A2: 'Editorial quality',
        A3: 'Competitive value',
        A4: 'Compliance',
        Q: 'Overall quality',
        B1: 'Deadline adherence',
        B2: 'Response timeliness',
        B3: 'Operational participation',
        B4: 'Contribution stability',
        E: 'Operational efficiency',
    };
    return labels[code] || label || code;
}

export function severityLabelIt(severity: string | null | undefined): string {
    const labels: Record<string, string> = {
        critical: 'Critical',
        high: 'High',
        medium: 'Medium',
        low: 'Low',
        unknown: 'Not computed',
    };
    return severity ? labels[severity.toLowerCase()] || severity : 'Not computed';
}

export function complianceStatusIt(status: string | null | undefined): string {
    if (!status) return 'Status unavailable';
    const labels: Record<string, string> = {
        not_addressed: 'Not covered',
        partially_addressed: 'Partially covered',
        fully_addressed: 'Covered',
        mapped_only: 'Mapped, to verify',
        unknown: 'Not evaluated',
    };
    return labels[status.toLowerCase()] || status.replace(/_/g, ' ');
}

export function tenderStatusIt(status: string | null | undefined): string {
    if (!status) return 'Status not specified';
    const labels: Record<string, string> = {
        draft: 'Draft',
        active: 'Active',
        in_progress: 'In progress',
        completed: 'Completed',
        closed: 'Closed',
        archived: 'Archived',
        cancelled: 'Cancelled',
        pending: 'Pending',
    };
    return labels[status.toLowerCase()] || status.replace(/_/g, ' ');
}

export function portfolioNoticeIt(notice: string): string {
    const failed = notice.match(/^Portfolio resync completed: (\d+)\/(\d+) synced, (\d+) failed\.$/i);
    if (failed) return `Synchronization completed: ${failed[1]}/${failed[2]} tenders updated, ${failed[3]} failed.`;
    const synced = notice.match(/^Portfolio resync completed: (\d+)\/(\d+) tenders synced into the KPI engine\.$/i);
    if (synced) return `Synchronization completed: ${synced[1]}/${synced[2]} tenders updated in the KPI engine.`;
    return 'Synchronization finished; review the updated data or retry.';
}

export function kpiRecommendationIt(recommendation: string | null | undefined): string | null {
    if (!recommendation) return null;
    const translations: Record<string, string> = {
        'Close the missing requirement coverage before using A1 as an official readiness signal.': 'Complete the requirement coverage before using A1 as the official readiness signal.',
        'Create the proposal structure before using semantic A2 as an official quality score.': 'Create the proposal structure before using A2 as the official quality score.',
        'Refocus the proposal on the highest-priority requirements and remove unresolved blockers that weaken technical credibility.': 'Refocus the proposal on the highest-priority requirements and remove unresolved blockers that weaken technical credibility.',
        'Reduce semantic requirement gaps and deadline pressure before the next compliance decision.': 'Reduce requirement gaps and deadline pressure before the next compliance decision.',
        'Unlock forecast and decision-support again.': 'Restore the forecast and decision support.',
        'Track contribution requests and due dates before evaluating delivery adherence.': 'Track contribution requests and due dates before evaluating delivery adherence.',
        'Track request timestamps and SLA thresholds before evaluating responsiveness.': 'Track request timestamps and SLA thresholds before evaluating responsiveness.',
        'Track call attendance before using participation as an operational health signal.': 'Track call attendance before using participation as an operational health signal.',
        'Track review and rework loops before using contribution stability as an operational KPI.': 'Track review and rework loops before using contribution stability as an operational KPI.',
        'Track B1..B4 telemetry before using operational efficiency as a summary index.': 'Track B1-B4 telemetry before using operational efficiency as a summary index.',
    };
    return translations[recommendation] || 'Original recommendation available in the full technical payload.';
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
    if (!name) return 'Scenario not specified';
    return SCENARIO_LABELS[name] || name.replace(/_/g, ' ');
}

export function scenarioDescriptionIt(name: string | null | undefined, fallback?: string | null): string {
    if (name && SCENARIO_DESCRIPTIONS[name]) return SCENARIO_DESCRIPTIONS[name];
    return fallback ? 'Original description available in the technical payload.' : 'Scenario description unavailable.';
}

export function actionCopyIt(code: string | null | undefined, field: 'title' | 'rationale' | 'impact', fallback?: string | null): string {
    const copy = code ? ACTION_COPY[code] : undefined;
    const localized = copy?.[field];
    if (localized) return localized;
    return fallback ? 'Original detail available in the full technical payload.' : 'Information unavailable.';
}

export function forecastDriverIt(driver: string): string {
    const normalized = driver.trim();
    const match = normalized.match(/^Current health is (green|amber|red), which raises the chance of rework or stop decisions\.$/i);
    if (match) return `Health ${healthLabelIt(match[1]).toLowerCase()} increases the chance of rework or stop decisions.`;
    const quality = normalized.match(/^Qualitative index Q is only ([\d.]+), which weakens offer readiness\.$/i);
    if (quality) return `Qualitative index Q is ${quality[1]} and weakens offer readiness.`;
    if (/^There is still enough calendar buffer to recover before submission\.$/i.test(normalized)) {
        return 'The engine signals buffer to recover before submission; verify the registered deadline date.';
    }
    const a1Gap = normalized.match(/^A1 ([\d.]+) leaves material requirement gaps open\.$/i);
    if (a1Gap) return `A1 at ${a1Gap[1]} leaves material requirement gaps open.`;
    if (/^Submission probability increases when Q\/E remain stable and blockers do not re-open\.$/i.test(normalized)) {
        return 'Submission probability grows when Q/E stay stable and blockers do not re-open.';
    }
    if (/^Review, rework and gate pressure are the strongest predictors of this scenario\.$/i.test(normalized)) {
        return 'Review, rework and gate pressure are the strongest predictors of this scenario.';
    }
    if (/^This scenario grows when deadline pressure and poor health stay unresolved\.$/i.test(normalized)) {
        return 'This scenario grows when deadline pressure and poor health stay unresolved.';
    }
    const primary = normalized.match(/^Primary KPI drivers are (.+)\.$/i);
    if (primary) return `Primary KPI drivers: ${primary[1]}.`;
    const probability = normalized.match(/^(Pause\/stop|Extended rework|Submit-on-time) probability is ([\d.]+)\.$/i);
    if (probability) {
        const names: Record<string, string> = {
            'pause/stop': 'Pause or stop',
            'extended rework': 'Extended rework',
            'submit-on-time': 'On-time submission',
        };
        return `Probability "${names[probability[1].toLowerCase()]}": ${formatPercent(Number(probability[2]))}.`;
    }
    if (/^Requirement coverage gaps remain open\.$/i.test(normalized)) return 'Requirement coverage gaps remain open.';
    const kpi = normalized.match(/^(A1|A4|B1|B2|B4|Q|E) is ([\d.]+)\.$/i);
    if (kpi) return `Indicator ${kpi[1]}: ${kpi[2]}.`;
    if (/^B\d is not available\.$/i.test(normalized)) return 'Operational indicator unavailable.';
    const phase = normalized.match(/^Current phase is (S\d+|[A-Za-z /-]+)\.$/i);
    if (phase) return `Current phase: ${phaseLabelIt(phase[1])}.`;
    const path = normalized.match(/^Projected path: (.+)\.$/i);
    if (path) return `Projected path: ${path[1].split(' -> ').map(phaseLabelIt).join(' → ')}.`;
    const deadline = normalized.match(/^Deadline buffer is ([\d.]+) days\.$/i);
    if (deadline) return `Indicated buffer to the deadline: ${deadline[1]} days. Verify the configured date.`;
    const projected = normalized.match(/^Projected path is (.+)\.$/i);
    if (projected) return `Projected path: ${projected[1].split(' -> ').map(phaseLabelIt).join(' → ')}.`;
    if (/^Early lifecycle orchestration is still active\.$/i.test(normalized)) return 'The tender is still in the early planning and coordination phase.';
    return 'Driver detail available in the full technical payload.';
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
    if (value === null || value === undefined || !Number.isFinite(value)) return 'Unavailable';
    return `${(value * 100).toLocaleString('en-GB', { maximumFractionDigits: 1 })}%`;
}

export function metadataEntries<T extends object>(metadata: T | null | undefined): Array<[string, unknown]> {
    if (!metadata) return [];
    return Object.entries(metadata);
}