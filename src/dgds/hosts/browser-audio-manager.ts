/**
 * Web Audio API manager for DGDS game audio.
 */
import { browserLogger } from './browser-logger.ts';

interface AudioSampleCatalog {
    readonly archive: string;
    readonly sampleOffsets: readonly number[];
}

interface AudioGainNodeLike {
    gain: { setValueAtTime: (value: number, startTime: number) => void };
    connect: (destination: unknown) => void;
}

interface AudioFilterNodeLike {
    type: string;
    connect: (destination: unknown) => void;
}

export interface AudioBufferSourceLike {
    buffer: AudioBuffer | null;
    onended: (() => void) | null;
    start: () => void;
    stop: () => void;
    connect: (destination: unknown) => void;
}

export interface AudioContextLike {
    readonly currentTime: number;
    readonly state?: string;
    readonly destination: unknown;
    createGain: () => AudioGainNodeLike;
    createBiquadFilter: () => AudioFilterNodeLike;
    createBufferSource?: () => AudioBufferSourceLike;
    decodeAudioData?: (
        audioData: ArrayBuffer,
        successCallback: (decodedData: AudioBuffer) => void,
        errorCallback?: (error: unknown) => void,
    ) => Promise<AudioBuffer> | void;
    suspend?: () => Promise<void> | void;
    resume?: () => Promise<void> | void;
    close?: () => Promise<void> | void;
}

interface BrowserAudioManagerConfig {
    sampleCatalog: AudioSampleCatalog;
    soundFxVolume?: number;
    enabled?: boolean;
    archiveBuffer?: ArrayBuffer | null;
    baseUrl?: string;
    context?: AudioContextLike;
}

interface SoundFxSource {
    volume: number;
    isPlaying: boolean;
    currentIndex: number;
    bufferSource: AudioBufferSourceLike | null;
    gainNode: AudioGainNodeLike;
    lowPassFilter: AudioFilterNodeLike;
    play: () => void;
    stop: () => void;
    load: (index: number, callback?: () => void) => void;
    connect: (targetBufferSource?: AudioBufferSourceLike | null) => void;
}

export interface BrowserAudioManager {
    readonly context: AudioContextLike;
    enabled: boolean;
    getSoundFxSource: () => SoundFxSource;
    setEnabled: (enabled: boolean) => void;
    setPaused: (paused: boolean) => Promise<void> | void;
    stopAll: () => void;
    dispose?: () => Promise<void> | void;
}

const createAudioContext = (): AudioContextLike => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
        throw new Error('Web Audio API is not available in this browser');
    }
    return new AudioCtx() as unknown as AudioContextLike;
};

const normalizeBaseUrl = (baseUrl: string): string => (baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);

const getSoundFxSource = (
    config: BrowserAudioManagerConfig,
    context: AudioContextLike,
    output: AudioGainNodeLike,
    samplesSourceCache: Map<string, AudioBuffer>,
    baseUrl: string,
    isDisposed: () => boolean,
): SoundFxSource => {
    const { archive, sampleOffsets } = config.sampleCatalog;
    const source: SoundFxSource = {
        volume: config.soundFxVolume ?? 1,
        isPlaying: false,
        currentIndex: -1,
        bufferSource: null,
        gainNode: context.createGain(),
        lowPassFilter: context.createBiquadFilter(),
        play: () => {
            if (isDisposed()) return;
            source.isPlaying = true;
            source.bufferSource?.start();
        },
        stop: () => {
            const activeSource = source.bufferSource;
            source.bufferSource = null;
            source.currentIndex = -1;
            source.isPlaying = false;
            try {
                if (activeSource) {
                    activeSource.stop();
                }
            } catch (error) {
                browserLogger.debug(error);
            }
        },
        load: (index: number, callback?: () => void) => {
            if (isDisposed()) return;
            const sampleOffset = sampleOffsets[index];
            if (
                !Number.isInteger(index) ||
                index < 0 ||
                index >= sampleOffsets.length ||
                (source.currentIndex === index && source.isPlaying) ||
                sampleOffset === undefined ||
                sampleOffset === -1
            ) {
                return;
            }
            if (!context.createBufferSource || !context.decodeAudioData) return;
            if (source.isPlaying) {
                source.stop();
            }
            source.currentIndex = index;
            const bufferSource = context.createBufferSource();
            source.bufferSource = bufferSource;
            bufferSource.onended = () => {
                if (source.bufferSource === bufferSource) {
                    source.isPlaying = false;
                }
            };

            const cacheKey = `${archive}:${index}`;
            const cached = samplesSourceCache.get(cacheKey);
            if (cached) {
                bufferSource.buffer = cached;
                source.connect(bufferSource);
                callback?.();
            } else {
                const loadFromBuffer = (fileBuffer: ArrayBuffer) => {
                    if (isDisposed() || source.bufferSource !== bufferSource) return;
                    if (sampleOffset < 0 || sampleOffset + 8 > fileBuffer.byteLength) {
                        browserLogger.error(
                            new RangeError(
                                `Audio sample ${index} offset ${sampleOffset} is outside buffer bounds (${fileBuffer.byteLength})`,
                            ),
                        );
                        return;
                    }
                    const data = new DataView(fileBuffer);
                    const chunkSize = data.getInt32(sampleOffset + 4, true);
                    const size = chunkSize + 8;
                    if (chunkSize < 0 || sampleOffset + size > fileBuffer.byteLength) {
                        browserLogger.error(
                            new RangeError(
                                `Audio sample ${index} size ${size} at offset ${sampleOffset} is outside buffer bounds (${fileBuffer.byteLength})`,
                            ),
                        );
                        return;
                    }
                    const buffer = data.buffer.slice(sampleOffset, sampleOffset + size);

                    try {
                        const result = context.decodeAudioData?.(
                            buffer,
                            (decodeBuffer) => {
                                if (isDisposed()) return;
                                if (!samplesSourceCache.has(cacheKey)) {
                                    samplesSourceCache.set(cacheKey, decodeBuffer);
                                }
                                if (source.bufferSource !== bufferSource) return;
                                if (!bufferSource.buffer) {
                                    bufferSource.buffer = decodeBuffer;
                                    source.connect(bufferSource);
                                    callback?.();
                                }
                            },
                            (err) => {
                                if (!isDisposed()) browserLogger.error(err);
                            },
                        );
                        void Promise.resolve(result).catch((err) => {
                            if (!isDisposed()) browserLogger.error(err);
                        });
                    } catch (err) {
                        if (!isDisposed()) browserLogger.error(err);
                    }
                };

                if (config.archiveBuffer) {
                    loadFromBuffer(config.archiveBuffer);
                } else {
                    fetch(`${normalizeBaseUrl(baseUrl)}data/${archive}`)
                        .then((response) => response.arrayBuffer())
                        .then(loadFromBuffer)
                        .catch((err) => {
                            if (!isDisposed()) browserLogger.error(err);
                        });
                }
            }
        },
        connect: (targetBufferSource: AudioBufferSourceLike | null = source.bufferSource) => {
            targetBufferSource?.connect(source.gainNode);
            source.gainNode.gain.setValueAtTime(source.volume, context.currentTime + 1);
            source.gainNode.connect(source.lowPassFilter);
            source.lowPassFilter.connect(output);
        },
    };
    source.lowPassFilter.type = 'allpass';
    return source;
};

export const createAudioManager = (config: BrowserAudioManagerConfig): BrowserAudioManager => {
    if (!config?.sampleCatalog?.archive || !Array.isArray(config.sampleCatalog.sampleOffsets)) {
        throw new TypeError('Audio manager requires a game sampleCatalog');
    }
    const samplesSourceCache = new Map<string, AudioBuffer>();
    const baseUrl = config.baseUrl ?? import.meta.env?.BASE_URL ?? '/';
    const ownsContext = !config.context;
    let disposed = false;
    const context = config.context || createAudioContext();
    const masterGain = context.createGain();
    masterGain.connect(context.destination);
    const sfxSource = getSoundFxSource(config, context, masterGain, samplesSourceCache, baseUrl, () => disposed);
    const manager: BrowserAudioManager = {
        context,
        getSoundFxSource: () => sfxSource,
        enabled: config.enabled !== false,
        setEnabled(enabled: boolean) {
            manager.enabled = Boolean(enabled);
            masterGain.gain.setValueAtTime(manager.enabled ? 1 : 0, context.currentTime);
        },
        setPaused(paused: boolean) {
            if (disposed) return;
            return paused ? context.suspend?.() : context.resume?.();
        },
        stopAll() {
            sfxSource.stop();
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            sfxSource.stop();
            samplesSourceCache.clear();
            if (ownsContext) {
                return Promise.resolve(context.close?.()).catch((err) => {
                    browserLogger.debug(err);
                });
            }
            return undefined;
        },
    };
    manager.setEnabled(manager.enabled);
    return manager;
};
