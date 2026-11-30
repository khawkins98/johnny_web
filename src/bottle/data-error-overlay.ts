import { hasZipMagic, MAX_ARCHIVE_INPUT_BYTES } from '../dgds/archive/tscomp.ts';
import { browserLogger } from '../dgds/hosts/browser-logger.ts';
import { extractArchiveToIndexedDB } from './extractor.ts';
import type { BottleMountTargets, BottleOverlayKind, GamePackageDefinition } from './game-package.ts';

export type DataErrorMountTargets = Pick<
    BottleMountTargets,
    | 'dataErrorOverlay'
    | 'dataErrorCard'
    | 'dataErrorDetail'
    | 'dataErrorInstruction'
    | 'uploadInstruction'
    | 'filePicker'
>;

let activeDataError: { readonly win: Window; readonly teardown: () => void } | null = null;

interface DefaultInstructionPickerAnchor {
    readonly picker: HTMLInputElement;
    readonly parent: Node;
    readonly nextSibling: ChildNode | null;
}

interface DefaultInstructionState {
    readonly nodes: readonly Node[];
    readonly color: string;
    readonly pickerAnchor: DefaultInstructionPickerAnchor | null;
}

const defaultInstructionStates = new WeakMap<HTMLElement, DefaultInstructionState>();

const captureDefaultInstruction = (inst: HTMLElement, filePicker: HTMLInputElement | null): void => {
    if (defaultInstructionStates.has(inst)) return;
    const pickerAnchor: DefaultInstructionPickerAnchor | null =
        filePicker && filePicker !== inst && inst.contains(filePicker) && filePicker.parentNode
            ? { picker: filePicker, parent: filePicker.parentNode, nextSibling: filePicker.nextSibling }
            : null;
    defaultInstructionStates.set(inst, {
        nodes: Array.from(inst.childNodes),
        color: inst.style.color,
        pickerAnchor,
    });
};

const restoreDefaultInstruction = (inst: HTMLElement): void => {
    const state = defaultInstructionStates.get(inst);
    if (!state) return;
    if (state.pickerAnchor && state.pickerAnchor.parent !== inst) {
        const { picker, parent, nextSibling } = state.pickerAnchor;
        const anchor = nextSibling && nextSibling.parentNode === parent ? nextSibling : null;
        parent.insertBefore(picker, anchor);
    }
    inst.replaceChildren(...state.nodes);
    inst.style.color = state.color;
};

const assertArchiveByteSize = (byteLength: number): void => {
    if (Number.isFinite(byteLength) && byteLength > MAX_ARCHIVE_INPUT_BYTES) {
        throw new RangeError(
            `Archive input size ${byteLength} exceeds maximum allowed size (${MAX_ARCHIVE_INPUT_BYTES} bytes).`,
        );
    }
};

export const cancelResponseBody = (response: Response | null): void => {
    const body = response?.body;
    if (!body || body.locked || typeof body.cancel !== 'function') return;
    try {
        void Promise.resolve(body.cancel()).catch(() => {});
    } catch {
        // Ignore cancel errors from already-closed or mocked streams.
    }
};

const readBoundedResponseBody = async (response: Response): Promise<ArrayBuffer> => {
    const rawContentLength =
        typeof response.headers?.get === 'function' ? response.headers.get('content-length') : null;
    if (rawContentLength !== null && rawContentLength.trim() !== '') {
        const declared = Number(rawContentLength);
        if (Number.isFinite(declared) && declared >= 0) {
            assertArchiveByteSize(declared);
        }
    }

    if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value || value.byteLength === 0) continue;
                totalBytes += value.byteLength;
                assertArchiveByteSize(totalBytes);
                chunks.push(value);
            }
        } catch (err) {
            void Promise.resolve(reader.cancel()).catch(() => {});
            throw err;
        }
        const combined = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
            combined.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return combined.buffer;
    }

    const bodyBuffer = await response.arrayBuffer();
    assertArchiveByteSize(bodyBuffer.byteLength);
    return bodyBuffer;
};

export const clearDataErrorListeners = (win: Window = window): void => {
    if (activeDataError?.win === win) {
        activeDataError.teardown();
    }
};

export const clearActiveDataErrorListeners = (): void => {
    activeDataError?.teardown();
};

export const dismissDataError = (mountTargets?: DataErrorMountTargets | null, win?: Window): void => {
    const resolvedWin =
        win ??
        mountTargets?.dataErrorCard?.ownerDocument?.defaultView ??
        mountTargets?.dataErrorOverlay?.ownerDocument?.defaultView ??
        (typeof window !== 'undefined' ? window : undefined);
    if (resolvedWin) {
        clearDataErrorListeners(resolvedWin);
    }
    mountTargets?.dataErrorOverlay?.classList.remove('visible');
    mountTargets?.dataErrorCard?.classList.remove('dragover');
    if (mountTargets?.dataErrorDetail) {
        mountTargets.dataErrorDetail.textContent = '';
    }
    if (mountTargets?.dataErrorInstruction) {
        restoreDefaultInstruction(mountTargets.dataErrorInstruction);
    }
    if (mountTargets?.uploadInstruction) {
        mountTargets.uploadInstruction.hidden = false;
    }
    if (mountTargets?.filePicker) {
        mountTargets.filePicker.disabled = false;
    }
};

const parseDroppedUrl = (raw: string | null | undefined): string | null => {
    if (!raw) return null;
    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        return trimmed;
    }
    return null;
};

export const showDataError = ({
    game,
    mountTargets,
    missing,
    detail,
    onOverlayChange,
    allowImport = true,
    signal: mountSignal,
    isActive,
}: {
    game: GamePackageDefinition;
    mountTargets: DataErrorMountTargets;
    missing: string[];
    detail?: string;
    onOverlayChange?: (overlay: BottleOverlayKind) => void;
    allowImport?: boolean;
    signal?: AbortSignal;
    isActive?: () => boolean;
}): (() => void) => {
    const isCancelledOrSuperseded = (): boolean => Boolean(mountSignal?.aborted || (isActive && !isActive()));
    if (isCancelledOrSuperseded()) return () => {};
    onOverlayChange?.('data-error');
    if (isCancelledOrSuperseded()) return () => {};
    clearActiveDataErrorListeners();
    const overlay = mountTargets.dataErrorOverlay ?? null;
    if (!overlay) return () => {};

    const detailEl = mountTargets.dataErrorDetail ?? null;
    if (detailEl) detailEl.textContent = detail ?? '';

    overlay.classList.add('visible');
    browserLogger.error(`[bottle-dgds:${game.id}]`, missing.join(', '), detail ?? '');

    const card = mountTargets.dataErrorCard ?? null;
    const doc = card?.ownerDocument ?? overlay.ownerDocument ?? document;
    const win = doc.defaultView ?? (typeof window !== 'undefined' ? window : undefined);
    if (mountTargets.dataErrorInstruction) {
        const picker = mountTargets.filePicker ?? null;
        captureDefaultInstruction(mountTargets.dataErrorInstruction, picker);
        restoreDefaultInstruction(mountTargets.dataErrorInstruction);
    }

    if (mountTargets.uploadInstruction) {
        mountTargets.uploadInstruction.hidden = !allowImport;
    }
    if (mountTargets.filePicker) {
        mountTargets.filePicker.disabled = !allowImport;
    }

    if (!allowImport || !card || !win || mountSignal?.aborted) return () => {};

    // Setup drag and drop on the entire window to prevent accidental navigation
    const dropController = new AbortController();
    const { signal } = dropController;

    let tornDown = false;
    const teardown = (): void => {
        if (tornDown) return;
        tornDown = true;
        mountSignal?.removeEventListener('abort', teardown);
        if (!dropController.signal.aborted) {
            dropController.abort();
        }
        card.classList.remove('dragover');
        if (activeDataError?.teardown === teardown) {
            activeDataError = null;
        }
    };
    activeDataError = { win, teardown };
    mountSignal?.addEventListener('abort', teardown, { once: true });

    let activeImport = false;
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;
    const releaseImport = () => {
        if (!activeImport) return;
        activeImport = false;
        delete card.dataset.isExtracting;
    };
    signal.addEventListener(
        'abort',
        () => {
            if (reloadTimer !== null) {
                clearTimeout(reloadTimer);
                reloadTimer = null;
            }
            releaseImport();
        },
        { once: true },
    );

    win.addEventListener('dragenter', (e) => e.preventDefault(), { signal });
    win.addEventListener(
        'dragover',
        (e) => {
            e.preventDefault();
            card.classList.add('dragover');
        },
        { signal },
    );
    win.addEventListener(
        'dragleave',
        (e) => {
            e.preventDefault();
            if (e.target === overlay || e.target === doc.body) {
                card.classList.remove('dragover');
            }
        },
        { signal },
    );

    const filePicker = mountTargets.filePicker ?? null;
    const instructionBox = mountTargets.uploadInstruction ?? null;

    const setInstructionNodes = (nodes: readonly (Node | string)[], color?: string) => {
        if (signal.aborted) return;
        const inst = mountTargets.dataErrorInstruction ?? null;
        if (!inst) return;
        const hadPicker = Boolean(filePicker && filePicker !== inst && inst.contains(filePicker));
        const instDoc = inst.ownerDocument ?? doc;
        const rendered = nodes.map((part) => (typeof part === 'string' ? instDoc.createTextNode(part) : part));
        if (hadPicker && filePicker) rendered.push(filePicker);
        inst.replaceChildren(...rendered);
        inst.style.color = color ?? '';
    };

    const setInstructionStatus = (heading: string, body: string, tag: 'strong' | 'small' = 'strong') => {
        const instDoc = mountTargets.dataErrorInstruction?.ownerDocument ?? doc;
        const label = instDoc.createElement(tag);
        label.textContent = heading;
        if (tag === 'strong') {
            setInstructionNodes([label, instDoc.createElement('br'), body]);
        } else {
            setInstructionNodes([body, instDoc.createElement('br'), label]);
        }
    };

    const extractUrlPathname = (url: string): string => {
        try {
            return new URL(url, win.location.href).pathname;
        } catch {
            return url.split(/[?#]/, 1)[0] ?? url;
        }
    };

    const isSupportedExt = (name: string) => {
        const low = name.toLowerCase();
        return low.endsWith('.zip') || low.endsWith('.ima') || low.endsWith('.img');
    };

    const hasZipMagicHeader = async (selectedFile: File): Promise<boolean> => {
        if (typeof selectedFile.slice === 'function') {
            return hasZipMagic(await selectedFile.slice(0, 4).arrayBuffer());
        }
        assertArchiveByteSize(selectedFile.size);
        return hasZipMagic(await selectedFile.arrayBuffer());
    };

    const showUnsupportedDrop = () => {
        setInstructionNodes(['Unsupported file — drop the .zip or .ima/.img floppy image.'], '#e07070');
        releaseImport();
    };

    const readBoundedFile = async (selectedFile: File): Promise<ArrayBuffer> => {
        assertArchiveByteSize(selectedFile.size);
        return selectedFile.arrayBuffer();
    };

    const processFile = async (file: File | undefined | null, url: string | null) => {
        if (signal.aborted || card.dataset.isExtracting) return;
        activeImport = true;
        card.dataset.isExtracting = 'true';

        let buffer: ArrayBuffer;
        let filename = '';

        if (file && isSupportedExt(file.name)) {
            try {
                buffer = await readBoundedFile(file);
                if (signal.aborted) return;
                filename = file.name;
            } catch (err) {
                if (signal.aborted) return;
                setInstructionNodes([`Error: ${(err as Error).message}`], '#e07070');
                releaseImport();
                return;
            }
        } else if (url && isSupportedExt(extractUrlPathname(url))) {
            setInstructionStatus('Please wait', 'Downloading archive...', 'small');
            const downloadController = new AbortController();
            const onOverlayAbort = () => downloadController.abort();
            if (signal.aborted) {
                downloadController.abort();
            } else {
                signal.addEventListener('abort', onOverlayAbort, { once: true });
            }
            let response: Response | null = null;
            const cancelResponse = () => {
                const target = response;
                response = null;
                cancelResponseBody(target);
            };
            try {
                response = await fetch(url, { signal: downloadController.signal });
                if (signal.aborted) {
                    cancelResponse();
                    if (!downloadController.signal.aborted) downloadController.abort();
                    return;
                }
                if (!response.ok) {
                    cancelResponse();
                    if (!downloadController.signal.aborted) downloadController.abort();
                    throw new Error('Download failed');
                }
                buffer = await readBoundedResponseBody(response);
                response = null;
                if (signal.aborted) return;
                filename = extractUrlPathname(url);
            } catch (err) {
                cancelResponse();
                if (!downloadController.signal.aborted) {
                    downloadController.abort();
                }
                if (signal.aborted) return;
                setInstructionNodes([`Could not download: ${(err as Error).message}`], '#e07070');
                releaseImport();
                return;
            } finally {
                signal.removeEventListener('abort', onOverlayAbort);
            }
        } else if (file && !file.name.includes('.')) {
            try {
                if (!(await hasZipMagicHeader(file))) {
                    if (!signal.aborted) showUnsupportedDrop();
                    return;
                }
                buffer = await readBoundedFile(file);
                if (signal.aborted) return;
                filename = file.name || 'archive.zip';
            } catch (err) {
                if (signal.aborted) return;
                setInstructionNodes([`Error: ${(err as Error).message}`], '#e07070');
                releaseImport();
                return;
            }
        } else {
            if (file || url) {
                showUnsupportedDrop();
            } else {
                releaseImport();
            }
            return;
        }

        try {
            await extractArchiveToIndexedDB({
                buffer,
                filename,
                game,
                signal,
                onProgress: (msg) => {
                    if (!signal.aborted) setInstructionStatus('Extracting...', msg);
                },
            });
            if (signal.aborted) return;
            setInstructionStatus('All set!', 'Reloading...');
            reloadTimer = setTimeout(() => {
                reloadTimer = null;
                if (!signal.aborted) win.location.reload();
            }, 500);
        } catch (err) {
            if (signal.aborted) return;
            setInstructionNodes([`Error: ${(err as Error).message}`], '#e07070');
            releaseImport();
        }
    };

    win.addEventListener(
        'drop',
        async (e) => {
            e.preventDefault();
            card.classList.remove('dragover');

            const url =
                parseDroppedUrl(e.dataTransfer?.getData('text/uri-list')) ??
                parseDroppedUrl(e.dataTransfer?.getData('text/plain'));
            const file = e.dataTransfer?.files[0];

            await processFile(file, url);
        },
        { signal },
    );

    if (instructionBox && filePicker) {
        instructionBox.addEventListener(
            'click',
            (e) => {
                // Prevent clicking the anchor tag or bubbling file input from re-opening the picker
                if (e.target !== filePicker && (e.target as HTMLElement).tagName.toLowerCase() !== 'a') {
                    filePicker.click();
                }
            },
            { signal },
        );
        filePicker.addEventListener(
            'change',
            async (e) => {
                const input = e.target as HTMLInputElement;
                const file = input.files?.[0];
                try {
                    if (file) {
                        await processFile(file, null);
                    }
                } finally {
                    if (!signal.aborted) input.value = '';
                }
            },
            { signal },
        );
    }

    return teardown;
};
