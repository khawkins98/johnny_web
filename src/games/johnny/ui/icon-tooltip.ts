export const labelIconShortcut = (button: HTMLElement, label: string, shortcut: string): void => {
    button.dataset.tooltip = label;
    button.dataset.shortcut = shortcut;
    button.setAttribute('aria-label', `Open ${label} (shortcut ${shortcut})`);
    button.setAttribute('aria-keyshortcuts', shortcut);
};
