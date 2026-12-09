// Display kinds (docs/arena-screens-contract.md §2, MANUAL.md §2). A new kind needs a row in the
// contract first, then here.
//   pitch    LED pitch in metres (resolution = round(size / pitch) per axis)
//   loop     content is a row W_loop LEDs wide repeated along the display (ribbons, bands);
//            otherwise the surface maps 1:1 onto the display (jumbos, towers, board panels)
//   fill     emitter area fraction (bigger pitch -> relatively smaller dots, darker gaps)
//   gain     content brightness (linear HDR multiplier before the arena's emissive scale)
//   light    how the kind lights the arena: 'jumbo' (own lights, zones) | 'ring' (aggregated into the ring's hemisphere lights)
export const KINDS = Object.freeze({
  jumbo: { pitch: 0.025, loop: false, fill: 0.52, round: 0.55, gain: 1.8, light: 'jumbo', zones: 2, order: 0 },
  tower: { pitch: 0.020, loop: false, fill: 0.56, round: 0.5, gain: 1.8, light: 'ring', zones: 1, order: 1 },
  ribbon: { pitch: 0.020, loop: true, fill: 0.56, round: 0.5, gain: 1.8, light: 'ring', zones: 1, order: 2 },
  // board mounts: panels (>= BAND_MAX_WIDTH) show one whole ad each (MANUAL.md §2); the short chords
  // a map uses to follow a curved wall are 'band' displays, one continuous loop round the corner
  board: { pitch: 0.015, loop: false, fill: 0.62, round: 0.45, gain: 1.6, light: 'ring', zones: 1, order: 3 },
  band: { pitch: 0.015, loop: true, fill: 0.62, round: 0.45, gain: 1.6, light: 'ring', zones: 1, order: 4 },
});

// a board mount narrower than this is part of a curved band, not an ad panel
export const BAND_MAX_WIDTH = 2.5;
// board panels whose widths are within this ratio share one surface (each panel's LEDs are spaced
// to fit the shared width, so every panel shows the whole ad)
export const PANEL_CLUSTER_RATIO = 1.3;
// board panels alternate between this many ad slots (neighbours show different ads)
export const PANEL_SLOTS = 2;

// the kinds a map can mount (docs/arena-screens-contract.md §2); 'band' is derived from 'board'
export const MOUNT_KINDS = ['jumbo', 'tower', 'ribbon', 'board'];

// a kind's definition with the arena theme's display overrides applied (themes/*.js `display`)
export function kindFor(kind, theme) {
  const o = theme && theme.display && theme.display[kind];
  return o ? Object.freeze({ ...KINDS[kind], ...o }) : KINDS[kind];
}

// loop width (LEDs) of a ribbon / band surface: one shared row repeated along every display
export const LOOP_WIDTH = 1024;
