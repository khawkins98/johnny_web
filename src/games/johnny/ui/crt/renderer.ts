/** Original GLSL; concepts credited in docs/optional-crt.md. No vendored shader code. */
import type { CrtNumericSettings } from './presets.ts';
import { createShaderRenderer, type ShaderRenderer } from './shader-renderer.ts';

const crtFragment = `precision highp float;
varying vec2 uv;
uniform sampler2D image;
uniform float density;
uniform float sharpBase; // 0 linear, 1 nearest, 2 even blocks with one-output-pixel blended edges
uniform vec2 pixelScale; // output pixels per source pixel
uniform vec4 effectsA; // blur radius, colour bleed radius, bloom gain, scanline strength
uniform vec2 effectsB; // curvature, vignette
const vec2 sourceSize=vec2(640.,480.);
const vec3 lumaWeights=vec3(0.299,0.587,0.114);
vec3 colour(vec2 p){ return texture2D(image,p).rgb; }
vec3 chroma(vec3 c){ return c-vec3(dot(c,lumaWeights)); }
vec3 bright(vec2 p){ return max(colour(p)-vec3(0.65),vec3(0.))/0.35; }
void main(){
    vec2 q=uv*2.-1.;
    // This monotone radial mapping places the complete source inside the output.
    vec2 p=(q*(1.+effectsB.x*dot(q,q))+1.)*0.5;
    if(any(lessThan(p,vec2(0.))) || any(greaterThan(p,vec2(1.)))){
        gl_FragColor=vec4(0.,0.,0.,1.); return;
    }
    vec2 basePoint=p;
    if(sharpBase>1.5){
        // Hold each source pixel flat, then blend into its neighbour across one output pixel.
        vec2 texel=p*sourceSize, scale=max(pixelScale,vec2(1.)), centre=fract(texel)-0.5;
        vec2 hold=0.5-0.5/scale;
        basePoint=(floor(texel)+0.5+(centre-clamp(centre,-hold,hold))*scale)/sourceSize;
    } else if(sharpBase>0.5) basePoint=(floor(p*sourceSize)+0.5)/sourceSize;
    vec3 c=colour(basePoint);
    if(effectsA.x>0.){
        vec2 offset=vec2(effectsA.x/640.,0.);
        c=colour(p)*0.76+(colour(p-offset)+colour(p+offset))*0.12;
    }
    if(effectsA.y>0.){
        vec2 offset=vec2(effectsA.y/640.,0.);
        vec3 spread=chroma(c)*0.5+(chroma(colour(p-offset))+chroma(colour(p+offset)))*0.25;
        c=vec3(dot(c,lumaWeights))+spread;
    }
    if(effectsA.z>0.){
        vec2 r=vec2(2.)/sourceSize;
        vec3 glow=bright(p)*0.4;
        glow+=(bright(p+vec2(r.x,0.))+bright(p-vec2(r.x,0.))+bright(p+vec2(0.,r.y))+bright(p-vec2(0.,r.y)))*0.1;
        glow+=(bright(p+r)+bright(p-r)+bright(p+vec2(r.x,-r.y))+bright(p+vec2(-r.x,r.y)))*0.05;
        c+=glow*effectsA.z;
    }
    // Conservative density bound reduces scanline aliasing as curvature compresses edges.
    float strength=effectsA.w*clamp(density/(1.+6.*effectsB.x)-1.,0.,1.);
    // At even integer pitch, align the beam peak with an output row rather
    // than sampling both sides equally and merely darkening the image.
    float pitch=max(1.,floor(density+0.5));
    float phase=(abs(density-pitch)<0.0001 && mod(pitch,2.)<0.5) ? 3.14159265/pitch : 0.;
    c*=1.-strength*(0.5+0.5*cos(p.y*480.*6.2831853+phase));
    vec2 edge=p*2.-1.;
    c*=1.-effectsB.y*dot(edge,edge)*0.5;
    gl_FragColor=vec4(c,1.);
}`;

export function createCrt(
    canvas: HTMLCanvasElement,
    onFailure: (message: string) => void,
): ShaderRenderer<Partial<CrtNumericSettings>> {
    return createShaderRenderer<Partial<CrtNumericSettings>>(
        canvas,
        onFailure,
        crtFragment,
        (settings, { width, height, sharp }) => ({
            density: height / 480,
            sharpBase: Number(sharp) || 0,
            pixelScale: [width / 640, height / 480],
            effectsA: [settings.blur ?? 0, settings.bleed ?? 0, settings.bloom ?? 0, settings.scanlines ?? 0],
            effectsB: [settings.curvature ?? 0, settings.vignette ?? 0],
        }),
        { filter: 'linear', maxOutputSize: Infinity },
    );
}
