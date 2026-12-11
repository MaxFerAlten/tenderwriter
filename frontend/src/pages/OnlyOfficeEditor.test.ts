import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    loadOnlyOfficeApiScript,
    resetOnlyOfficeScriptLoadersForTest,
} from './OnlyOfficeEditor';

type ScriptEventType = 'load' | 'error';

class MockScriptElement {
    src = '';
    async = false;
    dataset: Record<string, string> = {};
    removed = false;
    private listeners: Record<ScriptEventType, Array<() => void>> = {
        load: [],
        error: [],
    };

    addEventListener(type: ScriptEventType, listener: () => void): void {
        this.listeners[type].push(listener);
    }

    setAttribute(name: string, value: string): void {
        if (name === 'data-onlyoffice-api') {
            this.dataset.onlyofficeApi = value;
        }
    }

    removeEventListener(type: ScriptEventType, listener: () => void): void {
        this.listeners[type] = this.listeners[type].filter((registered) => registered !== listener);
    }

    remove(): void {
        this.removed = true;
    }

    dispatch(type: ScriptEventType): void {
        this.listeners[type].forEach((listener) => listener());
    }
}

describe('loadOnlyOfficeApiScript', () => {
    const createElement = vi.fn();
    const querySelector = vi.fn();
    const appendChild = vi.fn();

    beforeEach(() => {
        createElement.mockReset();
        querySelector.mockReset();
        appendChild.mockReset();
        resetOnlyOfficeScriptLoadersForTest();

        vi.stubGlobal('window', { DocsAPI: undefined });
        vi.stubGlobal('document', {
            querySelector,
            createElement,
            head: { appendChild },
        });
    });

    afterEach(() => {
        resetOnlyOfficeScriptLoadersForTest();
        vi.unstubAllGlobals();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('waits for an existing script tag to finish loading before resolving', async () => {
        const existingScript = new MockScriptElement();
        querySelector.mockReturnValue(existingScript);

        let resolved = false;
        const promise = loadOnlyOfficeApiScript('http://localhost:8443').then(() => {
            resolved = true;
        });

        await Promise.resolve();
        expect(resolved).toBe(false);
        expect(createElement).not.toHaveBeenCalled();

        (window as typeof globalThis & { DocsAPI?: unknown }).DocsAPI = { DocEditor: vi.fn() };
        existingScript.dispatch('load');

        await promise;
        expect(resolved).toBe(true);
        expect(appendChild).not.toHaveBeenCalled();
    });

    it('reuses the same in-flight loader promise for duplicate requests', async () => {
        const appendedScripts: MockScriptElement[] = [];
        createElement.mockImplementation(() => new MockScriptElement());
        querySelector.mockReturnValue(null);
        appendChild.mockImplementation((script: MockScriptElement) => {
            appendedScripts.push(script);
        });

        const firstPromise = loadOnlyOfficeApiScript('http://localhost:8443');
        const secondPromise = loadOnlyOfficeApiScript('http://localhost:8443');

        expect(secondPromise).toBe(firstPromise);
        expect(createElement).toHaveBeenCalledTimes(1);
        expect(appendedScripts).toHaveLength(1);

        (window as typeof globalThis & { DocsAPI?: unknown }).DocsAPI = { DocEditor: vi.fn() };
        appendedScripts[0].dispatch('load');

        await expect(Promise.all([firstPromise, secondPromise])).resolves.toEqual([
            undefined,
            undefined,
        ]);
    });

    it('times out a stalled script load and allows a retry', async () => {
        vi.useFakeTimers();
        const appendedScripts: MockScriptElement[] = [];
        createElement.mockImplementation(() => new MockScriptElement());
        querySelector.mockReturnValue(null);
        appendChild.mockImplementation((script: MockScriptElement) => {
            appendedScripts.push(script);
        });

        const firstPromise = loadOnlyOfficeApiScript('http://localhost:8443');
        const firstRejection = expect(firstPromise).rejects.toThrow(
            'OnlyOffice API did not load within 15 seconds'
        );
        await vi.runAllTimersAsync();
        await firstRejection;
        expect(appendedScripts[0].removed).toBe(true);

        const retryPromise = loadOnlyOfficeApiScript('http://localhost:8443');
        const retryRejection = expect(retryPromise).rejects.toThrow('Cannot load OnlyOffice');
        expect(createElement).toHaveBeenCalledTimes(2);
        appendedScripts[1].dispatch('error');
        await retryRejection;
    });
});
