export interface DebugPanelDragHandle {
    anchorToLeft: () => void;
    cancel: () => void;
    destroy: () => void;
}

export const attachDebugPanelDrag = (
    panel: HTMLElement,
    handle: HTMLElement,
    isDestroyed: () => boolean,
): DebugPanelDragHandle => {
    let isDragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let initialX = 0;
    let initialY = 0;

    const anchorToLeft = (): void => {
        if (panel.style.right === 'auto') return;
        const rect = panel.getBoundingClientRect();
        panel.style.left = `${Math.max(10, rect.left)}px`;
        panel.style.right = 'auto';
    };

    handle.addEventListener('mousedown', (e) => {
        if (isDestroyed()) return;
        isDragging = true;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        const rect = panel.getBoundingClientRect();
        initialX = rect.left;
        initialY = rect.top;

        // Disable transition during drag
        panel.style.transition = 'none';

        // Remove right constraint since we are positioning by left/top
        panel.style.right = 'auto';
        panel.style.left = `${initialX}px`;
        panel.style.top = `${initialY}px`;
    });

    const onMouseMove = (e: MouseEvent): void => {
        if (isDestroyed() || !isDragging) return;
        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;
        panel.style.left = `${initialX + dx}px`;
        panel.style.top = `${initialY + dy}px`;
    };

    const onMouseUp = (): void => {
        isDragging = false;
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);

    return {
        anchorToLeft,
        cancel() {
            isDragging = false;
        },
        destroy() {
            isDragging = false;
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);
        },
    };
};
