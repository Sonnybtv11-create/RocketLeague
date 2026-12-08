// Screens palette: every colour an arena display may show, as 0xRRGGBB (sRGB, what the LED is
// driven with). Team colours come from contracts.js so the screens always match the cars, goals
// and HUD. See MANUAL.md §4.
import { TEAM_COLORS } from '../../contracts.js';

const mix = (a, b, t) => {
  const r = ((a >> 16) & 255) + ((((b >> 16) & 255) - ((a >> 16) & 255)) * t);
  const g = ((a >> 8) & 255) + ((((b >> 8) & 255) - ((a >> 8) & 255)) * t);
  const bl = (a & 255) + (((b & 255) - (a & 255)) * t);
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(bl);
};
export const mixRGB = mix;
export const scaleRGB = (c, k) => mix(0, c, k);

function team(i) {
  const t = TEAM_COLORS[i];
  return {
    name: t.name,
    main: t.primary,               // floods, score boxes
    light: t.light,                // text on dark, highlights
    dark: t.dark,                  // backgrounds behind team text
    glow: t.glow,                  // frames, chevrons
    deep: mix(0x000000, t.dark, 0.55), // idle backgrounds
    hot: mix(t.light, 0xffffff, 0.55), // leading edges, flash tails
  };
}

export const PAL = Object.freeze({
  off: 0x000000,
  white: 0xffffff,
  warm: 0xfff1d6,        // "white" text on the attract loop
  grey: 0x8c93a3,
  dim: 0x2a2f3a,
  night: 0x070a12,       // dark backgrounds (slightly blue, like a lit LED field at minimum)
  gold: 0xffc83a,        // crown, MVP
  red: 0xff2e2e,         // replay dot, demolition, final seconds
  cyan: 0x2ef2ff,
  magenta: 0xff3cc8,
  lime: 0xa8ff3a,
  yellow: 0xffe14a,
  purple: 0x8a4dff,
  team: [team(0), team(1)],
});
