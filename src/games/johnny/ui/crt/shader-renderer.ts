/** Shared WebGL1 host for the spatial VGA, Creative, and public-domain CRT-Lottes renderers. */
type ShaderUniformValue = number | readonly [number, number] | readonly [number, number, number, number];

export interface ShaderRenderer<TSettings = Record<string, unknown>> {
    readonly maxOutputSize: number;
    draw: (source: TexImageSource, width: number, height: number, settings: TSettings, sharp?: number) => void;
    lose: () => void;
    dispose: (loseContext?: boolean) => void;
}

export function createShaderRenderer<TSettings = Record<string, unknown>>(
    canvas: HTMLCanvasElement,
    onFailure: (message: string) => void,
    fragment: string,
    uniforms: (
        settings: TSettings,
        frame: { width: number; height: number; sharp?: number },
    ) => Record<string, ShaderUniformValue>,
    options?: { filter?: 'nearest' | 'linear'; maxOutputSize?: number },
): ShaderRenderer<TSettings> {
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, preserveDrawingBuffer: true });
    if (!gl) throw Error('WebGL unavailable');
    const disposers: Array<() => void> = [];
    const track = <T>(item: T | null, dispose: (resource: T) => void): T => {
        if (!item) throw Error('WebGL resource allocation failed');
        disposers.push(() => dispose(item));
        return item;
    };
    const clean = (): void => {
        for (const dispose of disposers.slice().reverse()) dispose();
    };
    try {
        function compile(type: number, source: string): WebGLShader {
            const shader = track(gl!.createShader(type), (s) => gl!.deleteShader(s));
            gl!.shaderSource(shader, source);
            gl!.compileShader(shader);
            if (!gl!.getShaderParameter(shader, gl!.COMPILE_STATUS)) {
                throw Error(gl!.getShaderInfoLog(shader) ?? 'Shader compile failed');
            }
            return shader;
        }
        const vertex = compile(
            gl.VERTEX_SHADER,
            `attribute vec2 position; varying vec2 uv; varying vec4 TEX0;
            void main(){ uv=vec2(position.x*.5+.5,.5-position.y*.5); TEX0=vec4(uv,0.,1.); gl_Position=vec4(position,0.,1.); }`,
        );
        const pixel = compile(gl.FRAGMENT_SHADER, fragment);
        const program = track(gl.createProgram(), (p) => gl.deleteProgram(p));
        gl.attachShader(program, vertex);
        gl.attachShader(program, pixel);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            throw Error(gl.getProgramInfoLog(program) ?? 'Program link failed');
        }
        gl.useProgram(program);
        const buffer = track(gl.createBuffer(), (b) => gl.deleteBuffer(b));
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        const position = gl.getAttribLocation(program, 'position');
        gl.enableVertexAttribArray(position);
        gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
        const texture = track(gl.createTexture(), (t) => gl.deleteTexture(t));
        gl.bindTexture(gl.TEXTURE_2D, texture);
        const filter = options?.filter === 'linear' ? gl.LINEAR : gl.NEAREST;
        for (const parameter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) {
            gl.texParameteri(gl.TEXTURE_2D, parameter, filter);
        }
        for (const parameter of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
            gl.texParameteri(gl.TEXTURE_2D, parameter, gl.CLAMP_TO_EDGE);
        }
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 640, 480, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        for (const name of ['image', 'Texture']) gl.uniform1i(gl.getUniformLocation(program, name), 0);
        const locations = new Map<string, WebGLUniformLocation | null>();
        function uniform(name: string, value: ShaderUniformValue): void {
            if (!locations.has(name)) locations.set(name, gl!.getUniformLocation(program, name));
            const location = locations.get(name) ?? null;
            if (Array.isArray(value)) {
                if (value.length === 4) gl!.uniform4f(location, value[0], value[1], value[2], value[3]);
                else gl!.uniform2fv(location, value);
            } else gl!.uniform1f(location, value as number);
        }
        const lost = (event: Event): void => {
            event.preventDefault();
            onFailure('WebGL context lost');
        };
        canvas.addEventListener('webglcontextlost', lost);
        const maxRb = Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)) || 4096;
        const maxVp = (gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Iterable<number> | null) ?? [4096, 4096];
        const limit = Math.min(options?.maxOutputSize ?? 4096, maxRb, ...maxVp);
        return {
            maxOutputSize: limit,
            draw(source, width, height, settings, sharp) {
                if (gl.isContextLost()) throw Error('WebGL context lost');
                const ratio = Math.min(1, limit / width, limit / height);
                const w = Math.max(1, Math.round(width * ratio));
                const h = Math.max(1, Math.round(height * ratio));
                if (canvas.width !== w || canvas.height !== h) {
                    canvas.width = w;
                    canvas.height = h;
                }
                gl.viewport(0, 0, w, h);
                gl.useProgram(program);
                gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
                uniform('OutputSize', [w, h]);
                uniform('TextureSize', [640, 480]);
                uniform('InputSize', [640, 480]);
                for (const [name, value] of Object.entries(uniforms(settings, { width: w, height: h, sharp }))) {
                    uniform(name, value);
                }
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            },
            lose: () => gl.getExtension('WEBGL_lose_context')?.loseContext(),
            dispose(loseContext = true) {
                canvas.removeEventListener('webglcontextlost', lost);
                clean();
                if (loseContext) gl.getExtension('WEBGL_lose_context')?.loseContext();
            },
        };
    } catch (error) {
        clean();
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        throw error;
    }
}
