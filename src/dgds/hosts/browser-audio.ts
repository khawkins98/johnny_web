import { AudioOperationType } from '../scripting/audio-operation.ts';
import type { AudioOperation } from '../scripting/audio-operation.ts';
import type { TraceSink } from '../scripting/trace-event.ts';

interface BrowserAudioSourceLike {
    load?: (index: number, callback: () => void) => void;
    play?: () => void;
}

export interface BrowserAudioManagerLike {
    enabled?: boolean;
    context?: {
        state?: string;
        resume?: () => Promise<void> | void;
    } | null;
    getSoundFxSource?: () => BrowserAudioSourceLike | null | undefined;
}

const record = (
    trace: TraceSink | null | undefined,
    operation: AudioOperation,
    action: string,
    details: Record<string, unknown> = {},
) =>
    trace?.record('audio-sample', {
        tick: operation.tick,
        sceneIdx: operation.sceneIdx,
        tagId: operation.tagId,
        action,
        sample: operation.sample,
        ...details,
    });

/** Consume logical DGDS audio operations using a Web Audio manager. */
export const consumeBrowserAudio = (
    operations: readonly AudioOperation[],
    { audioManager, trace }: { audioManager?: BrowserAudioManagerLike | null; trace?: TraceSink | null } = {},
): void => {
    for (const operation of operations) {
        if (operation.type !== AudioOperationType.PLAY_SAMPLE) continue;

        if (!audioManager?.getSoundFxSource) {
            record(trace, operation, 'unavailable');
            continue;
        }
        if (audioManager.context?.state === 'suspended') {
            void Promise.resolve(audioManager.context.resume?.()).catch(() => {});
        }

        const sampleSource = audioManager.getSoundFxSource();
        if (!sampleSource?.load) {
            record(trace, operation, 'unavailable');
            continue;
        }
        sampleSource.load(operation.sample, () => {
            record(trace, operation, 'started', {
                enabled: audioManager.enabled !== false,
                contextState: audioManager.context?.state ?? null,
            });
            sampleSource.play?.();
        });
    }
};
