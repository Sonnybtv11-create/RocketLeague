// Screens director: the state machine that decides what every arena display shows. It reads the
// match view and the frame's events (src/game/match.js, contracts EV) and outputs ONE active program
// for the whole arena, so every display in every arena is always in the same state (MANUAL.md §5).
//
//   base program    follows the match state: attract | countdown | live | goal | replay | matchEnd
//   transient       short event cards over `live` (and over free play's attract loop):
//                   save, epicSave, demo, lastMinute, and free play's goal
//
// Rules:
//   * the active program is the transient while one is alive and outranks the base, else the base
//   * a transient only starts over a base it outranks; a lower-priority event is dropped (never
//     queued: stale cards are worse than none)
//   * a transient replaces another one if it has higher priority, or the same priority once the
//     current card has been up for MIN_HOLD seconds
//   * a base change that outranks the transient (goal, replay, countdown, match end) clears it
//
// Pure JS (no three.js): tests in src/render/screens/tests/.
import { EV } from '../../contracts.js';

export const PRIORITY = Object.freeze({
  attract: 0, live: 10, countdown: 20, lastMinute: 30, demo: 40, save: 45, epicSave: 46,
  replay: 60, goal: 80, matchEnd: 90,
});
// seconds a transient card stays up
export const DURATION = Object.freeze({ lastMinute: 3.0, demo: 2.4, save: 2.6, epicSave: 3.2, goal: 3.0 });
export const MIN_HOLD = 0.8;
export const LAST_MINUTE_SEC = 60;
// loop lengths used when a program is forced (screens=<id>) without a fixed time
export const FORCE_LOOP = Object.freeze({
  attract: 24, live: 8, countdown: 4, lastMinute: 3, demo: 2.4, save: 2.6, epicSave: 3.2,
  replay: 8, goal: 3.2, matchEnd: 12, freeplay: 24,
});

const UU_TO_KMH = 0.036; // uu/s -> km/h (1 uu = 1 cm)
export const kmh = (uuPerSec) => Math.round((uuPerSec || 0) * UU_TO_KMH);

function nameOf(mv, carId) {
  const p = mv && mv.players && mv.players.find((q) => q.carId === carId);
  return p ? p.name : null;
}
function teamOf(mv, carId) {
  const p = mv && mv.players && mv.players.find((q) => q.carId === carId);
  return p ? p.team : 0;
}

export function createDirector() {
  let base = null;            // { id, t, data, epoch }
  let trans = null;           // { id, t, data, epoch }
  let epoch = 0;
  let prevClock = null, prevCountdown = -2;
  let forced = null;          // { id, data, t, fixed }
  const out = { id: 'attract', t: 0, data: {}, epoch: 0, base: 'attract', transient: null, changed: true };

  function startBase(id, data) {
    base = { id, t: 0, data, epoch: ++epoch };
  }
  function startTransient(id, data, curBasePrio) {
    const p = PRIORITY[id];
    if (p <= curBasePrio) return false;                              // base outranks it: drop
    if (trans) {
      const q = PRIORITY[trans.id];
      if (p < q || (p === q && trans.t < MIN_HOLD)) return false;     // current card wins
    }
    trans = { id, t: 0, data, epoch: ++epoch };
    return true;
  }

  function baseFor(mv) {
    if (!mv) return 'attract';
    if (mv.mode === 'freeplay') return 'attract';
    switch (mv.state) {
      case 'countdown': return 'countdown';
      case 'goal': return 'goal';
      case 'replay': return 'replay';
      case 'ended': return 'matchEnd';
      default: return 'live';
    }
  }

  function baseData(id, mv) {
    const scores = mv ? [mv.scores[0], mv.scores[1]] : [0, 0];
    switch (id) {
      case 'attract': return { freeplay: !!(mv && mv.mode === 'freeplay') };
      case 'countdown': return { n: mv.countdown, tn: 0, overtime: !!mv.isOvertime, scores };
      case 'live': return { scores, clock: mv.clockSec, overtime: !!mv.isOvertime, otSec: mv.overtimeSec || 0, go: mv.countdown === 0, kickoffPause: !!mv.isKickoffPause };
      case 'goal':
      case 'replay': {
        const g = mv.lastGoal || { team: 0 };
        return { team: g.team, scorer: g.scorerName || null, assist: g.assistName || null, speed: kmh(g.ballSpeed), ownGoal: !!g.ownGoal, scores, overtime: !!mv.isOvertime };
      }
      case 'matchEnd': {
        return { winner: mv.winner, mvp: nameOf(mv, mv.mvpId), mvpTeam: teamOf(mv, mv.mvpId), scores, overtime: !!mv.isOvertime };
      }
      default: return {};
    }
  }

  function update(dt, mv, events) {
    dt = Math.max(0, Math.min(dt || 0, 0.25));
    const prevEpoch = out.epoch;

    if (forced) {
      if (!forced.fixed) {
        forced.t += dt;
        const L = FORCE_LOOP[forced.id] || 8;
        if (forced.t >= L) { forced.t -= L; forced.epoch = ++epoch; }
      }
      out.id = forced.id; out.t = forced.t; out.data = forced.dataFn(forced.t); out.epoch = forced.epoch;
      out.base = forced.id; out.transient = null; out.changed = out.epoch !== prevEpoch;
      return out;
    }

    // ---- base program from the match state
    const id = baseFor(mv);
    let beat = false;   // a new countdown number: redraw this very frame
    if (!base || base.id !== id) {
      startBase(id, mv ? baseData(id, mv) : baseData('attract', null));
      if (PRIORITY[id] >= (trans ? PRIORITY[trans.id] : -1)) trans = null;
      prevCountdown = -2;
    } else {
      base.t += dt;
      if (mv) {
        const d = baseData(id, mv);
        if (id === 'countdown') {
          // stay in sync with the real countdown: a new number restarts its own animation
          d.tn = mv.countdown === prevCountdown ? base.data.tn + dt : 0;
          if (mv.countdown !== prevCountdown) beat = true;
        }
        if (id === 'goal' || id === 'replay') { // the goal facts are frozen at the goal
          for (const k of ['team', 'scorer', 'assist', 'speed', 'ownGoal']) d[k] = base.data[k];
        }
        if (id === 'live' && d.go && !base.data.go) d.goT = 0;
        else if (id === 'live') d.goT = (base.data.goT ?? 9) + dt;
        base.data = d;
      }
    }
    if (id === 'live' && base.data.goT === undefined) base.data.goT = base.data.go ? 0 : 9;
    if (mv) prevCountdown = mv.countdown;

    // ---- transients from events (and the last-minute cue from the clock)
    if (trans) { trans.t += dt; if (trans.t >= DURATION[trans.id]) trans = null; }
    const basePrio = PRIORITY[id];
    const live = id === 'live' || (id === 'attract' && mv && mv.mode === 'freeplay');
    if (live && events && events.length) {
      for (const e of events) {
        if (e.type === EV.STAT && (e.kind === 'save' || e.kind === 'epicSave')) {
          startTransient(e.kind, { name: e.name || nameOf(mv, e.carId), team: e.team ?? teamOf(mv, e.carId) }, basePrio);
        } else if (e.type === EV.DEMO) {
          startTransient('demo', {
            attacker: nameOf(mv, e.attackerId), victim: nameOf(mv, e.victimId),
            team: teamOf(mv, e.attackerId),
          }, basePrio);
        } else if (e.type === EV.GOAL && mv && mv.mode === 'freeplay') {
          // free play has no goal state: the celebration is a transient card
          startTransient('goal', {
            team: e.team, scorer: e.scorerName || nameOf(mv, e.scorerId), assist: null,
            speed: kmh(e.ballSpeed), ownGoal: false, scores: [0, 0], freeplay: true,
          }, basePrio);
        }
      }
    }
    if (id === 'live' && mv && !mv.isOvertime) {
      const c = mv.clockSec;
      if (prevClock !== null && prevClock > LAST_MINUTE_SEC && c <= LAST_MINUTE_SEC && c > 0) startTransient('lastMinute', {}, basePrio);
      prevClock = c;
    } else prevClock = mv && mv.state === 'countdown' ? mv.clockSec : null;

    const act = trans && PRIORITY[trans.id] > basePrio ? trans : base;
    out.id = act.id; out.t = act.t; out.data = act.data; out.epoch = act.epoch;
    out.base = base.id; out.transient = trans ? trans.id : null;
    out.changed = out.epoch !== prevEpoch || beat;
    return out;
  }

  // Dev / screenshot override: "goal:1@1.2" -> program goal, team 1, frozen at t = 1.2 s.
  // "countdown" -> countdown looping; "live:0" etc. null clears it.
  function force(spec) {
    if (!spec) { forced = null; return; }
    const m = /^(\w+)(?::(\d))?(?:@([\d.]+))?$/.exec(String(spec));
    if (!m || !(m[1] in FORCE_LOOP)) { forced = null; return; }
    const id = m[1], team = m[2] !== undefined ? Number(m[2]) : 0;
    const fixed = m[3] !== undefined;
    forced = { id: id === 'freeplay' ? 'attract' : id, t: fixed ? Number(m[3]) : 0, fixed, epoch: ++epoch, dataFn: sampleData(id, team) };
  }

  return { update, force, get state() { return out; } };
}

// Synthetic data for forced programs (screenshots, the preview tool)
export function sampleData(id, team = 0) {
  const scores = team === 0 ? [3, 2] : [2, 3];
  switch (id) {
    case 'attract': return () => ({ freeplay: false });
    case 'freeplay': return () => ({ freeplay: true });
    case 'countdown': return (t) => {
      const k = Math.min(3, Math.floor(t)); // 0..1 -> 3, 1..2 -> 2, 2..3 -> 1, 3..4 -> GO (live)
      return { n: 3 - k > 0 ? 3 - k : 0, tn: t - k, overtime: false, scores };
    };
    case 'live': return (t) => ({ scores, clock: Math.max(0, 187 - t), overtime: false, otSec: 0, go: t < 1, goT: t, kickoffPause: false });
    case 'goal': return () => ({ team, scorer: 'NOVA', assist: 'BLITZ', speed: 112, ownGoal: false, scores });
    case 'replay': return () => ({ team, scorer: 'NOVA', assist: 'BLITZ', speed: 112, ownGoal: false, scores });
    case 'matchEnd': return () => ({ winner: team, mvp: 'NOVA', mvpTeam: team, scores, overtime: false });
    case 'save': return () => ({ name: 'COMET', team });
    case 'epicSave': return () => ({ name: 'COMET', team });
    case 'demo': return () => ({ attacker: 'VIPER', victim: 'ROOK', team });
    case 'lastMinute': return () => ({});
    default: return () => ({});
  }
}
