// Screens director: the state machine that decides what every arena display shows. It reads the
// match view and the frame's events (src/game/match.js, contracts EV) and outputs ONE active program
// for the whole arena, so every display in every arena is always in the same state (MANUAL.md §5).
//
//   base program    follows the match state: attract | countdown | live | goal | replay | matchEnd
//   transient       short event cards over `live` (and over free play's attract loop): save,
//                   epicSave, demo (with streaks), feat, nearMiss, aerial, shot, bigHit, clear,
//                   centre, firstTouch, lastMinute, and free play's goal
//   goal tags       the goal's special kind (hat trick, golden goal, aerial, long range, equaliser,
//                   go-ahead ...) decides the goal title (MANUAL.md §5)
//
// Rules:
//   * the active program is the transient while one is alive and outranks the base, else the base
//   * a transient only starts over a base it outranks; a lower-priority event is dropped (never
//     queued: stale cards are worse than none)
//   * a transient replaces another one if it has higher priority, or the same priority once the
//     current card has been up for MIN_HOLD seconds
//   * a base change that outranks the transient (goal, replay, countdown, match end) clears it
//   * the frequent cards (shot, clear, centre, aerial, bigHit, nearMiss) have a cooldown, so play
//     doesn't turn into a slideshow
//
// Pure JS (no three.js): tests in src/render/screens/tests/.
import { EV } from '../../contracts.js';

export const PRIORITY = Object.freeze({
  attract: 0, live: 10, countdown: 20, firstTouch: 21, clear: 23, centre: 23, bigHit: 26, lastMinute: 30,
  shot: 32, aerial: 34, nearMiss: 36, demo: 40, save: 45, epicSave: 46, feat: 48,
  replay: 60, goal: 80, matchEnd: 90,
});
// seconds a transient card stays up
export const DURATION = Object.freeze({
  lastMinute: 3.0, demo: 2.4, save: 2.6, epicSave: 3.2, goal: 3.0, feat: 3.0, nearMiss: 2.2, aerial: 2.0,
  shot: 2.0, bigHit: 2.4, clear: 1.8, centre: 1.8, firstTouch: 1.6,
});
// seconds before the same card may show again
export const COOLDOWN = Object.freeze({ shot: 6, clear: 8, centre: 8, aerial: 5, bigHit: 6, nearMiss: 4, firstTouch: 0 });
export const MIN_HOLD = 0.8;
export const LAST_MINUTE_SEC = 60;
export const BIG_HIT_KMH = 115;     // a touch that sends the ball this fast is a bigHit card
export const DEMO_STREAK_SEC = 4;   // demos by one player within this make a streak (DOUBLE DEMO!)
// loop lengths used when a program is forced (screens=<id>) without a fixed time
export const FORCE_LOOP = Object.freeze({
  attract: 30, live: 40, countdown: 4, lastMinute: 3, demo: 2.4, save: 2.6, epicSave: 3.2,
  replay: 8, goal: 3.2, matchEnd: 16, freeplay: 30, feat: 3, nearMiss: 2.2, aerial: 2, shot: 2, bigHit: 2.4,
  clear: 1.8, centre: 1.8, firstTouch: 1.6, overtime: 40, final: 10,
});
// goal tags, most special first (STAT kinds emitted with the goal; then the score situation)
export const GOAL_TAGS = ['hatTrick', 'overtimeGoal', 'aerialGoal', 'backwardsGoal', 'turtleGoal', 'longGoal', 'equaliser', 'goAhead'];
const FEATS = { savior: true, playmaker: true, extermination: true };
// the goal frame (sim uu): posts at |x| = 892.755, crossbar at z = 642.775, goal line |y| = 5120;
// a bounce this close to the frame with no goal is a near miss
function frameHit(pos) {
  if (!pos || Math.abs(pos.y) < 4880) return null;
  const ax = Math.abs(pos.x);
  if (ax > 1100) return null;
  if (pos.z > 520 && pos.z < 860 && ax < 1000) return 'bar';
  if (ax > 760 && pos.z < 760) return 'post';
  return null;
}

const UU_TO_KMH = 0.036; // uu/s -> km/h (1 uu = 1 cm)
export const kmh = (uuPerSec) => Math.round((uuPerSec || 0) * UU_TO_KMH);

function nameOf(mv, carId) {
  const p = mv && mv.players && mv.players.find((q) => q.carId === carId);
  return p ? p.name : null;
}
function teamStats(mv) {
  const out = [{ goals: 0, shots: 0, saves: 0, demos: 0 }, { goals: 0, shots: 0, saves: 0, demos: 0 }];
  let top = null;
  for (const p of (mv && mv.players) || []) {
    const s = out[p.team === 1 ? 1 : 0];
    s.goals += p.goals || 0; s.shots += p.shots || 0; s.saves += p.saves || 0; s.demos += p.demos || 0;
    if ((p.goals || 0) > 0 && (!top || p.goals > top.goals)) top = { name: p.name, goals: p.goals, team: p.team };
  }
  return { stats: out, top };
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
  let clock = 0;              // seconds since the director started (cooldowns, streaks)
  const lastShown = {};       // card id -> clock when it last started
  let fastest = 0;            // fastest ball speed off a touch this match (km/h)
  let goalTags = [];          // tag STATs seen while the goal state started
  let prevScores = [0, 0];    // the score before the latest goal
  let demoLog = [];           // [clock, attackerId]
  const out = { id: 'attract', t: 0, data: {}, epoch: 0, base: 'attract', transient: null, changed: true };

  function startBase(id, data) {
    base = { id, t: 0, data, epoch: ++epoch };
  }
  function startTransient(id, data, curBasePrio) {
    const p = PRIORITY[id];
    if (p <= curBasePrio) return false;                              // base outranks it: drop
    if (COOLDOWN[id] && lastShown[id] !== undefined && clock - lastShown[id] < COOLDOWN[id]) return false;
    if (trans) {
      const q = PRIORITY[trans.id];
      if (p < q || (p === q && trans.t < MIN_HOLD)) return false;     // current card wins
    }
    trans = { id, t: 0, data, epoch: ++epoch };
    lastShown[id] = clock;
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
      case 'live': {
        const { stats, top } = teamStats(mv);
        return { scores, clock: mv.clockSec, overtime: !!mv.isOvertime, otSec: mv.overtimeSec || 0, go: mv.countdown === 0, kickoffPause: !!mv.isKickoffPause, stats, top, fastest: fastest || 0 };
      }
      case 'goal':
      case 'replay': {
        const g = mv.lastGoal || { team: 0 };
        return { team: g.team, scorer: g.scorerName || null, assist: g.assistName || null, speed: kmh(g.ballSpeed), ownGoal: !!g.ownGoal, scores, overtime: !!mv.isOvertime, tag: null };
      }
      case 'matchEnd': {
        return { winner: mv.winner, mvp: nameOf(mv, mv.mvpId), mvpTeam: teamOf(mv, mv.mvpId), scores, overtime: !!mv.isOvertime };
      }
      default: return {};
    }
  }

  // the goal's tag: its most special STAT, else the score situation it made
  function goalTag(g) {
    if (g.ownGoal) return null;
    for (const k of GOAL_TAGS) if (goalTags.includes(k)) return k;
    const sc = g.scores || [0, 0];
    if (sc[0] === sc[1] && !g.overtime) return 'equaliser';
    const before = prevScores, team = g.team === 1 ? 1 : 0;
    if (before[0] === before[1] && sc[team] > sc[1 - team] && sc[0] + sc[1] > 1) return 'goAhead';
    return null;
  }

  function update(dt, mv, events) {
    dt = Math.max(0, Math.min(dt || 0, 0.25));
    const prevEpoch = out.epoch;
    clock += dt;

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
    // goal tags arrive as STAT events in the goal's frame (they may precede the state change)
    if (events) for (const e of events) if (e.type === EV.STAT && GOAL_TAGS.includes(e.kind)) goalTags.push(e.kind);
    if (id === 'attract' || id === 'matchEnd') fastest = 0;
    if (!base || base.id !== id) {
      if (id !== 'goal' && id !== 'replay' && (!base || base.id !== 'goal')) goalTags = [];
      startBase(id, mv ? baseData(id, mv) : baseData('attract', null));
      if (id === 'goal' && mv) base.data.tag = goalTag(base.data);
      if (id === 'live' || id === 'countdown') prevScores = mv ? [mv.scores[0], mv.scores[1]] : [0, 0];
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
          for (const k of ['team', 'scorer', 'assist', 'speed', 'ownGoal', 'tag']) d[k] = base.data[k];
          if (id === 'goal' && base.t < 0.5 && goalTags.length) d.tag = goalTag(d);   // late tag events
        }
        if (id === 'live' && d.go && !base.data.go) d.goT = 0;
        else if (id === 'live') d.goT = (base.data.goT ?? 9) + dt;
        base.data = d;
      }
    }
    if (id === 'live' && base.data.goT === undefined) base.data.goT = base.data.go ? 0 : 9;
    if (id === 'replay' && base.data.tag == null && goalTags.length) base.data.tag = goalTag(base.data);
    if (mv) prevCountdown = mv.countdown;

    // ---- transients from events (and the last-minute cue from the clock)
    if (trans) { trans.t += dt; if (trans.t >= DURATION[trans.id]) trans = null; }
    const basePrio = PRIORITY[id];
    const live = id === 'live' || (id === 'attract' && mv && mv.mode === 'freeplay');
    if (live && events && events.length) {
      for (const e of events) {
        const who = (cid) => ({ name: e.name || nameOf(mv, cid), team: e.team ?? teamOf(mv, cid) });
        if (e.type === EV.STAT) {
          if (e.kind === 'save' || e.kind === 'epicSave') startTransient(e.kind, who(e.carId), basePrio);
          else if (FEATS[e.kind]) startTransient('feat', { kind: e.kind, ...who(e.carId) }, basePrio);
          else if (e.kind === 'shot') startTransient('shot', who(e.carId), basePrio);
          else if (e.kind === 'aerialHit') startTransient('aerial', who(e.carId), basePrio);
          else if (e.kind === 'clear') startTransient('clear', who(e.carId), basePrio);
          else if (e.kind === 'centre') startTransient('centre', who(e.carId), basePrio);
          else if (e.kind === 'firstTouch') startTransient('firstTouch', who(e.carId), basePrio);
        } else if (e.type === EV.DEMO) {
          demoLog = demoLog.filter(([tc]) => clock - tc < DEMO_STREAK_SEC);
          demoLog.push([clock, e.attackerId]);
          const streak = demoLog.filter(([, a]) => a === e.attackerId).length;
          startTransient('demo', {
            attacker: nameOf(mv, e.attackerId), victim: nameOf(mv, e.victimId),
            team: teamOf(mv, e.attackerId), streak,
          }, basePrio);
        } else if (e.type === EV.BALL_HIT && e.ballVel) {
          const v = kmh(Math.hypot(e.ballVel.x, e.ballVel.y, e.ballVel.z));
          const record = v > fastest && fastest > 0;
          if (v > fastest) fastest = v;
          if (v >= BIG_HIT_KMH) startTransient('bigHit', { speed: v, record, ...who(e.carId) }, basePrio);
        } else if (e.type === EV.BALL_BOUNCE && e.speed > 300) {
          const what = frameHit(e.pos);
          // the attacking team: the one shooting at that goal (orange's goal is at +y)
          if (what) startTransient('nearMiss', { what, team: e.pos.y > 0 ? 0 : 1, name: null }, basePrio);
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
    const prog = id === 'freeplay' ? 'attract' : id === 'overtime' || id === 'final' ? 'live' : id;
    forced = { id: prog, t: fixed ? Number(m[3]) : 0, fixed, epoch: ++epoch, dataFn: sampleData(id, team) };
  }

  return { update, force, get state() { return out; } };
}

// Synthetic data for forced programs (screenshots, the preview tool). Extra ids: overtime / final
// (live in overtime / the final seconds), goal tags as goal:<team>:<tag> are not supported; use
// sampleData('goal', team, tag) in tools.
export function sampleData(id, team = 0, tag = null) {
  const scores = team === 0 ? [3, 2] : [2, 3];
  const stats = [{ goals: 3, shots: 7, saves: 2, demos: 1 }, { goals: 2, shots: 5, saves: 4, demos: 3 }];
  const top = { name: 'NOVA', goals: 2, team: 0 };
  switch (id) {
    case 'attract': return () => ({ freeplay: false });
    case 'freeplay': return () => ({ freeplay: true });
    case 'countdown': return (t) => {
      const k = Math.min(3, Math.floor(t)); // 0..1 -> 3, 1..2 -> 2, 2..3 -> 1, 3..4 -> GO (live)
      return { n: 3 - k > 0 ? 3 - k : 0, tn: t - k, overtime: false, scores };
    };
    case 'live': return (t) => ({ scores, clock: Math.max(0, 187 - t), overtime: false, otSec: 0, go: t < 1, goT: t, kickoffPause: false, stats, top, fastest: 131 });
    case 'overtime': return (t) => ({ scores: [2, 2], clock: 0, overtime: true, otSec: 24 + t, go: false, goT: 9, kickoffPause: false, stats, top, fastest: 131 });
    case 'final': return (t) => ({ scores, clock: Math.max(0.01, 10 - t), overtime: false, otSec: 0, go: false, goT: 9, kickoffPause: false, stats, top, fastest: 131 });
    case 'goal': return () => ({ team, scorer: 'NOVA', assist: 'BLITZ', speed: 112, ownGoal: false, scores, tag });
    case 'replay': return () => ({ team, scorer: 'NOVA', assist: 'BLITZ', speed: 112, ownGoal: false, scores, tag });
    case 'matchEnd': return () => ({ winner: team, mvp: 'NOVA', mvpTeam: team, scores, overtime: false });
    case 'save': return () => ({ name: 'COMET', team });
    case 'epicSave': return () => ({ name: 'COMET', team });
    case 'demo': return () => ({ attacker: 'VIPER', victim: 'ROOK', team, streak: 1 });
    case 'lastMinute': return () => ({});
    case 'feat': return () => ({ kind: 'savior', name: 'COMET', team });
    case 'nearMiss': return () => ({ what: 'post', team, name: null });
    case 'aerial': case 'shot': case 'clear': case 'centre': case 'firstTouch': return () => ({ name: 'NOVA', team });
    case 'bigHit': return () => ({ name: 'NOVA', team, speed: 142, record: true });
    default: return () => ({});
  }
}
