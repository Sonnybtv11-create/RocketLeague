// Screen themes: each arena's own take on the same screen events (MANUAL.md §9).
//
// Every arena runs the same director and programs (a goal is always a goal: flash, flood, scorer
// card). The theme decides how it looks there: palette, display build (LED pitch, dot fill,
// brightness), house brand and venue, the sponsors and their animated ads, the wording, and a few
// drawing hooks (celebration backdrop, mascot, card style). A new arena adds a theme file here and
// names it (environment.js ARENA_SCREENS); it shouldn't need changes to the programs.
//
// A theme is merged over BASE, so it only lists what it changes. Fields:
//   id, name
//   display    per-kind overrides of kinds.js (pitch, fill, round, gain): the arena's LED hardware
//   pal        { bg, bg2, ink, inkDim, paper, paperInk, accent, accent2, hot, gold, red }
//              bg/bg2: backdrop gradient; ink: text on bg; paper/paperInk: light plates and their text
//   brand      { name, venue, league, logo(S, x, y, s, t) } house brand (the game / the venue)
//   sponsors   [{ id, name, tagline, bg, fg, accent, logo(S, x, y, s, t), decor?(S, x, y, w, h, t) }]
//              fictional sponsors (never real brands); logo draws in the s x s square at (x, y);
//              t = seconds since the ad started (Infinity: settled)
//   tieIns     { moment: sponsorId } a sponsor that presents a moment (replay, demo, bigHit, save ...)
//   copy       { key: [lines] } wording; a card picks one line per showing (programs.js pick())
//   italic     shear of display titles (0 = upright)
//   burst(S, x, y, w, h, t, c0, c1)   celebration backdrop (goal flood, big cards)
//   mascot(S, cx, cy, r, t, mood)     optional; mood: 'idle' | 'cheer' | 'shock' | 'sad'
// Pure JS (Node-safe).
import { PAL } from '../palette.js';
import { DFH } from './dfh.js';

// stripes backdrop: the neutral celebration
function stripesBurst(S, x, y, w, h, t, c0, c1) {
  const period = Math.max(10, Math.round(Math.min(w, h) / 6));
  const off = Math.floor(t * 160);
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w;) {
      const pos = ((xx + yy + off) % period + period) % period;
      const on = pos < period / 2;
      const run = Math.min(w - xx, on ? period / 2 - pos : period - pos);
      S.rect(x + xx, y + yy, run, 1, on ? c1 : c0);
      xx += run;
    }
  }
}

export const BASE = Object.freeze({
  id: 'base',
  name: 'Neutral',
  display: {},
  pal: {
    bg: PAL.night, bg2: 0x0a0f1e, ink: PAL.white, inkDim: PAL.grey, paper: PAL.warm, paperInk: PAL.night,
    accent: PAL.yellow, accent2: PAL.cyan, hot: PAL.white, gold: PAL.gold, red: PAL.red,
  },
  brand: { name: 'TURBO PITCH', venue: null, league: null, logo: null },
  sponsors: [],
  tieIns: {},
  copy: {
    goal: ['GOAL!'], ownGoal: ['OWN GOAL'], save: ['SAVE!'], epicSave: ['EPIC SAVE!'], demo: ['DEMOLITION'],
    shot: ['SHOT ON GOAL'], aerial: ['AERIAL!'], clear: ['CLEARED!'], centre: ['CROSS!'], bigHit: ['ROCKET!'],
    firstTouch: ['FIRST TOUCH'], nearMiss: ['SO CLOSE!'], post: ['OFF THE POST!'], bar: ['OFF THE BAR!'],
    lastMinute: ['LAST MINUTE'], lastChance: ['LAST CHANCE!'], overtime: ['OVERTIME'], nextGoal: ['NEXT GOAL WINS'],
    noise: ['MAKE SOME NOISE!'], clap: ['CLAP! CLAP!'], wave: ['DO THE WAVE!'], replay: ['REPLAY'],
    welcome: ['WELCOME'], freeplay: ['FREE PLAY'], soon: ['KICKOFF SOON'],
    // goal tags (MANUAL.md §5)
    aerialGoal: ['AERIAL GOAL!'], backwardsGoal: ['BACKWARDS GOAL!'], turtleGoal: ['TURTLE GOAL!'],
    longGoal: ['LONG RANGE!'], overtimeGoal: ['GOLDEN GOAL!'], hatTrick: ['HAT TRICK!'],
    equaliser: ['EQUALISER!'], goAhead: ['IN FRONT!'],
    // feats
    savior: ['SAVIOR!'], playmaker: ['PLAYMAKER!'], extermination: ['EXTERMINATION!'],
    chant: ['LET\'S GO {TEAM}!'],
  },
  italic: 0.25,
  burst: stripesBurst,
  mascot: null,
});

export const THEMES = Object.freeze({ base: BASE, dfh: mergeTheme(BASE, DFH) });
export const DEFAULT_THEME = 'dfh';

export function mergeTheme(base, t) {
  const out = { ...base, ...t };
  for (const k of ['pal', 'brand', 'copy', 'tieIns']) out[k] = Object.freeze({ ...base[k], ...(t[k] || {}) });
  const disp = { ...base.display };
  for (const [k, v] of Object.entries(t.display || {})) disp[k] = { ...(disp[k] || {}), ...v };
  out.display = Object.freeze(disp);
  if (!t.sponsors) out.sponsors = base.sponsors;
  return Object.freeze(out);
}

// theme by id (unknown or empty: the default); a theme object passes through
export function resolveTheme(id) {
  if (id && typeof id === 'object') return id.copy && id.pal ? id : mergeTheme(BASE, id);
  return THEMES[id] || THEMES[DEFAULT_THEME];
}

// the sponsor with this id in a theme (or null)
export function sponsorById(T, id) { return (id && T.sponsors.find((s) => s.id === id)) || null; }
