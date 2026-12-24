import { DGDS_TICK_MS } from '../scripting/timing.ts';
import type { PreviewRouteStep, PreviewRouteStepContext, PreviewRouteStepper } from '../scripting/runtime.ts';

/** How long a chosen child that loops keeps playing, after its first pass, before the visit carries on. */
const CHOSEN_LOOP_TICKS = Math.ceil(8000 / DGDS_TICK_MS);

export interface ChildScenePreviewRoute {
    slot: number;
    tag: number;
    route?: readonly PreviewRouteStep[];
    continueAds?: boolean;
}

export interface PreviewRouteStepperController {
    readonly step: PreviewRouteStepper;
    readonly routeLength: number;
    readonly index: () => number;
}

/**
 * Steps through a child scene preview route (replaying prefix segments to prime
 * shared TTM resources, then running the target child scene) via DgdsRuntime's
 * injected `previewRouteStepper` hook.
 */
export const createPreviewRouteStepper = (config: ChildScenePreviewRoute): PreviewRouteStepperController => {
    const route = config.route?.length ? config.route : [{ slot: config.slot, tag: config.tag }];
    let index = 0;
    let armed = false;
    let available = false;
    let loopedTicks = 0;

    const step: PreviewRouteStepper = ({
        state,
        addSceneNode,
        runTtmController,
        isSceneFinished,
        hasSceneLooped,
        stopScene,
        clearStepper,
    }: PreviewRouteStepContext) => {
        const child = route[index];
        if (!child) return true;
        if (!armed) {
            const authoredAdd =
                config.continueAds && index === route.length - 1
                    ? state.data?.scenes[state.currentScene]?.script.find(
                          (op) => op.opcode === 0x2005 && op.params?.[0] === child.slot && op.params?.[1] === child.tag,
                      )
                    : null;
            available = addSceneNode(
                child.slot,
                child.tag,
                authoredAdd?.params?.[2] ?? 0,
                authoredAdd?.params?.[3] ?? 1,
            );
            armed = true;
        }
        if (!available) return true;
        runTtmController();
        state.continue = false;
        const last = index === route.length - 1;
        if (!isSceneFinished(child.slot, child.tag)) {
            // A looping child ends only when the ADS script stops it, and that script is not running yet.
            if (!hasSceneLooped(child.slot, child.tag)) return false;
            if (last) return Boolean(config.continueAds) && ++loopedTicks >= CHOSEN_LOOP_TICKS;
            stopScene(child.slot, child.tag);
        }
        if (last) {
            if (!config.continueAds) return true;
            clearStepper();
            return false;
        }
        index += 1;
        armed = false;
        return false;
    };

    return {
        step,
        routeLength: route.length,
        index: () => index,
    };
};
