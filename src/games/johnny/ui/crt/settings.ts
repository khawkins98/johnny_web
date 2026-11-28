import { setupCrtControls } from './controls.ts';
import { setupVgaControls, setupLottesControls } from './vga-controls.ts';
import {
    createCrtPresentation,
    type CrtModelName,
    type CrtPresentationController,
    type CrtPresentationSettings,
} from './presentation.ts';
import {
    presets,
    sanitizeSettings,
    readStored,
    writeStored,
    readPresets,
    type CrtSettings,
    type StorageLike,
} from './presets.ts';
import type { VgaSettings } from './vga-model.ts';
import type { LottesSettings } from './lottes.ts';

interface StoredCrtState {
    enabled?: boolean;
    model?: CrtModelName;
    settings?: Partial<Record<keyof CrtSettings, unknown>> | null;
    vga?: Partial<Record<keyof VgaSettings, unknown>> | null;
    lottes?: LottesSettings | null;
}

interface PictureChoice {
    id: string;
    name: string;
    off?: boolean;
    model?: CrtModelName;
    settings?: Partial<CrtSettings>;
}

const HELP_TEXT: Readonly<Record<CrtModelName, string>> = {
    creative: 'Tune the six effects and save named presets. Saving the same name updates it.',
    vga: 'Spatial RGB monitor approximation. Exposure controls highlight headroom; gamma and raster phase are assumptions. VGA tuning is remembered separately.',
    lottes: 'Timothy Lottes’ public-domain Libretro shader. Its upstream arcade-style mask, curvature and glow provide a distinct reference look.',
};

export function setupCrtSettings(
    container: HTMLElement,
    { onActiveChange }: { onActiveChange?: (active: boolean) => void } = {},
): CrtPresentationController {
    let storage: StorageLike | undefined;
    try {
        storage = window.localStorage;
    } catch {
        /* Session-only controls. */
    }
    const key = 'jc-crt-v1';
    const saved = readStored<StoredCrtState>(storage, key, {});
    const picture = document.createElement('section');
    picture.className = 'johnny-picture';
    const lookRow = document.createElement('div');
    lookRow.className = 'settings-row';
    const lookLabel = document.createElement('label');
    lookLabel.textContent = 'Picture look:';
    lookLabel.htmlFor = 'jc-crt-look';
    const look = document.createElement('select');
    look.id = 'jc-crt-look';
    lookRow.append(lookLabel, look);
    picture.append(lookRow);
    container.append(picture);
    const details = document.createElement('details');
    details.className = 'johnny-crt island-disclosure';
    const summary = document.createElement('summary');
    summary.textContent = 'Advanced CRT tuning';
    const label = document.createElement('label');
    const enabled = document.createElement('input');
    enabled.type = 'checkbox';
    enabled.id = 'jc-crt-enabled';
    enabled.checked = typeof saved?.enabled === 'boolean' ? saved.enabled : true;
    label.append(enabled, ' Enable CRT picture');
    const modelLabel = document.createElement('label');
    modelLabel.textContent = 'Picture model';
    const model = document.createElement('select');
    model.id = 'jc-crt-model';
    model.append(
        new Option('Creative CRT · Balanced & custom', 'creative'),
        new Option('VGA beam · experimental', 'vga'),
        new Option('CRT-Lottes · Libretro', 'lottes'),
    );
    model.value = saved?.model === 'vga' || saved?.model === 'lottes' ? saved.model : 'creative';
    modelLabel.append(model);
    const help = document.createElement('p');
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    const saveStatus = document.createElement('p');
    saveStatus.dataset.crtSaveStatus = '';
    saveStatus.setAttribute('role', 'status');
    saveStatus.hidden = true;
    const creativePanel = document.createElement('div');
    const vgaPanel = document.createElement('div');
    const lottesPanel = document.createElement('div');
    creativePanel.dataset.crtPanel = 'creative';
    vgaPanel.dataset.crtPanel = 'vga';
    lottesPanel.dataset.crtPanel = 'lottes';
    details.append(summary, label, modelLabel, help, creativePanel, vgaPanel, lottesPanel);
    container.append(details);
    let lastStatus = '';
    const presentation = createCrtPresentation({
        root: document.getElementById('root'),
        onActiveChange,
        onStatus: (text) => {
            if (text !== lastStatus) {
                status.textContent = text;
                status.hidden = text === 'CRT off.' || text === 'CRT enabled.';
                lastStatus = text;
            }
        },
    });
    const currentModel = (): CrtModelName =>
        model.value === 'vga' || model.value === 'lottes' ? model.value : 'creative';
    const show = (): void => {
        const activeModel = currentModel();
        creativePanel.hidden = activeModel !== 'creative';
        vgaPanel.hidden = activeModel !== 'vga';
        lottesPanel.hidden = activeModel !== 'lottes';
        help.textContent = HELP_TEXT[activeModel];
    };
    const settings = (): CrtPresentationSettings => {
        const activeModel = currentModel();
        return {
            ...(activeModel === 'vga'
                ? vga.getSettings()
                : activeModel === 'lottes'
                  ? lottes.getSettings()
                  : creative.getSettings()),
            model: activeModel,
        };
    };
    const update = (): void => {
        syncLook();
        show();
        presentation.update(enabled.checked, settings());
        const savedOk = writeStored(storage, key, {
            enabled: enabled.checked,
            model: currentModel(),
            settings: creative.getSettings(),
            vga: vga.getSettings(),
            lottes: lottes.getSettings(),
        });
        saveStatus.hidden = savedOk;
        saveStatus.textContent = savedOk ? '' : 'Changes could not be saved in this browser.';
    };
    const creative = setupCrtControls(creativePanel, update, {
        storage,
        initial: sanitizeSettings(saved?.settings ?? presets.balanced),
    });
    const vga = setupVgaControls(vgaPanel, update, { storageKey: 'jc-game-vga-v1', initial: saved?.vga });
    const lottes = setupLottesControls(lottesPanel, update, { initial: saved?.lottes ?? {} });
    picture.append(status, saveStatus);
    enabled.addEventListener('change', update);
    model.addEventListener('change', update);
    function choices(): PictureChoice[] {
        return [
            { id: 'original', name: 'Original picture', off: true },
            { id: 'subtle', name: 'Subtle CRT', settings: presets.subtle },
            { id: 'balanced', name: 'Balanced CRT', settings: presets.balanced },
            { id: 'soft', name: 'Soft CRT', settings: presets.soft },
            { id: 'vga', name: 'VGA beam', model: 'vga' },
            { id: 'lottes', name: 'CRT-Lottes', model: 'lottes' },
            ...readPresets(storage).map((p, i) => ({ id: `saved-${i}`, name: p.name, settings: p.settings })),
        ];
    }
    function currentChoice(options: readonly PictureChoice[]): PictureChoice | undefined {
        if (!enabled.checked) return options[0];
        if (model.value !== 'creative') return options.find((p) => p.model === model.value);
        const current = creative.getSettings();
        return options.find((p) => {
            if (!p.settings) return false;
            const normalized = sanitizeSettings(p.settings);
            return (Object.keys(normalized) as Array<keyof CrtSettings>).every((k) => current[k] === normalized[k]);
        });
    }
    function syncLook(): void {
        const options = choices();
        look.replaceChildren(...options.map((p) => new Option(p.name, p.id)));
        const customOption = new Option('Custom tuning', 'custom');
        customOption.disabled = true;
        look.append(customOption);
        look.value = currentChoice(options)?.id ?? 'custom';
    }
    function applyChoice(next: PictureChoice): string {
        enabled.checked = !next.off;
        if (!next.off) {
            model.value = next.model || 'creative';
            if (next.settings) creative.applySettings({ ...next.settings, bypass: false });
            else {
                const bypass = details.querySelector<HTMLInputElement>(
                    next.model === 'vga' ? '#vga-bypass' : '#lottes-bypass',
                );
                if (bypass) {
                    bypass.checked = false;
                    bypass.dispatchEvent(new Event('change'));
                }
            }
        }
        update();
        return next.name;
    }
    look.addEventListener('focus', syncLook);
    look.onchange = () => {
        const next = choices().find((p) => p.id === look.value);
        if (next) applyChoice(next);
    };
    // The shelf Picture action and physical dial share this selector's implementation.
    presentation.openPicture = () => {
        picture.scrollIntoView?.({ block: 'nearest' });
        look.focus();
    };
    presentation.cyclePreset = () => {
        const options = choices();
        const current = currentChoice(options);
        const index = current ? options.indexOf(current) : -1;
        const next = options[(index + 1) % options.length];
        return next ? applyChoice(next) : '';
    };
    syncLook();
    show();
    presentation.update(enabled.checked, settings());
    return presentation;
}
