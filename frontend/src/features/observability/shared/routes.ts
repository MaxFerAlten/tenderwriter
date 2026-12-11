export const OBSERVABILITY_SECTIONS = [
    'overview',
    'analysis',
    'timeline',
    'operations',
    'portfolio',
] as const;

export type ObservabilitySection = (typeof OBSERVABILITY_SECTIONS)[number];

export function normalizeObservabilitySection(value: string | null | undefined): ObservabilitySection | null {
    switch (value) {
        case 'overview':
        case 'analysis':
        case 'timeline':
        case 'operations':
        case 'portfolio':
            return value;
        case 'kpi':
        case 'forecast':
        case 'compliance':
            return 'analysis';
        case 'lifecycle':
            return 'timeline';
        default:
            return null;
    }
}

export function buildObservabilityPath(
    tenderId?: number | null,
    section?: ObservabilitySection | null
): string {
    if (tenderId === null || tenderId === undefined) {
        return '/observability-kpi';
    }

    const normalizedSection = normalizeObservabilitySection(section);
    if (normalizedSection && normalizedSection !== 'overview') {
        return `/observability-kpi/${tenderId}/${normalizedSection}`;
    }

    return `/observability-kpi/${tenderId}`;
}
