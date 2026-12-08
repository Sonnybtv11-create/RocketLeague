// Prints an arena lighting preset as JSON (for the Blender lightmap bake, tools/blender/arena_build.py).
//   node tools/arena/dump_preset.mjs [presetId]   (default: the stadium's ARENA_LIGHTING preset)
import { resolvePreset } from '../../src/render/lighting/presets.js';
const id = process.argv[2] || 'dfh_day';
process.stdout.write(JSON.stringify(resolvePreset(id)));
