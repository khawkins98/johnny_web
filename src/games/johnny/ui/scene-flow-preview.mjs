import { DGDS_TICK_MS } from '../../../dgds/scripting/timing.ts';
import { __DEBUG__ } from '../../../dgds/hosts/browser-process.ts';
import { createJohnnyPreviewRuntime, createPreviewCanvas } from './preview-runtime.ts';
import { bandForPhase } from '../story-steps.mjs';

// Reuse the live island only when the preview represents the same day and band.
export const sceneFlowPreviewTitleState = ({ live, sequenceTools, script, gagTag, storyDay, band = null }) => {
    const currentGag = live?.data?.name === script && live?.data?.scenes?.[live.currentScene]?.tagId?.id === gagTag;
    const sameContext = band == null || (bandForPhase(live?.titleState?.tidePhase)?.id === band &&
        live?.titleState?.storyDay === storyDay);
    if (currentGag && sameContext && live.titleState) {
        // Preserve the live island's placement, but pin an explicit browsing
        // band so Live Local Clock cannot change the preview's selected sky.
        return band == null || live.titleState.band === band
            ? live.titleState : { ...live.titleState, band };
    }
    return sequenceTools?.preview?.(script, gagTag, { storyDay, band })?.titleState;
};

/** Run one child TTM animation in its own silent, offscreen DGDS runtime. */
export function mountSceneFlowPreview({ host, resolveEntry, sequenceTools, script, gagTag, slot, tag, route, storyDay, band = null, onError }) {
    const { canvas: background, context: mainContext } = createPreviewCanvas({ host, ariaHidden: true });
    const { canvas: heldFrame, context: heldContext } = createPreviewCanvas({ host, ariaHidden: true });
    const { canvas: foreground, context: foregroundContext } = createPreviewCanvas({ host, ariaHidden: true });
    const live = __DEBUG__.getState();
    const titleState = sceneFlowPreviewTitleState({ live, sequenceTools, script, gagTag, storyDay, band });
    const { runtime, presenter, routeStepper } = createJohnnyPreviewRuntime({
        resolveEntry,
        script,
        adsSceneTag: gagTag,
        titleState,
        backgroundContext: mainContext,
        foregroundContext,
        previewRoute: { slot, tag, route },
    });
    let frameId = null;
    let lastTime = 0;
    let carryMs = 0;
    let finished = false;
    // Skip already-visited route segments; their scene scripts prime shared TTM
    // resources, while the selected segment is the animation the visitor sees.
    const prefixLength = routeStepper?.routeLength ?? 1;
    for (let ticks = 0; (routeStepper?.index() ?? 0) < prefixLength - 1 && ticks < 12000; ticks++) {
        const result = runtime.tick(DGDS_TICK_MS);
        presenter.present(runtime.state, result.presentation);
        // Keep the last visible pose from the route before this segment. Many
        // child scenes draw only an accessory or effect; their actor pose came
        // from the immediately preceding TTM child.
        if (runtime.state.surface.bounds) {
            heldContext.clearRect(0, 0, 640, 480);
            heldContext.drawImage(foreground, 0, 0);
        }
        if (result.completed) break;
    }
    presenter.clear();
    let actorDrawn = false;
    const updateHeldPose = () => {
        if (actorDrawn || !route?.length || route.length < 2) return;
        const pixels = foregroundContext.getImageData(0, 0, 640, 480).data;
        let opaque = 0;
        for (let index = 3; index < pixels.length; index += 4) {
            if (pixels[index] && ++opaque > 400) {
                actorDrawn = true;
                heldFrame.style.visibility = 'hidden';
                break;
            }
        }
    };
    const frame = (now) => {
        if (!lastTime) lastTime = now;
        carryMs += Math.min(100, now - lastTime);
        lastTime = now;
        let ticks = 0;
        while (carryMs >= DGDS_TICK_MS && ticks < 5 && !finished) {
            carryMs -= DGDS_TICK_MS;
            ticks++;
            try {
                const result = runtime.tick(DGDS_TICK_MS);
                presenter.present(runtime.state, result.presentation);
                updateHeldPose();
                finished = result.completed;
            } catch {
                finished = true;
                onError?.();
            }
        }
        if (!finished) frameId = requestAnimationFrame(frame);
    };
    frameId = requestAnimationFrame(frame);
    return {
        destroy() {
            if (frameId !== null) cancelAnimationFrame(frameId);
            background.remove();
            heldFrame.remove();
            foreground.remove();
        },
    };
}
