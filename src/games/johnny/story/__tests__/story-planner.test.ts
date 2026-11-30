import { describe, expect, it, vi } from 'vitest';
import { PickClass, SceneFlags, findScene, hasAll } from '../scene-catalogue.ts';
import {
    TIDE_PHASES,
    chooseDebugFinal,
    chooseEnding,
    createIslandState,
    createPlan,
    inTideWindow,
    isNightPhase,
    isStoryEligible,
    makeSelection,
    tidePhaseFor,
    timelinePhase,
    type StoryRandomSource,
} from '../story-planner.ts';

const scene = (script: string, tagId: number) => findScene(script, tagId)!;

const scriptedSource = (rules: Record<string, number | number[] | ((arg: number) => number)> = {}) => {
    const draws: Array<{ site: string; divisor?: number; mask?: number; weights?: readonly number[] }> = [];
    const counts = new Map<string, number>();
    const nextValue = (site: string, arg: number, fallback = 0): number => {
        const idx = counts.get(site) ?? 0;
        counts.set(site, idx + 1);
        const rule = rules[site];
        if (rule == null) return fallback;
        if (typeof rule === 'function') return rule(arg);
        return Array.isArray(rule) ? rule[Math.min(idx, rule.length - 1)]! : rule;
    };
    const source: StoryRandomSource = {
        modulo(divisor, site = '') {
            draws.push({ site, divisor });
            return nextValue(site, divisor, 0) % divisor;
        },
        bit(mask, site = '') {
            draws.push({ site, mask });
            return nextValue(site, mask, 0) & mask;
        },
        weightedBucket(weights, site = '') {
            draws.push({ site, weights });
            return nextValue(site, weights.length, site === 'director-repeat-count' ? 1 : 0);
        },
    };
    return { draws, source };
};

describe('story-planner', () => {
    it('computes clock phases, night phases, tide windows, eligibility, and timeline bands', () => {
        expect(TIDE_PHASES).toBe(16);
        expect(tidePhaseFor(new Date(2026, 6, 21, 9, 0), 900)).toBe(0);
        expect(tidePhaseFor(new Date(2026, 6, 21, 9, 29), 900)).toBe(0);
        expect(tidePhaseFor(new Date(2026, 6, 21, 9, 30), 900)).toBe(1);
        expect(tidePhaseFor(new Date(2026, 6, 21, 15, 0), 900)).toBe(12);
        expect(tidePhaseFor(new Date(2026, 6, 21, 17, 0), 900)).toBe(0); // 8-hour wrap
        expect(tidePhaseFor(new Date(2026, 6, 21, 0, 0), 2330)).toBe(1); // midnight wrap
        expect(tidePhaseFor(new Date(2026, 6, 21, 15, 0), 1500)).toBe(0);

        for (let p = 0; p < 12; p++) expect(isNightPhase(p)).toBe(false);
        for (let p = 12; p < 16; p++) expect(isNightPhase(p)).toBe(true);

        const nightScene = scene('BUILDING.ADS', 6); // [12, 16)
        expect(inTideWindow(nightScene, null)).toBe(true);
        expect(inTideWindow(nightScene, 11)).toBe(false);
        expect(inTideWindow(nightScene, 12)).toBe(true);
        expect(inTideWindow(nightScene, 15)).toBe(true);
        expect(inTideWindow(nightScene, 16)).toBe(false);

        expect(isStoryEligible(nightScene, 1, 6)).toBe(false);
        expect(isStoryEligible(nightScene, 1, 12)).toBe(true);
        expect(isStoryEligible(scene('MARY.ADS', 1), 5, 0)).toBe(true);
        expect(isStoryEligible(scene('MARY.ADS', 1), 4, 13)).toBe(false);

        expect(timelinePhase('early')).toBe(0);
        expect(timelinePhase('late')).toBe(8);
        expect(timelinePhase('night')).toBe(12);
        expect(() => timelinePhase('noon')).toThrow(RangeError);
    });

    it('executes deterministic draw sites, 300-unit budget, repeat clamping, <298 cap, and solo ending skip', () => {
        const onKeyframeGate = vi.fn();
        const { source, draws } = scriptedSource({
            'director-keyframe-gate': 1, // closed
            'director-final-scene': 0,
            'director-first-scene': 0,
            'director-intermediate-scene': 0,
            'director-repeat-count': 1,
        });
        const { ending, keyframe } = chooseEnding({
            storyDay: 1,
            tidePhase: 6,
            storyRandom: source,
            onKeyframeGate,
        });
        expect(onKeyframeGate).not.toHaveBeenCalled();
        expect(keyframe).toBeNull();
        expect(ending.classBits & PickClass.ENDING).toBeTruthy();

        const plan = createPlan({
            storyDay: 1,
            finalScene: scene('MISCGAG.ADS', 1),
            keyframe,
            date: new Date(2026, 6, 21, 12),
            startTime: 900,
            storyRandom: source,
            random: () => 0,
        });
        expect(plan.planned.length).toBeGreaterThan(1);
        expect(plan.planned.length).toBeLessThan(298);
        expect(plan.planned.at(-1)?.scene).toBe(scene('MISCGAG.ADS', 1));
        const sites = draws.map((d) => d.site);
        expect(sites).toContain('director-keyframe-gate');
        expect(sites).toContain('director-final-scene');
        expect(sites).toContain('director-first-scene');
        expect(sites).toContain('director-intermediate-scene');
        expect(sites).toContain('island-ocean');
        expect(sites).toContain('island-x');
        expect(sites).toContain('island-y');
        // MISCGAG#1 plan uses BUILDING#2? No, first/intermediate draw 0 picks ACTIVITY#8/BUILDING#1;
        // ACTIVITY#8 has forceLayout0 so verify island-tide on a batch without forceLayout0:
        const tideRng = scriptedSource();
        createIslandState(scene('MISCGAG.ADS', 1), 1, new Date(2026, 6, 21, 12), () => 0, tideRng.source);
        expect(tideRng.draws.map((d) => d.site)).toEqual(['island-ocean', 'island-tide', 'island-x', 'island-y']);

        // Solo ending skips FIRST and INTERMEDIATE draws.
        const soloRng = scriptedSource({ 'director-final-scene': 0 });
        const soloPlan = createPlan({
            storyDay: 1,
            finalScene: scene('ACTIVITY.ADS', 11),
            date: new Date(2026, 6, 21, 12),
            storyRandom: soloRng.source,
            random: () => 0,
        });
        expect(soloPlan.planned).toHaveLength(1);
        expect(soloRng.draws.some((d) => d.site === 'director-first-scene')).toBe(false);
        expect(soloRng.draws.some((d) => d.site === 'director-intermediate-scene')).toBe(false);

        // Clamps repeatCount when width * reps > budget (POSE width=5):
        // With BUILDING#4 (105) + anchor BUILDING#3 (60), remaining budget is 135.
        // After the 14 POSE records sit STAND#15 (w=10), STAND#16 (w=10), VISITOR#1 (w=15) -> 35 weight.
        // So divisor - 36 lands on the 14th POSE at every step down to budget=15, where reps=6 (30>15) clamps to 3.
        const clampRng = scriptedSource({
            'director-intermediate-scene': (divisor) => Math.max(0, divisor - 36),
            'director-repeat-count': 6,
        });
        const clampedPlan = createPlan({
            storyDay: 1,
            finalScene: scene('BUILDING.ADS', 4), // width 105
            anchorScene: scene('BUILDING.ADS', 3), // width 60 -> remaining budget = 135
            date: new Date(2026, 6, 21, 12),
            storyRandom: clampRng.source,
            random: () => 0,
        });
        const totalWidth = clampedPlan.planned.reduce((sum, entry) => sum + entry.scene.width, 0);
        expect(totalWidth).toBe(300);
        expect(clampedPlan.planned.length).toBeLessThanOrEqual(298);
    });

    it('works with Math.random fallback (no StoryRandomSource) and triggers onKeyframeGate only when gate opens', () => {
        const onGateClosed = vi.fn();
        const closed = chooseEnding({
            storyDay: 3,
            tidePhase: 6,
            random: () => 0.5, // >= 0.1 -> gate closed
            storyRandom: null,
            onKeyframeGate: onGateClosed,
        });
        expect(onGateClosed).not.toHaveBeenCalled();
        expect(closed.keyframe).toBeNull();

        const onGateOpen = vi.fn();
        const open = chooseEnding({
            storyDay: 3, // SUZY#1 (FINAL | FIRST)
            tidePhase: 6,
            random: () => 0, // < 0.1 -> gate opens
            storyRandom: null,
            onKeyframeGate: onGateOpen,
        });
        expect(onGateOpen).toHaveBeenCalledTimes(1);
        expect(open.ending).toBe(scene('SUZY.ADS', 1));

        // Even when keyframe equals lastEnding and is refused, onKeyframeGate already fired.
        const onGateRefused = vi.fn();
        const refused = chooseEnding({
            storyDay: 3,
            tidePhase: 6,
            random: () => 0,
            storyRandom: null,
            lastEnding: scene('SUZY.ADS', 1),
            onKeyframeGate: onGateRefused,
        });
        expect(onGateRefused).toHaveBeenCalledTimes(1);
        expect(refused.ending).not.toBe(scene('SUZY.ADS', 1));
    });

    it('enforces anti-repeat, keyframe first/insert coins, and solo-ending refusal while keyframe pending', () => {
        // Pending intermediate keyframe on day 2 refuses solo ending and picks 50% first slot vs 5% insert vs drop.
        const { source: firstSource } = scriptedSource({
            'director-keyframe-gate': 0,
            'director-keyframe-first': 1, // 50% hit
            'director-final-scene': 0,
        });
        const day2 = chooseEnding({ storyDay: 2, tidePhase: 6, storyRandom: firstSource });
        expect(day2.keyframe).toBe(scene('JOHNNY.ADS', 2));
        expect(day2.ending.classBits & PickClass.FIRST).toBe(0);

        const placedFirst = createPlan({
            storyDay: 2,
            finalScene: day2.ending,
            keyframe: day2.keyframe,
            date: new Date(2026, 6, 21, 12),
            storyRandom: firstSource,
            random: () => 0,
        });
        expect(placedFirst.planned[0]?.scene).toBe(day2.keyframe);

        const { source: insertSource } = scriptedSource({
            'director-keyframe-first': 0,
            'director-keyframe-insert': [0, 1],
        });
        const inserted = createPlan({
            storyDay: 2,
            finalScene: day2.ending,
            keyframe: day2.keyframe,
            date: new Date(2026, 6, 21, 12),
            storyRandom: insertSource,
            random: () => 0,
        });
        expect(inserted.planned.slice(1, -1).some((entry) => entry.scene === day2.keyframe)).toBe(true);

        const { source: dropSource } = scriptedSource({
            'director-keyframe-first': 0,
            'director-keyframe-insert': 0,
        });
        const dropped = createPlan({
            storyDay: 2,
            finalScene: day2.ending,
            keyframe: day2.keyframe,
            date: new Date(2026, 6, 21, 12),
            storyRandom: dropSource,
            random: () => 0,
        });
        expect(dropped.planned.some((entry) => entry.scene === day2.keyframe)).toBe(false);

        // lastKeyframe refusal on keyframe gate.
        const { source: repeatKeyframeSource } = scriptedSource({ 'director-keyframe-gate': 0 });
        const skipped = chooseEnding({
            storyDay: 2,
            tidePhase: 6,
            storyRandom: repeatKeyframeSource,
            lastKeyframe: scene('JOHNNY.ADS', 2),
        });
        expect(skipped.keyframe).toBeNull();
    });

    it('builds island states, selections, poses, walks, raft counts, and debug finals accurately', () => {
        const now = new Date(2026, 6, 21, 12);
        const offIsland = createIslandState(scene('SUZY.ADS', 1), 1, now, () => 0);
        expect(offIsland).toMatchObject({ island: false, x: 0, y: 0, oceanIndex: 0 });
        const offSel = makeSelection({
            selected: scene('SUZY.ADS', 1),
            islandState: offIsland,
            index: 0,
            total: 1,
            wipe: 3,
        });
        expect(offSel.titleState.sceneOffset).toEqual({ x: 0, y: 0 });
        expect(offSel.sequenceEnd).toBe(true);
        expect(offSel.transition).toBe(3);

        const mary1 = scene('MARY.ADS', 1); // forceNight & wavesOff & forceLayout0
        const nightState = createIslandState(mary1, 6, now, () => 0.99, null, {
            forceHighTide: true,
            forceNight: true,
            wavesOff: true,
        });
        expect(nightState).toMatchObject({ lowTide: false, night: true, oceanIndex: 0, waves: false, raft: 5 });

        // Raft progression across days 1..6 and NORAFT
        expect(createIslandState(scene('ACTIVITY.ADS', 1), 1, now, () => 0).raft).toBe(1);
        expect(createIslandState(scene('ACTIVITY.ADS', 1), 2, now, () => 0).raft).toBe(1);
        expect(createIslandState(scene('ACTIVITY.ADS', 1), 3, now, () => 0).raft).toBe(2);
        expect(createIslandState(scene('ACTIVITY.ADS', 1), 5, now, () => 0).raft).toBe(4);
        expect(createIslandState(scene('ACTIVITY.ADS', 1), 6, now, () => 0).raft).toBe(5);
        expect(createIslandState(scene('MARY.ADS', 5), 8, now, () => 0).raft).toBe(0);

        // LEFT_ISLAND sceneOffset & POSE & walk specs
        const leftIsland = scene('FISHING.ADS', 4);
        const pose = findScene('POSE', 1)!;
        const stand = scene('STAND.ADS', 1);
        const islandBase = createIslandState(leftIsland, 1, now, () => 0, null, { layoutBits: 1 });
        const leftSel = makeSelection({
            selected: leftIsland,
            walkFrom: stand,
            islandState: islandBase,
            index: 1,
            total: 2,
            wipe: 4,
        });
        expect(leftSel.titleState.sceneOffset).toEqual({ x: islandBase.x + 1 + 272, y: islandBase.y });
        expect(leftSel.walk).toEqual({
            fromSpot: stand.endSpot,
            fromHeading: stand.endHeading,
            toSpot: leftIsland.startSpot,
            toHeading: leftIsland.startHeading,
        });
        expect(leftSel.sequenceEnd).toBe(true);
        expect(leftSel.transition).toBe(4);

        const poseSel = makeSelection({
            selected: pose,
            walkFrom: null,
            islandState: islandBase,
            index: 0,
            total: 2,
            wipe: 4,
        });
        expect(poseSel.pose).toEqual({ spot: pose.startSpot, heading: pose.startHeading });
        expect(poseSel.walk).toBeNull();
        expect(poseSel.sequenceEnd).toBe(false);
        expect(poseSel.transition).toBeNull();
        expect(hasAll(pose.flags, SceneFlags.POSE)).toBe(true);

        // chooseDebugFinal respects phase & layout compatibility
        const debugFinal = chooseDebugFinal(scene('FISHING.ADS', 5), 12, () => 0);
        expect(debugFinal.classBits & (PickClass.ENDING | PickClass.FIRST)).toBe(PickClass.ENDING);
        expect(debugFinal.tideMin).toBeLessThanOrEqual(12);
        expect(debugFinal.tideMax).toBeGreaterThan(12);
    });
});
