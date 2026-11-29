// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCrt } from '../renderer.ts';
import { createShaderRenderer } from '../shader-renderer.ts';

interface MockWebGLOptions {
    failCreateShaderAt?: number;
    failCompileAt?: number;
    compileLog?: string | null;
    failCreateProgram?: boolean;
    failLink?: boolean;
    linkLog?: string | null;
    failCreateBuffer?: boolean;
    failCreateTexture?: boolean;
    maxRenderbufferSize?: number;
    maxViewportDims?: [number, number] | null;
    contextLost?: boolean;
}

function createMockWebGL(options: MockWebGLOptions = {}) {
    let shaderCount = 0;
    const deleted: Array<{ kind: string; item: unknown }> = [];
    const loseContext = vi.fn();
    let lost = options.contextLost ?? false;

    const gl = {
        VERTEX_SHADER: 0x8b31,
        FRAGMENT_SHADER: 0x8b30,
        COMPILE_STATUS: 0x8b81,
        LINK_STATUS: 0x8b82,
        ARRAY_BUFFER: 0x8892,
        STATIC_DRAW: 0x88e4,
        FLOAT: 0x1406,
        TEXTURE_2D: 0x0de1,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        LINEAR: 0x2601,
        NEAREST: 0x2600,
        CLAMP_TO_EDGE: 0x812f,
        RGBA: 0x1908,
        UNSIGNED_BYTE: 0x1401,
        TRIANGLE_STRIP: 0x0005,
        MAX_RENDERBUFFER_SIZE: 0x84e8,
        MAX_VIEWPORT_DIMS: 0x0d3a,

        createShader: vi.fn((type: number) => {
            shaderCount += 1;
            if (options.failCreateShaderAt === shaderCount) return null;
            return { kind: 'shader', index: shaderCount, type };
        }),
        shaderSource: vi.fn(),
        compileShader: vi.fn(),
        getShaderParameter: vi.fn((shader: { index: number }) => options.failCompileAt !== shader.index),
        getShaderInfoLog: vi.fn(() => (options.compileLog === undefined ? 'bad shader' : options.compileLog)),
        deleteShader: vi.fn((item: unknown) => {
            deleted.push({ kind: 'shader', item });
        }),

        createProgram: vi.fn(() => (options.failCreateProgram ? null : { kind: 'program' })),
        attachShader: vi.fn(),
        linkProgram: vi.fn(),
        getProgramParameter: vi.fn(() => !options.failLink),
        getProgramInfoLog: vi.fn(() => (options.linkLog === undefined ? 'bad link' : options.linkLog)),
        deleteProgram: vi.fn((item: unknown) => {
            deleted.push({ kind: 'program', item });
        }),
        useProgram: vi.fn(),

        createBuffer: vi.fn(() => (options.failCreateBuffer ? null : { kind: 'buffer' })),
        bindBuffer: vi.fn(),
        bufferData: vi.fn(),
        deleteBuffer: vi.fn((item: unknown) => {
            deleted.push({ kind: 'buffer', item });
        }),

        getAttribLocation: vi.fn(() => 0),
        enableVertexAttribArray: vi.fn(),
        vertexAttribPointer: vi.fn(),

        createTexture: vi.fn(() => (options.failCreateTexture ? null : { kind: 'texture' })),
        bindTexture: vi.fn(),
        texParameteri: vi.fn(),
        texImage2D: vi.fn(),
        texSubImage2D: vi.fn(),
        deleteTexture: vi.fn((item: unknown) => {
            deleted.push({ kind: 'texture', item });
        }),

        getUniformLocation: vi.fn((_program: unknown, name: string) => ({ uniform: name })),
        uniform1i: vi.fn(),
        uniform1f: vi.fn(),
        uniform2f: vi.fn(),
        uniform2fv: vi.fn(),
        uniform4f: vi.fn(),

        getParameter: vi.fn((pname: number) => {
            if (pname === 0x84e8) return options.maxRenderbufferSize ?? 4096;
            if (pname === 0x0d3a) {
                return options.maxViewportDims === undefined ? [4096, 4096] : options.maxViewportDims;
            }
            return null;
        }),
        viewport: vi.fn(),
        drawArrays: vi.fn(),
        isContextLost: vi.fn(() => lost),
        getExtension: vi.fn((name: string) => (name === 'WEBGL_lose_context' ? { loseContext } : null)),
    };

    return {
        gl,
        deleted,
        loseContext,
        setLost: (next: boolean) => {
            lost = next;
        },
    };
}

function attachMockCanvas(gl: unknown) {
    const canvas = document.createElement('canvas');
    const getContext = vi.fn(() => gl);
    canvas.getContext = getContext as unknown as HTMLCanvasElement['getContext'];
    return { canvas, getContext };
}

describe('createCrt', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('throws WebGL unavailable when canvas.getContext returns null', () => {
        const { canvas, getContext } = attachMockCanvas(null);
        expect(() => createCrt(canvas, vi.fn())).toThrow('WebGL unavailable');
        expect(getContext).toHaveBeenCalledWith('webgl', {
            alpha: false,
            antialias: false,
            preserveDrawingBuffer: true,
        });
    });

    it('cleans up shaders/program/buffers in reverse order and calls loseContext on failures', () => {
        {
            const mock = createMockWebGL({ failCompileAt: 2, compileLog: null });
            const { canvas } = attachMockCanvas(mock.gl);
            expect(() => createCrt(canvas, vi.fn())).toThrow('Shader compile failed');
            expect(mock.deleted.map((d) => (d.item as { index?: number }).index)).toEqual([2, 1]);
            expect(mock.loseContext).toHaveBeenCalledTimes(1);
        }

        {
            const mock = createMockWebGL({ failLink: true, linkLog: 'link error' });
            const { canvas } = attachMockCanvas(mock.gl);
            expect(() => createCrt(canvas, vi.fn())).toThrow('link error');
            expect(mock.deleted.map((d) => d.kind)).toEqual(['program', 'shader', 'shader']);
            expect(mock.loseContext).toHaveBeenCalledTimes(1);
        }

        {
            const mock = createMockWebGL({ failLink: true, linkLog: null });
            const { canvas } = attachMockCanvas(mock.gl);
            expect(() => createCrt(canvas, vi.fn())).toThrow('Program link failed');
        }

        {
            const mock = createMockWebGL({ failCreateTexture: true });
            const { canvas } = attachMockCanvas(mock.gl);
            expect(() => createCrt(canvas, vi.fn())).toThrow('WebGL resource allocation failed');
            expect(mock.deleted.map((d) => d.kind)).toEqual(['buffer', 'program', 'shader', 'shader']);
            expect(mock.loseContext).toHaveBeenCalledTimes(1);
        }
    });

    it('preserves hardware maxOutputSize for createCrt and falls back to 4096 when GL parameters are zero or null', () => {
        const bounded = createMockWebGL({ maxRenderbufferSize: 2048, maxViewportDims: [4096, 1536] });
        const { canvas: c1 } = attachMockCanvas(bounded.gl);
        expect(createCrt(c1, vi.fn()).maxOutputSize).toBe(1536);

        const fallback = createMockWebGL({ maxRenderbufferSize: 0, maxViewportDims: null });
        const { canvas: c2 } = attachMockCanvas(fallback.gl);
        expect(createCrt(c2, vi.fn()).maxOutputSize).toBe(4096);

        const highRes = createMockWebGL({ maxRenderbufferSize: 8192, maxViewportDims: [8192, 8192] });
        const { canvas: c3 } = attachMockCanvas(highRes.gl);
        const crt = createCrt(c3, vi.fn());
        expect(crt.maxOutputSize).toBe(8192);
        crt.draw({} as TexImageSource, 4266, 3200, { blur: 0, bleed: 0, bloom: 0, scanlines: 0 });
        expect(c3.width).toBe(4266);
        expect(c3.height).toBe(3200);
        expect(highRes.gl.viewport).toHaveBeenCalledWith(0, 0, 4266, 3200);
    });

    it('configures LINEAR texture sampling, resizes canvas, uploads texture, binds uniforms, draws, and guards lost context', () => {
        const mock = createMockWebGL();
        const { canvas } = attachMockCanvas(mock.gl);
        const renderer = createCrt(canvas, vi.fn());
        const source = {} as TexImageSource;
        const settings = { blur: 0.25, bleed: 0.5, bloom: 0.75, scanlines: 0.4, curvature: 0.1, vignette: 0.2 };

        expect(mock.gl.texParameteri).toHaveBeenCalledWith(
            mock.gl.TEXTURE_2D,
            mock.gl.TEXTURE_MIN_FILTER,
            mock.gl.LINEAR,
        );
        expect(mock.gl.texParameteri).toHaveBeenCalledWith(
            mock.gl.TEXTURE_2D,
            mock.gl.TEXTURE_MAG_FILTER,
            mock.gl.LINEAR,
        );

        renderer.draw(source, 1280, 960, settings, 2);
        expect(canvas.width).toBe(1280);
        expect(canvas.height).toBe(960);
        expect(mock.gl.viewport).toHaveBeenCalledWith(0, 0, 1280, 960);
        expect(mock.gl.texSubImage2D).toHaveBeenCalledWith(
            mock.gl.TEXTURE_2D,
            0,
            0,
            0,
            mock.gl.RGBA,
            mock.gl.UNSIGNED_BYTE,
            source,
        );
        expect(mock.gl.uniform1f).toHaveBeenCalledWith({ uniform: 'density' }, 2);
        expect(mock.gl.uniform1f).toHaveBeenCalledWith({ uniform: 'sharpBase' }, 2);
        expect(mock.gl.uniform2fv).toHaveBeenCalledWith({ uniform: 'pixelScale' }, [2, 2]);
        expect(mock.gl.uniform4f).toHaveBeenCalledWith({ uniform: 'effectsA' }, 0.25, 0.5, 0.75, 0.4);
        expect(mock.gl.uniform2fv).toHaveBeenCalledWith({ uniform: 'effectsB' }, [0.1, 0.2]);
        expect(mock.gl.drawArrays).toHaveBeenCalledWith(mock.gl.TRIANGLE_STRIP, 0, 4);

        const widthSetter = vi.spyOn(canvas, 'width', 'set');
        renderer.draw(source, 1280, 960, settings);
        expect(widthSetter).not.toHaveBeenCalled();
        expect(mock.gl.uniform1f).toHaveBeenLastCalledWith({ uniform: 'sharpBase' }, 0);

        mock.setLost(true);
        expect(() => renderer.draw(source, 640, 480, settings)).toThrow('WebGL context lost');
        expect(mock.gl.drawArrays).toHaveBeenCalledTimes(2);
    });

    it('handles webglcontextlost, lose(), and dispose(true/false)', () => {
        const mock = createMockWebGL();
        const { canvas } = attachMockCanvas(mock.gl);
        const onFailure = vi.fn();
        const renderer = createCrt(canvas, onFailure);

        const lostEvent = new Event('webglcontextlost', { cancelable: true });
        canvas.dispatchEvent(lostEvent);
        expect(lostEvent.defaultPrevented).toBe(true);
        expect(onFailure).toHaveBeenCalledWith('WebGL context lost');

        renderer.lose();
        expect(mock.loseContext).toHaveBeenCalledTimes(1);

        renderer.dispose(false);
        expect(mock.deleted.map((d) => d.kind)).toEqual(['texture', 'buffer', 'program', 'shader', 'shader']);
        expect(mock.loseContext).toHaveBeenCalledTimes(1);

        const afterDisposeEvent = new Event('webglcontextlost', { cancelable: true });
        canvas.dispatchEvent(afterDisposeEvent);
        expect(onFailure).toHaveBeenCalledTimes(1);

        const mock2 = createMockWebGL();
        const { canvas: c2 } = attachMockCanvas(mock2.gl);
        const r2 = createCrt(c2, vi.fn());
        r2.dispose();
        expect(mock2.loseContext).toHaveBeenCalledTimes(1);
    });
});

describe('createShaderRenderer', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('throws WebGL unavailable when getContext returns null and cleans up on init failure', () => {
        const { canvas } = attachMockCanvas(null);
        expect(() => createShaderRenderer(canvas, vi.fn(), 'void main(){}', () => ({}))).toThrow('WebGL unavailable');

        const compileFail = createMockWebGL({ failCompileAt: 2, compileLog: null });
        const { canvas: c2 } = attachMockCanvas(compileFail.gl);
        expect(() => createShaderRenderer(c2, vi.fn(), 'void main(){}', () => ({}))).toThrow('Shader compile failed');
        expect(compileFail.deleted.map((d) => (d.item as { index?: number }).index)).toEqual([2, 1]);
        expect(compileFail.loseContext).toHaveBeenCalledTimes(1);

        const linkFail = createMockWebGL({ failLink: true, linkLog: null });
        const { canvas: c3 } = attachMockCanvas(linkFail.gl);
        expect(() => createShaderRenderer(c3, vi.fn(), 'void main(){}', () => ({}))).toThrow('Program link failed');
        expect(linkFail.deleted.map((d) => d.kind)).toEqual(['program', 'shader', 'shader']);

        const allocFail = createMockWebGL({ failCreateBuffer: true });
        const { canvas: c4 } = attachMockCanvas(allocFail.gl);
        expect(() => createShaderRenderer(c4, vi.fn(), 'void main(){}', () => ({}))).toThrow(
            'WebGL resource allocation failed',
        );
        expect(allocFail.deleted.map((d) => d.kind)).toEqual(['program', 'shader', 'shader']);
    });

    it('configures NEAREST texture sampling, caps maxOutputSize at 4096, and clamps draw dimensions', () => {
        const mock = createMockWebGL({ maxRenderbufferSize: 8192, maxViewportDims: [8192, 8192] });
        const { canvas } = attachMockCanvas(mock.gl);
        const renderer = createShaderRenderer<{ gain: number; pair: readonly [number, number] }>(
            canvas,
            vi.fn(),
            'void main(){}',
            (settings) => ({ gain: settings.gain, pair: settings.pair }),
        );

        expect(renderer.maxOutputSize).toBe(4096);
        expect(mock.gl.texParameteri).toHaveBeenCalledWith(
            mock.gl.TEXTURE_2D,
            mock.gl.TEXTURE_MIN_FILTER,
            mock.gl.NEAREST,
        );
        expect(mock.gl.texParameteri).toHaveBeenCalledWith(
            mock.gl.TEXTURE_2D,
            mock.gl.TEXTURE_MAG_FILTER,
            mock.gl.NEAREST,
        );
        expect(mock.gl.uniform1i).toHaveBeenCalledWith({ uniform: 'image' }, 0);
        expect(mock.gl.uniform1i).toHaveBeenCalledWith({ uniform: 'Texture' }, 0);

        const source = {} as TexImageSource;
        renderer.draw(source, 8192, 4096, { gain: 0.8, pair: [1, 2] });
        expect(canvas.width).toBe(4096);
        expect(canvas.height).toBe(2048);
        expect(mock.gl.viewport).toHaveBeenCalledWith(0, 0, 4096, 2048);
        expect(mock.gl.uniform2fv).toHaveBeenCalledWith({ uniform: 'OutputSize' }, [4096, 2048]);
        expect(mock.gl.uniform2fv).toHaveBeenCalledWith({ uniform: 'TextureSize' }, [640, 480]);
        expect(mock.gl.uniform2fv).toHaveBeenCalledWith({ uniform: 'InputSize' }, [640, 480]);
        expect(mock.gl.uniform1f).toHaveBeenCalledWith({ uniform: 'gain' }, 0.8);
        expect(mock.gl.uniform2fv).toHaveBeenCalledWith({ uniform: 'pair' }, [1, 2]);
        expect(mock.gl.drawArrays).toHaveBeenCalledWith(mock.gl.TRIANGLE_STRIP, 0, 4);

        const locationCallsBefore = mock.gl.getUniformLocation.mock.calls.length;
        renderer.draw(source, 8192, 4096, { gain: 0.4, pair: [3, 4] });
        expect(mock.gl.getUniformLocation).toHaveBeenCalledTimes(locationCallsBefore);
    });

    it('handles lost context, webglcontextlost event, lose(), and dispose(true/false)', () => {
        const mock = createMockWebGL();
        const { canvas } = attachMockCanvas(mock.gl);
        const onFailure = vi.fn();
        const renderer = createShaderRenderer(canvas, onFailure, 'void main(){}', () => ({}));

        const lostEvent = new Event('webglcontextlost', { cancelable: true });
        canvas.dispatchEvent(lostEvent);
        expect(lostEvent.defaultPrevented).toBe(true);
        expect(onFailure).toHaveBeenCalledWith('WebGL context lost');

        mock.setLost(true);
        expect(() => renderer.draw({} as TexImageSource, 640, 480, {})).toThrow('WebGL context lost');

        renderer.lose();
        expect(mock.loseContext).toHaveBeenCalledTimes(1);

        renderer.dispose(false);
        expect(mock.deleted.map((d) => d.kind)).toEqual(['texture', 'buffer', 'program', 'shader', 'shader']);
        expect(mock.loseContext).toHaveBeenCalledTimes(1);

        canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
        expect(onFailure).toHaveBeenCalledTimes(1);

        const mock2 = createMockWebGL();
        const { canvas: c2 } = attachMockCanvas(mock2.gl);
        createShaderRenderer(c2, vi.fn(), 'void main(){}', () => ({})).dispose(true);
        expect(mock2.loseContext).toHaveBeenCalledTimes(1);
    });
});
