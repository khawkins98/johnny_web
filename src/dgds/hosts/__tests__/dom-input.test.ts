// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { isTextInput, isTyping } from '../dom-input.ts';

describe('dom-input', () => {
    afterEach(() => {
        document.body.replaceChildren();
    });

    it('returns false for non-Element and non-editable container targets', () => {
        const div = document.createElement('div');
        const span = document.createElement('span');
        const summary = document.createElement('summary');
        const textNode = document.createTextNode('hello');

        for (const target of [null, undefined, window, document, textNode, new EventTarget(), div, span, summary]) {
            expect(isTextInput(target)).toBe(false);
            expect(isTyping(target)).toBe(false);
        }
    });

    it('distinguishes form/text inputs from interactive button and link elements', () => {
        const input = document.createElement('input');
        const select = document.createElement('select');
        const textarea = document.createElement('textarea');
        const button = document.createElement('button');
        const anchor = document.createElement('a');
        anchor.href = '#';

        for (const el of [input, select, textarea]) {
            expect(isTextInput(el)).toBe(true);
            expect(isTyping(el)).toBe(true);
        }

        for (const el of [button, anchor]) {
            expect(isTextInput(el)).toBe(false);
            expect(isTyping(el)).toBe(true);
        }
    });

    it('handles contenteditable attributes and nested descendants via jsdom fallback', () => {
        document.body.innerHTML = `
            <div id="ce-true" contenteditable="true"><span id="ce-child">child</span></div>
            <div id="ce-empty" contenteditable=""></div>
            <div id="ce-plain" contenteditable="plaintext-only"></div>
            <div id="ce-false" contenteditable="false"></div>
            <div contenteditable="true"><div id="ce-nested-false" contenteditable="false"><span id="ce-nested-child">x</span></div></div>
        `;

        for (const id of ['ce-true', 'ce-child', 'ce-empty', 'ce-plain']) {
            const el = document.getElementById(id)!;
            expect(isTextInput(el)).toBe(true);
            expect(isTyping(el)).toBe(true);
        }

        for (const id of ['ce-false', 'ce-nested-false', 'ce-nested-child']) {
            const el = document.getElementById(id)!;
            expect(isTextInput(el)).toBe(false);
            expect(isTyping(el)).toBe(false);
        }
    });

    it('prefers native boolean isContentEditable when provided by the DOM environment', () => {
        const editable = document.createElement('div');
        Object.defineProperty(editable, 'isContentEditable', { value: true, configurable: true });
        expect(isTextInput(editable)).toBe(true);
        expect(isTyping(editable)).toBe(true);

        const nonEditable = document.createElement('div');
        nonEditable.setAttribute('contenteditable', 'true');
        Object.defineProperty(nonEditable, 'isContentEditable', { value: false, configurable: true });
        expect(isTextInput(nonEditable)).toBe(false);
        expect(isTyping(nonEditable)).toBe(false);
    });
});
