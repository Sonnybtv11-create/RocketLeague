// Arena lighting presets: DATA ONLY. Each arena names one of these (see ARENA_LIGHTING in
// render/environment.js); render/lighting/lighting.js turns it into lights, sky, reflections, haze,
// grade and bloom. Everything that makes an arena look like a day / dusk / night / indoor venue lives
// here. Everything every arena shares (glossy clear-coat cars, crisp contact shadows, selective bloom,
// aerial haze, the tone curve) lives in code and holds for every preset.
//
// Conventions
//   colours      sRGB hex (0xRRGGBB); converted to linear by three.js
//   directions   azimuth/elevation in degrees, in SIM space: azimuth 0 = +X (side wall), 90 = +Y
//                (towards the orange goal); elevation 0 = horizon, 90 = straight down from overhead.
//                They point FROM the scene TOWARDS the light.
//   positions    sim uu (x, y, z), z up
//   intensities  three.js units (directional: lux-ish, 'physically correct' lights)
//
// Fields (all required unless marked optional)
//   key        the shadow-casting key light (sun, moon, main floodlight cluster)
//              { azimuth, elevation, color, intensity, shadow: { intensity 0..1, softness px, stands: false
//              to stop the stands shadowing the pitch (low suns) } }
//   fills      unshadowed directional lights (other floodlight banks, sky bounce): [{ azimuth, elevation, color, intensity }]
//   ambient    hemisphere light { sky, ground, intensity }
//   env        reflections { intensity: arena surfaces, cars: car paint / ball / chrome }
//   sky        procedural sky dome { zenith, mid, horizon, below, glow, glowSize, glowStrength,
//              disc (sun/moon disc HDR strength), discSize (0..1, cos-angle width), optional discAzimuth /
//              discElevation (defaults to the key light's direction), clouds: { cover 0..1,
//              lit, shade, speed }, stars 0..1, cityGlow (horizon light-pollution colour), cityGlowStrength }
//   backdrop   distant scenery and skyscrapers { tint (multiplies their day colours), windows 0..1 (lit
//              office windows at night), windowColor }
//   fog        aerial haze { color, start (m), distance (m: 63% haze after start + distance) }
//   floodlights  stadium lamp faces + halo sprites { color, intensity, halo (brightness), haloSize (optional, 1 = default size) }
//   crowd      { light: colour the crowd is lit by }
//   emissive   multiplier for arena emissives (trims, goal frames, pads, wall LEDs, LED ribbons)
//   exposure   scene exposure before the tone curve
//   grade      { whiteBalance, contrast, saturation, shadows (tint added to dark tones), highlights, vignette }
//   bloom      { threshold (post-exposure linear), knee, strength }
//   lights     optional local lights [{ type: 'point' | 'spot', pos: [x,y,z] uu, target: [x,y,z] (spot),
//              color, intensity, distance (m), angle (deg, spot), penumbra, minQuality: 'low'|'medium'|'high'|'ultra' }]
//   turf       optional pitch grass look (render/env/turf.js; missing keys use the day values):
//              { root: [r,g,b] and tip: [r,g,b] (linear multipliers on the pitch paint at the blade roots
//              and tips: they set the turf's colour under this light, e.g. less red under a warm sun),
//              variation 0..1 (blade-to-blade brightness), wrap 0..1 (light wrapping round the blades),
//              translucency (sun shining through the tips when looking towards it), mowSheen (mow
//              stripe contrast), sheenColor (grazing-angle sky sheen tint), sheen (its strength),
//              grazeLift 0..1 (tips seen side-on at a distance), normal (blade-normal strength),
//              paintContrast (painted lines darker at the roots) }

export const LIGHTING_PRESETS = {
  // The DFH-style stadium on a clear sunny afternoon (the arena's one fixed time of day): high warm
  // sun, clear blue sky with soft cumulus, floodlight fill, saturated turf, glowing team trims, a
  // light blue haze on the far stands. The stadium's lightmap is baked under this sun and sky
  // (tools/blender/arena_build.py --bake): re-bake after changing key, ambient or sky.
  dfh_day: {
    name: 'DFH Stadium (sunny afternoon)',
    key: { azimuth: 160, elevation: 52, color: 0xfff1de, intensity: 3.1, shadow: { intensity: 0.92, softness: 2.0 } },
    fills: [
      { azimuth: -25, elevation: 38, color: 0xd6e4ff, intensity: 0.55 },   // floodlight banks opposite the sun
      { azimuth: 80, elevation: 20, color: 0xbcd2ff, intensity: 0.25 },    // low cool rim from the sky behind the stands
    ],
    ambient: { sky: 0x9fc4ff, ground: 0x47583a, intensity: 0.55 },
    env: { intensity: 1.0, cars: 1.35 },
    sky: {
      zenith: 0x1a57b8, mid: 0x4c95e6, horizon: 0xc9e2f5, below: 0x7d8f96,
      glow: 0xfff0d0, glowSize: 8, glowStrength: 0.45,
      disc: 22, discSize: 0.9995,
      clouds: { cover: 0.42, lit: 0xffffff, shade: 0x9fb2cc, speed: 1 },
      stars: 0, cityGlow: 0xffffff, cityGlowStrength: 0,
    },
    backdrop: { tint: 0xffffff, windows: 0, windowColor: 0xffd9a0 },
    fog: { color: 0xb3cde6, start: 28, distance: 330 },
    floodlights: { color: 0xfff2dc, intensity: 2.4, halo: 0.14, haloSize: 0.55 },
    crowd: { light: 0xb4b6c2 },
    emissive: 1.0,
    exposure: 1.3,
    grade: {
      whiteBalance: 0xffffff, contrast: 1.18, saturation: 1.06,
      shadows: [-0.012, -0.004, 0.018], highlights: [0.012, 0.006, -0.01], vignette: 0.22,
    },
    bloom: { threshold: 1.8, knee: 0.6, strength: 0.72 },
    turf: {
      root: [0.6, 0.22, 0.42], tip: [2.1, 1.75, 1.8], variation: 0.3, wrap: 0.4, translucency: 0.6,
      mowSheen: 0.09, sheenColor: 0xe8f0d0, sheen: 0.5, grazeLift: 0.5, normal: 0.35, paintContrast: 0.35,
    },
    lights: [],
  },
};

// short names accepted by the ?light= dev override
export const PRESET_ALIASES = { day: 'dfh_day', stadium_day: 'dfh_day' };

export function resolvePreset(id) {
  const key = PRESET_ALIASES[id] || id;
  return LIGHTING_PRESETS[key] ? { id: key, ...LIGHTING_PRESETS[key] } : { id: 'dfh_day', ...LIGHTING_PRESETS.dfh_day };
}
