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
  // Classic Rocket League daytime stadium: high warm sun, clear blue sky with soft cumulus, bright
  // floodlight fill, saturated turf, glowing team trims, a light blue haze on the far stands.
  stadium_day: {
    name: 'Stadium (day)',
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
    floodlights: { color: 0xfff2dc, intensity: 2.4, halo: 0.45 },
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

  // Dusk: sun low behind one stand, orange-pink sky, warm key with strong rim, cool purple ambient.
  // Test preset for the lighting system (not an arena yet): ?light=dusk
  stadium_dusk: {
    name: 'Stadium (dusk)',
    key: { azimuth: 115, elevation: 22, color: 0xffb47a, intensity: 2.9, shadow: { intensity: 0.85, softness: 3.0, stands: false } },
    fills: [
      { azimuth: -60, elevation: 50, color: 0xe2e6ff, intensity: 0.9 },    // floodlights already on
      { azimuth: 250, elevation: 30, color: 0x8f7cff, intensity: 0.3 },    // violet sky from the dark side
    ],
    ambient: { sky: 0x9a96d0, ground: 0x4a4434, intensity: 0.75 },
    env: { intensity: 1.0, cars: 1.45 },
    sky: {
      zenith: 0x1d2a66, mid: 0x5d5596, horizon: 0xff9f62, below: 0x4a3a40,
      glow: 0xff8a3c, glowSize: 5, glowStrength: 0.85,
      disc: 30, discSize: 0.9993,
      clouds: { cover: 0.5, lit: 0xffb27a, shade: 0x5b4a7a, speed: 0.6 },
      stars: 0.05, cityGlow: 0xff9a5a, cityGlowStrength: 0.15,
    },
    backdrop: { tint: 0xb9a0b0, windows: 0.35, windowColor: 0xffc890 },
    fog: { color: 0xd49a86, start: 30, distance: 300 },
    floodlights: { color: 0xfff0d8, intensity: 4.5, halo: 1.0 },
    crowd: { light: 0x9a7f86 },
    emissive: 1.15,
    exposure: 1.25,
    grade: {
      whiteBalance: 0xfff6ee, contrast: 1.16, saturation: 1.12,
      shadows: [0.006, -0.008, 0.03], highlights: [0.025, 0.008, -0.02], vignette: 0.26,
    },
    bloom: { threshold: 1.7, knee: 0.6, strength: 0.7 },
    // the orange key and the warm shadow grade would turn the turf olive-brown: much less red
    turf: { root: [0.3, 0.28, 0.46], tip: [1.35, 2.0, 1.9], translucency: 0.8, sheenColor: 0xf0e6d0 },
    lights: [],
  },

  // Night: dark navy sky with stars and city glow, the pitch evenly lit by the roof floodlights
  // (high, cool-white key + fills from the other banks), very little ambient off the pitch, bright
  // emissives and floodlight halos, lit skyscraper windows. Test preset: ?light=night
  stadium_night: {
    name: 'Stadium (night)',
    key: { azimuth: 200, elevation: 64, color: 0xf2f4ff, intensity: 1.8, shadow: { intensity: 0.9, softness: 2.5 } },
    fills: [
      { azimuth: 20, elevation: 58, color: 0xe6ecff, intensity: 0.6 },
      { azimuth: 110, elevation: 50, color: 0xdfe6ff, intensity: 0.3 },
      { azimuth: 290, elevation: 50, color: 0xdfe6ff, intensity: 0.3 },
    ],
    ambient: { sky: 0x34508a, ground: 0x1c2418, intensity: 0.35 },
    env: { intensity: 1.0, cars: 1.6 },
    sky: {
      zenith: 0x02040c, mid: 0x07122a, horizon: 0x1f3557, below: 0x0a0e16,
      glow: 0xbfd4ff, glowSize: 40, glowStrength: 0.12,
      disc: 6, discSize: 0.99985, discAzimuth: 235, discElevation: 30,   // moon, away from the floodlight key
      clouds: { cover: 0.25, lit: 0x2a3a5a, shade: 0x0c1424, speed: 0.4 },
      stars: 1, cityGlow: 0xff9d5c, cityGlowStrength: 0.35,
    },
    backdrop: { tint: 0x1b2333, windows: 1, windowColor: 0xffd59a },
    fog: { color: 0x14213a, start: 30, distance: 260 },
    floodlights: { color: 0xf4f6ff, intensity: 9, halo: 1.6, haloSize: 0.6 },
    crowd: { light: 0x6a6f80 },
    emissive: 1.35,
    exposure: 1.15,
    grade: {
      whiteBalance: 0xf4f6ff, contrast: 1.15, saturation: 1.12,
      shadows: [-0.01, -0.002, 0.03], highlights: [0.008, 0.006, -0.004], vignette: 0.3,
    },
    bloom: { threshold: 1.5, knee: 0.6, strength: 0.75 },
    // cool floodlights would turn the turf teal: warmer, yellower blades; no sun to shine through tips
    turf: { root: [0.75, 0.24, 0.28], tip: [2.7, 1.95, 1.35], translucency: 0.3, sheenColor: 0xdfe8ff },
    lights: [
      // warm lamps on the four corner pylons, outside the glass (seen as bokeh-ish halos and a warm
      // spill on the corner ramps): only from High up, where the extra per-pixel light cost is fine
      { type: 'point', pos: [-3600, -4600, 1700], color: 0xffa04a, intensity: 120, distance: 45, minQuality: 'high' },
      { type: 'point', pos: [3600, -4600, 1700], color: 0xffa04a, intensity: 120, distance: 45, minQuality: 'high' },
      { type: 'point', pos: [-3600, 4600, 1700], color: 0xffa04a, intensity: 120, distance: 45, minQuality: 'high' },
      { type: 'point', pos: [3600, 4600, 1700], color: 0xffa04a, intensity: 120, distance: 45, minQuality: 'high' },
    ],
  },
};

// short names accepted by the ?light= dev override
export const PRESET_ALIASES = { day: 'stadium_day', dusk: 'stadium_dusk', night: 'stadium_night' };

export function resolvePreset(id) {
  const key = PRESET_ALIASES[id] || id;
  return LIGHTING_PRESETS[key] ? { id: key, ...LIGHTING_PRESETS[key] } : { id: 'stadium_day', ...LIGHTING_PRESETS.stadium_day };
}
