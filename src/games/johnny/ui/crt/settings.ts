import { getSharedPreferencesStore, type PreferencesStore } from '../../state/preferences-store.ts';
import { createOption, ownerDoc } from '../dom-context.ts';
import { setupCrtControls } from './controls.ts';
import { setupVgaControls, setupLottesControls } from './vga-controls.ts';
import {
    createCrtPresentation,
    type CrtModelName,
    type CrtPresentationController,
    type CrtPresentationSettings,
} from './presentation.ts';
import { presets, sanitizeSettings, type CrtSettings } from './presets.ts';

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
    {
        onActiveChange,
        preferences,
    }: { onActiveChange?: (active: boolean) => void; preferences?: PreferencesStore } = {},
): CrtPresentationController {
    const doc = ownerDoc(container);
    const prefs = preferences ?? getSharedPreferencesStore();
    const saved = prefs.get('jc-crt-v1');
    const picture = doc.createElement('section');
    picture.className = 'johnny-picture';
    const lookRow = doc.createElement('div');
    lookRow.className = 'settings-row';
    const lookLabel = doc.createElement('label');
    lookLabel.textContent = 'Picture look:';
    lookLabel.htmlFor = 'jc-crt-look';
    const look = doc.createElement('select');
    look.id = 'jc-crt-look';
    lookRow.append(lookLabel, look);
    picture.append(lookRow);
    container.append(picture);
    const details = doc.createElement('details');
    details.className = 'johnny-crt island-disclosure';
    const summary = doc.createElement('summary');
    summary.textContent = 'Advanced CRT tuning';
    const label = doc.createElement('label');
    const enabled = doc.createElement('input');
    enabled.type = 'checkbox';
    enabled.id = 'jc-crt-enabled';
    enabled.checked = typeof saved?.enabled === 'boolean' ? saved.enabled : true;
    label.append(enabled, ' Enable CRT picture');
    const modelLabel = doc.createElement('label');
    modelLabel.textContent = 'Picture model';
    const model = doc.createElement('select');
    model.id = 'jc-crt-model';
    model.append(
        createOption(doc, 'Creative CRT · Balanced & custom', 'creative'),
        createOption(doc, 'VGA beam · experimental', 'vga'),
        createOption(doc, 'CRT-Lottes · Libretro', 'lottes'),
    );
    model.value = saved?.model === 'vga' || saved?.model === 'lottes' ? saved.model : 'creative';
    modelLabel.append(model);
    const help = doc.createElement('p');
    const status = doc.createElement('p');
    status.setAttribute('role', 'status');
    const saveStatus = doc.createElement('p');
    saveStatus.dataset.crtSaveStatus = '';
    saveStatus.setAttribute('role', 'status');
    saveStatus.hidden = true;
    const creativePanel = doc.createElement('div');
    const vgaPanel = doc.createElement('div');
    const lottesPanel = doc.createElement('div');
    creativePanel.dataset.crtPanel = 'creative';
    vgaPanel.dataset.crtPanel = 'vga';
    lottesPanel.dataset.crtPanel = 'lottes';
    details.append(summary, label, modelLabel, help, creativePanel, vgaPanel, lottesPanel);
    container.append(details);
    let lastStatus = '';
    const presentation = createCrtPresentation({
        root: doc.getElementById('root'),
        doc,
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
        const savedOk = prefs.set('jc-crt-v1', {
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
        preferences: prefs,
        initial: sanitizeSettings(saved?.settings ?? presets.balanced),
        onPresetsChange: syncLook,
    });
    const vga = setupVgaControls(vgaPanel, update, {
        preferences: prefs,
        storageKey: 'jc-game-vga-v1',
        initial: saved?.vga,
    });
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
            ...prefs.get('jc-crt-presets-v1').map((p, i) => ({ id: `saved-${i}`, name: p.name, settings: p.settings })),
        ];
    }
    let pickedId = '';
    function currentChoice(options: readonly PictureChoice[]): PictureChoice | undefined {
        if (!enabled.checked) return options[0];
        if (model.value !== 'creative') return options.find((p) => p.model === model.value);
        const current = creative.getSettings();
        const matching = options.filter((p) => {
            if (!p.settings) return false;
            const normalized = sanitizeSettings(p.settings);
            return (Object.keys(normalized) as Array<keyof CrtSettings>).every((k) => current[k] === normalized[k]);
        });
        // Two choices can hold the same settings; stay on the one that was picked.
        return matching.find((p) => p.id === pickedId) ?? matching[0];
    }
    const presetListeners = new Set<(name: string) => void>();
    let lastPresetName = '';
    const getPresetName = (): string => currentChoice(choices())?.name ?? 'Custom tuning';
    function syncLook(): void {
        const options = choices();
        look.replaceChildren(...options.map((p) => createOption(doc, p.name, p.id)));
        const customOption = createOption(doc, 'Custom tuning', 'custom');
        customOption.disabled = true;
        look.append(customOption);
        look.value = currentChoice(options)?.id ?? 'custom';
        const resolvedName = getPresetName();
        if (resolvedName !== lastPresetName) {
            lastPresetName = resolvedName;
            for (const listener of presetListeners) listener(resolvedName);
        }
    }
    function applyChoice(next: PictureChoice): string {
        pickedId = next.id;
        enabled.checked = !next.off;
        if (!next.off) {
            model.value = next.model || 'creative';
            if (next.settings) creative.applySettings({ ...next.settings, bypass: false });
            else if (next.model === 'vga') vga.setBypass(false);
            else if (next.model === 'lottes') lottes.setBypass(false);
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
    presentation.getPresetName = getPresetName;
    presentation.subscribePresetChange = (listener) => {
        presetListeners.add(listener);
        return () => {
            presetListeners.delete(listener);
        };
    };
    const disposePresentation = presentation.dispose;
    presentation.dispose = () => {
        presetListeners.clear();
        disposePresentation();
    };
    syncLook();
    show();
    presentation.update(enabled.checked, settings());
    return presentation;
}
