// The tone curve + colour grade every arena shares, parameterised by the preset's `exposure` and `grade`.
// One GLSL function (three.js's CustomToneMapping slot) does it all, so:
//   * Low (no post chain) gets it for free inside every material's shader (renderer.toneMapping),
//   * Medium and up run the same function once in the post output pass (post.js), after bloom.
// Curve: exposure -> white balance -> Khronos PBR Neutral (keeps hues and saturation, unlike ACES which
// skews orange to yellow and greys out bright team colours) -> contrast / saturation / split-toning
// in display (gamma) space. Bright, punchy and clean whites: the Rocket League grade.
// The grade constants are baked into the shader text, so install the curve BEFORE the first frame
// (createEnvironment does). Switching preset at runtime needs fresh programs.
import * as THREE from 'three';

const ORIGINAL = THREE.ShaderChunk.tonemapping_pars_fragment;
const STUB = 'vec3 CustomToneMapping( vec3 color ) { return color; }';

const f = (x) => Number(x).toFixed(5);
const v3 = (a) => `vec3(${f(a[0])}, ${f(a[1])}, ${f(a[2])})`;

export function toneCurveGLSL(preset) {
  const g = preset.grade;
  const wb = new THREE.Color(g.whiteBalance ?? 0xffffff);
  // normalise the white balance to unit luminance so it only shifts hue
  const lum = wb.r * 0.2126 + wb.g * 0.7152 + wb.b * 0.0722 || 1;
  return /* glsl */`
vec3 CustomToneMapping( vec3 color ) {
  color *= toneMappingExposure * ${v3([wb.r / lum, wb.g / lum, wb.b / lum])};
  // Khronos PBR Neutral
  const float startCompression = 0.8 - 0.04;
  const float desaturation = 0.15;
  float x = min( color.r, min( color.g, color.b ) );
  float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  color -= offset;
  float peak = max( color.r, max( color.g, color.b ) );
  if ( peak >= startCompression ) {
    const float d = 1.0 - startCompression;
    float newPeak = 1.0 - d * d / ( peak + d - startCompression );
    color *= newPeak / peak;
    float gg = 1.0 - 1.0 / ( desaturation * ( peak - newPeak ) + 1.0 );
    color = mix( color, vec3( newPeak ), gg );
  }
  // grade in display space
  vec3 p = pow( max( color, 0.0 ), vec3( 1.0 / 2.2 ) );
  float l = dot( p, vec3( 0.2126, 0.7152, 0.0722 ) );
  // contrast: a smooth S around mid grey (no hard clipping of shadows)
  vec3 s = p * p * ( 3.0 - 2.0 * p );
  p = mix( p, s, ${f(Math.max(0, (g.contrast ?? 1) - 1) * 2.0)} );
  l = dot( p, vec3( 0.2126, 0.7152, 0.0722 ) );
  p = mix( vec3( l ), p, ${f(g.saturation ?? 1)} );
  p += ${v3(g.shadows || [0, 0, 0])} * ( 1.0 - smoothstep( 0.0, 0.55, l ) );
  p += ${v3(g.highlights || [0, 0, 0])} * smoothstep( 0.45, 1.0, l );
  p = clamp( p, 0.0, 1.0 );
  return pow( p, vec3( 2.2 ) );
}`;
}

export function installToneCurve(renderer, preset) {
  if (!ORIGINAL.includes(STUB)) throw new Error('three.js CustomToneMapping stub changed');
  THREE.ShaderChunk.tonemapping_pars_fragment = ORIGINAL.replace(STUB, toneCurveGLSL(preset));
  renderer.toneMapping = THREE.CustomToneMapping;
  renderer.toneMappingExposure = preset.exposure ?? 1;
}

export function uninstallToneCurve(renderer) {
  THREE.ShaderChunk.tonemapping_pars_fragment = ORIGINAL;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
}
