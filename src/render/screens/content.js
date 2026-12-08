// Content surfaces: one native-resolution framebuffer per group of identical displays, running the
// active program. Pure JS (Node-safe): screens.js uploads the pixels, tests and the preview tool use
// it directly.
//
// Layout of a surface: two variant rows stacked vertically, each W x H LEDs.
//   variant 0 = as seen at / from the blue half, variant 1 = orange half (MANUAL.md §2).
// Loop kinds (ribbon, board) repeat their W-LED-wide row along the display (W <= 1024).
import { Surface } from './raster.js';
import { PROGRAMS, isLoopKind, FPS } from './programs.js';
import { PAL } from './palette.js';

export class ContentSurface {
  constructor(kind, W, H, { zones = 1 } = {}) {
    this.kind = kind; this.W = W; this.H = H;
    this.loop = isLoopKind(kind);
    this.S = new Surface(W, H * 2);
    this.zones = zones;
    this.key = null;
    this.fx = null;
    this.sinceDraw = 1e9;
    this.dirty = false;          // drawn but not uploaded yet
    // linear average colour per variant and zone: avg[v][z] = [r, g, b]
    this.avg = [0, 1].map(() => Array.from({ length: zones }, () => [0, 0, 0]));
    this.draws = 0;
    this.fps = FPS;              // redraw cap (screens.js lowers it on Low)
  }

  // Run the program for this frame. Redraws only if the picture changed, and at most `fps` times a
  // second unless `force` (the program itself switched: that frame must show at once so countdowns
  // and goals stay in sync). Returns true if the pixels changed.
  step(state, dt, force = false) {
    const prog = PROGRAMS[state.id] || PROGRAMS.attract;
    const fx = prog.fx(this.kind, state);
    this.fx = fx;
    this.sinceDraw += dt;
    const key = `${state.id}|${state.epoch}|${fx.key}`;
    if (key === this.key) return false;
    if (!force && this.sinceDraw < 1 / this.fps - 1e-4) return false;
    this.key = key;
    this.sinceDraw = 0;
    this.draw(prog, state, fx);
    return true;
  }

  draw(prog, state, fx) {
    const { S, W, H } = this;
    for (let v = 0; v < 2; v++) {
      if (v === 1 && fx.same) { S.data.copyWithin(W * H * 4, 0, W * H * 4); break; }
      S.view(0, v * H, W, H);
      try {
        prog.draw({ S, W, H, kind: this.kind, t: state.t, d: state.data, v, P: PAL });
      } catch (e) {
        S.clear(0);
        if (typeof console !== 'undefined') console.warn('[screens] program', state.id, 'failed:', e);
      }
      S.resetView();
    }
    this.computeAverages();
    S.version++;
    this.dirty = true;
    this.draws++;
  }

  computeAverages() {
    const { S, W, H, zones } = this;
    const stride = Math.max(2, Math.round(Math.sqrt(W * H / 2048))); // ~2k samples per variant
    for (let v = 0; v < 2; v++) {
      for (let z = 0; z < zones; z++) {
        const x0 = Math.floor(z * W / zones), x1 = Math.floor((z + 1) * W / zones);
        S.average(x0, v * H, x1 - x0, H, stride, this.avg[v][z]);
      }
    }
  }

  // average over all zones of a variant
  mean(v, out = [0, 0, 0]) {
    out[0] = out[1] = out[2] = 0;
    for (const a of this.avg[v]) { out[0] += a[0]; out[1] += a[1]; out[2] += a[2]; }
    const n = this.avg[v].length;
    out[0] /= n; out[1] /= n; out[2] /= n;
    return out;
  }
}
