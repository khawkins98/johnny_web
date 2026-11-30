import { buildSpriteCanvas } from '../../../dgds/hosts/canvas-graphics.ts';
import type { BackgroundDecoratorState } from '../../../dgds/hosts/browser-frame-presenter.ts';
import type { ResourceProvider } from '../../../dgds/resource-provider.ts';
import type { LoadedBmpResource } from '../../../dgds/resources/bmp.ts';
import type { DgdsTitleState } from '../../../dgds/scripting/runtime.ts';
import type { StartTimeStorage } from '../start-time.ts';
import { resolveBrowserStorage, type HolidayThemePreference, type StorageAdapter } from '../state/preferences-store.ts';

export const HOLIDAY_SETTING_KEY = 'jc-holiday-theme';

interface HolidaySpec {
    readonly name: Exclude<HolidayThemePreference, 'calendar' | 'none'>;
    readonly label: string;
    readonly start?: number;
    readonly end?: number;
    readonly dates?: readonly number[];
    readonly sprite: number;
    readonly x: number;
    readonly y: number;
}

const HOLIDAYS: readonly HolidaySpec[] = Object.freeze([
    Object.freeze({
        name: 'st-patricks-day',
        label: "St Patrick's Day",
        start: 315,
        end: 317,
        sprite: 1,
        x: 333,
        y: 286,
    }),
    Object.freeze({ name: 'halloween', label: 'Halloween', start: 1029, end: 1031, sprite: 0, x: 410, y: 298 }),
    Object.freeze({ name: 'christmas', label: 'Christmas', start: 1223, end: 1225, sprite: 2, x: 404, y: 267 }),
    Object.freeze({
        name: 'new-year',
        label: 'New Year',
        dates: Object.freeze([1229, 1230, 1231, 101]),
        sprite: 3,
        x: 361,
        y: 155,
    }),
]);

export const HOLIDAY_THEME_OPTIONS = Object.freeze([
    Object.freeze({ value: 'calendar', label: 'Calendar' }),
    Object.freeze({ value: 'none', label: 'None' }),
    ...HOLIDAYS.map((holiday) => Object.freeze({ value: holiday.name, label: holiday.label })),
]);

export const holidayForDate = (date: Date = new Date()): HolidaySpec | null => {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
    const monthDay = (date.getMonth() + 1) * 100 + date.getDate();
    return (
        HOLIDAYS.find((holiday) =>
            holiday.dates
                ? holiday.dates.includes(monthDay)
                : holiday.start !== undefined &&
                  holiday.end !== undefined &&
                  monthDay >= holiday.start &&
                  monthDay <= holiday.end,
        ) || null
    );
};

export const createHolidayOverlay = ({
    resourceProvider,
    now = () => new Date(),
    storage,
}: {
    resourceProvider: ResourceProvider;
    now?: () => Date;
    storage?: StartTimeStorage | StorageAdapter | null;
}): ((state: BackgroundDecoratorState, mainContext: CanvasRenderingContext2D) => boolean) => {
    if (typeof resourceProvider?.resolve !== 'function') {
        throw new TypeError('Holiday overlay requires a resource provider');
    }
    const resolvedStorage = storage === undefined ? resolveBrowserStorage() : storage;

    let holidayResource: LoadedBmpResource | undefined;
    return (state, mainContext) => {
        let theme = 'calendar';
        try {
            theme = resolvedStorage?.getItem?.(HOLIDAY_SETTING_KEY) || theme;
        } catch {
            // Calendar mode remains available when storage is blocked.
        }
        const holiday =
            theme === 'calendar'
                ? holidayForDate(now())
                : theme === 'none'
                  ? null
                  : HOLIDAYS.find((candidate) => candidate.name === theme) || null;
        const titleState = state.titleState as (DgdsTitleState & { holidayAllowed?: boolean }) | null | undefined;
        const layoutId = titleState?.islandLayoutId ?? state.backgroundId;
        const layout = layoutId !== undefined ? state.game?.background?.layouts?.[layoutId] : undefined;
        if (!holiday || !layout || titleState?.island === false || titleState?.holidayAllowed === false) {
            return false;
        }

        holidayResource ||= resourceProvider.resolve('HOLIDAY.BMP') as LoadedBmpResource | undefined;
        const image = holidayResource?.images?.[holiday.sprite];
        const sprite = image && buildSpriteCanvas(image);
        if (!sprite) return false;

        // HOLIDAY x values are 1 px left of the binary's 30c6-relative 0x19b/0x14e/
        // 0x195/0x16a (FUN_1010_1e50); `layout.x - 288` adds that 1 back on the
        // binary's 289 base, and follows the fixed 17 layout.
        const islandOffsetX = layout.x - 288 + (titleState?.x || 0);
        const islandOffsetY = titleState?.y || 0;
        mainContext.drawImage(sprite, holiday.x + islandOffsetX, holiday.y + islandOffsetY);
        return true;
    };
};
