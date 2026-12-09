// Arena screens: state machine, timings and content tests (Node, no browser).
//   node --test src/render/screens/tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirector, PRIORITY, DURATION, MIN_HOLD, LAST_MINUTE_SEC, COOLDOWN, BIG_HIT_KMH, kmh, sampleData } from '../director.js';
import { ContentSurface } from '../content.js';
import { PROGRAMS, GOAL_T, FPS, AD_ROT, pick } from '../programs.js';
import { THEMES, resolveTheme, mergeTheme, BASE } from '../themes/index.js';
import { drawAd, adFrame, INTRO } from '../ads.js';
import { createScreens } from '../screens.js';
import { screenMounts } from '../../env/stadiumMesh.js';
import { DISPLAY, SMALL, MEDIUM, textWidth } from '../fonts.js';
import { Surface } from '../raster.js';
import { EV } from '../../../contracts.js';

const DT = 1 / 60;
const players = [
  { carId: 0, name: 'Nova', team: 0 }, { carId: 1, name: 'Blitz', team: 0 },
  { carId: 2, name: 'Viper', team: 1 }, { carId: 3, name: 'Rook', team: 1 },
];
function mv(over = {}) {
  return {
    mode: 'exhibition', state: 'playing', clockSec: 200, isOvertime: false, overtimeSec: 0, countdown: -1,
    scores: [0, 0], players, lastGoal: null, winner: null, mvpId: null, isKickoffPause: false, ...over,
  };
}
function run(d, seconds, view, events) {
  let st;
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) st = d.update(DT, view, i === 0 ? events : []);
  return st;
}

test('no match: attract loop', () => {
  const d = createDirector();
  const st = d.update(DT, null, []);
  assert.equal(st.id, 'attract');
  assert.equal(st.data.freeplay, false);
  assert.equal(d.update(DT, mv({ mode: 'freeplay' }), []).data.freeplay, true);
});

test('countdown follows the match countdown and restarts each number', () => {
  const d = createDirector();
  let st = d.update(DT, mv({ state: 'countdown', countdown: 3 }), []);
  assert.equal(st.id, 'countdown'); assert.equal(st.data.n, 3); assert.equal(st.data.tn, 0);
  st = run(d, 0.5, mv({ state: 'countdown', countdown: 3 }));
  assert.ok(Math.abs(st.data.tn - 0.5) < 0.02, `tn ${st.data.tn}`);
  st = d.update(DT, mv({ state: 'countdown', countdown: 2 }), []);
  assert.equal(st.data.n, 2); assert.equal(st.data.tn, 0, 'a new number restarts its animation');
  assert.equal(st.changed, true, 'a new number forces an immediate redraw');
  // GO: the match goes to playing with countdown 0 for a second
  st = d.update(DT, mv({ state: 'playing', countdown: 0 }), [{ type: EV.KICKOFF_GO }]);
  assert.equal(st.id, 'live'); assert.equal(st.data.go, true); assert.equal(st.data.goT, 0);
  st = run(d, 0.5, mv({ state: 'playing', countdown: 0 }));
  assert.ok(st.data.goT > 0.45 && st.data.goT < 0.55);
});

test('goal state shows the goal program with frozen goal facts', () => {
  const d = createDirector();
  run(d, 1, mv());
  const g = { team: 1, scorerId: 2, scorerName: 'Viper', assistId: 3, assistName: 'Rook', ballSpeed: 3000, ownGoal: false };
  let st = d.update(DT, mv({ state: 'goal', scores: [0, 1], lastGoal: g }), [{ type: EV.GOAL, team: 1, scorerId: 2, ballSpeed: 3000 }]);
  assert.equal(st.id, 'goal'); assert.equal(st.t, 0); assert.equal(st.changed, true);
  assert.equal(st.data.team, 1); assert.equal(st.data.scorer, 'Viper'); assert.equal(st.data.assist, 'Rook');
  assert.equal(st.data.speed, 108, '3000 uu/s = 108 km/h');
  st = run(d, 2, mv({ state: 'goal', scores: [0, 1], lastGoal: { ...g, scorerName: 'changed' } }));
  assert.equal(st.data.scorer, 'Viper', 'facts are frozen at the goal');
  assert.ok(Math.abs(st.t - 2) < 0.03);
  st = d.update(DT, mv({ state: 'replay', scores: [0, 1], lastGoal: g }), [{ type: EV.REPLAY_START }]);
  assert.equal(st.id, 'replay'); assert.equal(st.data.team, 1);
  assert.equal(kmh(2777.8), 100);
});

test('event cards: priorities, minimum hold, durations', () => {
  assert.ok(PRIORITY.save > PRIORITY.demo && PRIORITY.epicSave > PRIORITY.save && PRIORITY.goal > PRIORITY.epicSave);
  const d = createDirector();
  run(d, 0.5, mv());
  let st = d.update(DT, mv(), [{ type: EV.DEMO, attackerId: 2, victimId: 0 }]);
  assert.equal(st.id, 'demo'); assert.equal(st.data.attacker, 'Viper'); assert.equal(st.data.victim, 'Nova'); assert.equal(st.data.team, 1);
  // a second demo inside the minimum hold is dropped
  st = d.update(DT, mv(), [{ type: EV.DEMO, attackerId: 0, victimId: 2 }]);
  assert.equal(st.data.attacker, 'Viper');
  // ...but replaces the card once it has been up MIN_HOLD
  run(d, MIN_HOLD, mv());
  st = d.update(DT, mv(), [{ type: EV.DEMO, attackerId: 0, victimId: 2 }]);
  assert.equal(st.data.attacker, 'Nova');
  // a save (higher priority) replaces a demo at once
  st = d.update(DT, mv(), [{ type: EV.STAT, kind: 'save', carId: 3, name: 'Rook', team: 1 }]);
  assert.equal(st.id, 'save'); assert.equal(st.data.name, 'Rook');
  // a demo (lower) during a save is dropped, not queued
  st = d.update(DT, mv(), [{ type: EV.DEMO, attackerId: 0, victimId: 2 }]);
  assert.equal(st.id, 'save');
  st = run(d, DURATION.save, mv());
  assert.equal(st.id, 'live', 'cards expire back to live, nothing queued');
});

test('cards never show over goal, replay, countdown or match end; a goal clears a card', () => {
  const d = createDirector();
  run(d, 0.2, mv());
  d.update(DT, mv(), [{ type: EV.STAT, kind: 'epicSave', carId: 0, name: 'Nova', team: 0 }]);
  let st = d.update(DT, mv({ state: 'goal', lastGoal: { team: 0, scorerName: 'Nova', ballSpeed: 2000 } }), []);
  assert.equal(st.id, 'goal'); assert.equal(st.transient, null);
  st = d.update(DT, mv({ state: 'goal', lastGoal: { team: 0 } }), [{ type: EV.DEMO, attackerId: 2, victimId: 1 }]);
  assert.equal(st.id, 'goal'); assert.equal(st.transient, null, 'demo during the celebration is dropped');
  st = d.update(DT, mv({ state: 'countdown', countdown: 3 }), [{ type: EV.STAT, kind: 'save', carId: 0, name: 'Nova', team: 0 }]);
  assert.equal(st.id, 'countdown');
});

test('last minute cue fires once when the clock crosses 60 s, never in overtime', () => {
  const d = createDirector();
  d.update(DT, mv({ state: 'countdown', countdown: 1, clockSec: 61 }), []);
  run(d, 0.5, mv({ clockSec: 60.6 }));
  let st = d.update(DT, mv({ clockSec: 59.99 }), []);
  assert.equal(st.id, 'lastMinute');
  st = run(d, DURATION.lastMinute + 0.1, mv({ clockSec: 56 }));
  assert.equal(st.id, 'live');
  const d2 = createDirector();
  run(d2, 0.2, mv({ isOvertime: true, clockSec: 0 }));
  st = d2.update(DT, mv({ isOvertime: true, clockSec: 0, overtimeSec: 61 }), []);
  assert.equal(st.id, 'live');
  assert.equal(LAST_MINUTE_SEC, 60);
});

test('match end: winner, MVP name, final score', () => {
  const d = createDirector();
  const st = d.update(DT, mv({ state: 'ended', scores: [2, 3], winner: 1, mvpId: 2 }), [{ type: EV.MATCH_END, winner: 1 }]);
  assert.equal(st.id, 'matchEnd'); assert.equal(st.data.winner, 1); assert.equal(st.data.mvp, 'Viper'); assert.equal(st.data.mvpTeam, 1);
  assert.deepEqual(st.data.scores, [2, 3]);
});

test('free play goals celebrate as a card over the attract loop', () => {
  const d = createDirector();
  run(d, 0.3, mv({ mode: 'freeplay' }));
  const st = d.update(DT, mv({ mode: 'freeplay' }), [{ type: EV.GOAL, team: 0, scorerId: 0, ballSpeed: 2500 }]);
  assert.equal(st.id, 'goal'); assert.equal(st.data.freeplay, true); assert.equal(st.data.scorer, 'Nova'); assert.equal(st.data.speed, 90);
  assert.equal(run(d, DURATION.goal + 0.1, mv({ mode: 'freeplay' })).id, 'attract');
});

test('forced programs (dev override)', () => {
  const d = createDirector();
  d.force('goal:1@1.2');
  let st = d.update(DT, mv(), []);
  assert.equal(st.id, 'goal'); assert.equal(st.data.team, 1); assert.equal(st.t, 1.2);
  st = d.update(DT, mv(), []);
  assert.equal(st.t, 1.2, 'a fixed time stays frozen');
  d.force('countdown');
  st = run(d, 1.5, null);
  assert.equal(st.id, 'countdown'); assert.equal(st.data.n, 2);
  d.force(null);
  assert.equal(d.update(DT, null, []).id, 'attract');
  d.force('bogus');
  assert.equal(d.update(DT, null, []).id, 'attract', 'unknown specs are ignored');
});

test('content: redraws only when the picture changes, at most 30 Hz unless forced', () => {
  const cs = new ContentSurface('jumbo', 64, 36, { zones: 3 });
  const st = { id: 'live', t: 0, epoch: 1, data: { scores: [1, 0], clock: 100, overtime: false, otSec: 0, go: false, goT: 9 } };
  assert.equal(cs.step(st, DT, true), true);
  assert.equal(cs.step(st, DT), false, 'same picture: no redraw');
  st.data = { ...st.data, clock: 99 };
  assert.equal(cs.step(st, 0.001), false, 'throttled to 30 Hz');
  assert.equal(cs.step(st, 1 / FPS), true);
  st.data = { ...st.data, clock: 98 };
  assert.equal(cs.step(st, 0.001, true), true, 'forced redraw (program switch / new countdown number)');
  assert.equal(cs.draws, 3);
});

test('programs draw every kind at many sizes without errors', () => {
  const sizes = { jumbo: [[640, 360], [480, 270]], tower: [[50, 200], [120, 450]], ribbon: [[1024, 30], [1024, 90]], band: [[1024, 59], [1024, 20]], board: [[666, 59], [267, 53], [800, 80]] };
  const data = {
    attract: { freeplay: false }, countdown: { n: 2, tn: 0.3, overtime: true, scores: [1, 2] },
    live: { scores: [10, 9], clock: 7.5, overtime: false, otSec: 0, go: false, goT: 9 },
    goal: { team: 1, scorer: 'A VERY LONG PLAYER NAME', assist: 'X', speed: 143, ownGoal: false, scores: [1, 2] },
    replay: { team: 0, scorer: null, assist: null, speed: 0, ownGoal: true, scores: [0, 0] },
    save: { name: 'Nova', team: 0 }, epicSave: { name: 'Nova', team: 1 }, demo: { attacker: 'a', victim: 'b', team: 1 },
    lastMinute: {}, matchEnd: { winner: null, mvp: null, scores: [3, 3] },
    shot: { name: 'Nova', team: 0 }, aerial: { name: 'A VERY LONG PLAYER NAME', team: 1 }, clear: { name: 'x', team: 0 },
    centre: { name: null, team: 1 }, firstTouch: { name: 'Nova', team: 0 }, bigHit: { name: 'Nova', team: 1, speed: 199, record: true },
    nearMiss: { what: 'bar', team: 0, name: null }, feat: { kind: 'extermination', name: 'Viper', team: 1 },
  };
  data.goalTagged = { ...data.goal, tag: 'overtimeGoal' };
  // content.js catches draw errors (a broken program must not take the game down) and warns:
  // here any such warning fails the test
  const warns = [];
  const warn0 = console.warn;
  console.warn = (...a) => warns.push(a.map(String).join(' '));
  try {
  for (const theme of Object.values(THEMES)) for (const [name, d] of Object.entries(data)) {
    const id = name === 'goalTagged' ? 'goal' : name;
    for (const [kind, list] of Object.entries(sizes)) {
      for (const [w, h] of list) {
        for (const t of [0, 0.05, 0.3, 1.2, 2.5, 7, 13, 27]) {
          const cs = new ContentSurface(kind, w, h, { slots: kind === 'board' ? 2 : 1, theme });
          cs.step({ id, t, epoch: 1, data: d }, DT, true);
          const lum = cs.mean(0).reduce((a, b) => a + b, 0);
          assert.ok(Number.isFinite(lum), `${theme.id}/${name}/${kind} ${w}x${h} t=${t}`);
          assert.deepEqual(warns, [], `${theme.id}/${name}/${kind} ${w}x${h} t=${t}`);
        }
      }
    }
  }
  } finally { console.warn = warn0; }
});

test('goal timeline: white flash first, then the team flood', () => {
  const cs = new ContentSurface('jumbo', 160, 90, { zones: 3 });
  cs.step({ id: 'goal', t: 0.05, epoch: 1, data: { team: 0, scorer: 'N', speed: 100, scores: [1, 0] } }, DT, true);
  assert.equal(cs.S.get(80, 45), 0xffffff, 'flash frame is white');
  assert.ok(cs.fx.flash > 0.3);
  cs.step({ id: 'goal', t: 0.6, epoch: 1, data: { team: 0, scorer: 'N', speed: 100, scores: [1, 0] } }, DT, true);
  const [r, , b] = cs.mean(0);
  assert.ok(b > r * 2, 'blue goal floods blue');
  const rib = new ContentSurface('ribbon', 1024, 60);
  rib.step({ id: 'goal', t: 0.5, epoch: 1, data: { team: 1, scorer: 'N', speed: 100, scores: [0, 1] } }, DT, true);
  assert.equal(rib.fx.sweep.team, 1);
  assert.ok(rib.fx.sweep.progress > 0 && rib.fx.sweep.progress < 1 && rib.fx.sweep.mix === 1);
  rib.step({ id: 'goal', t: GOAL_T.sweepOut + 0.1, epoch: 1, data: { team: 1, scorer: 'N', speed: 100, scores: [0, 1] } }, DT, true);
  assert.equal(rib.fx.sweep.mix, 0, 'sweep has handed over to the ticker');
});

test('fonts and raster', () => {
  for (const [ch, g] of DISPLAY.glyphs) assert.equal(g.h, 8, `DISPLAY ${ch}`);
  for (const [ch, g] of SMALL.glyphs) assert.equal(g.h, 7, `SMALL ${ch}`);
  assert.equal(MEDIUM.h, 14);
  assert.equal(textWidth(SMALL, 'AB'), 11);
  assert.equal(textWidth(DISPLAY, 'GO', 3), (6 + 1 + 6) * 3);
  const s = new Surface(20, 10);
  s.clear(0x102030);
  assert.equal(s.get(5, 5), 0x102030);
  s.text(SMALL, 'I', 0, 0, { color: 0xffffff });
  assert.equal(s.get(1, 3), 0xffffff);
  assert.equal(s.get(0, 3), 0x102030);
  const avg = s.average(0, 0, 20, 10, 1);
  assert.ok(avg[2] > avg[0]);
});

test('every program exists and the GOAL timings are ordered', () => {
  for (const id of Object.keys(PRIORITY)) assert.ok(PROGRAMS[id], id);
  assert.ok(GOAL_T.flash < GOAL_T.slam && GOAL_T.slam < GOAL_T.card && GOAL_T.sweepEnd < GOAL_T.sweepOut);
  assert.ok(GOAL_T.card < DURATION.goal, 'scorer card shows inside the 3 s celebration');
});

// ---------------------------------------------------------------- reactive events, themes, boards

test('new event cards: shot, aerial, clear, centre, first touch, feats', () => {
  const d = createDirector();
  run(d, 0.5, mv());
  const stat = (kind, carId = 0) => ({ type: EV.STAT, kind, carId, name: players[carId].name, team: players[carId].team });
  let st = d.update(DT, mv(), [stat('firstTouch', 2)]);
  assert.equal(st.id, 'firstTouch'); assert.equal(st.data.name, 'Viper'); assert.equal(st.data.team, 1);
  st = d.update(DT, mv(), [stat('shot')]);
  assert.equal(st.id, 'shot', 'a shot outranks a first-touch card at once');
  st = d.update(DT, mv(), [stat('aerialHit', 1)]);
  assert.equal(st.id, 'aerial');
  // feats outrank saves: a third save emits save + savior in one frame -> the savior card
  st = d.update(DT, mv(), [stat('save', 3), stat('savior', 3)]);
  assert.equal(st.id, 'feat'); assert.equal(st.data.kind, 'savior'); assert.equal(st.data.name, 'Rook');
  st = run(d, DURATION.feat + 0.05, mv());
  assert.equal(st.id, 'live');
  st = d.update(DT, mv(), [stat('clear', 2)]);
  assert.equal(st.id, 'clear');
});

test('frequent cards have cooldowns', () => {
  const d = createDirector();
  run(d, 0.5, mv());
  const shot = { type: EV.STAT, kind: 'shot', carId: 0 };
  assert.equal(d.update(DT, mv(), [shot]).id, 'shot');
  run(d, DURATION.shot + 0.1, mv());
  assert.equal(d.update(DT, mv(), [shot]).id, 'live', 'inside the cooldown: dropped');
  run(d, COOLDOWN.shot, mv());
  assert.equal(d.update(DT, mv(), [shot]).id, 'shot', 'after the cooldown: shown again');
});

test('big hits: speed card above the threshold, fastest of the match in the live data', () => {
  const d = createDirector();
  run(d, 0.5, mv());
  const hit = (kmhV, carId = 0) => ({ type: EV.BALL_HIT, carId, ballVel: { x: kmhV / 0.036, y: 0, z: 0 } });
  let st = d.update(DT, mv(), [hit(BIG_HIT_KMH - 20)]);
  assert.equal(st.id, 'live');
  st = d.update(DT, mv(), []);
  assert.equal(st.data.fastest, BIG_HIT_KMH - 20);
  st = d.update(DT, mv(), [hit(150, 2)]);
  assert.equal(st.id, 'bigHit'); assert.equal(st.data.speed, 150); assert.equal(st.data.record, true); assert.equal(st.data.name, 'Viper');
});

test('near misses: a bounce off the post or bar; not off the back wall or the floor', () => {
  const bounce = (x, y, z) => ({ type: EV.BALL_BOUNCE, pos: { x, y, z }, speed: 900 });
  const at = (ev) => { const d = createDirector(); run(d, 0.5, mv()); return d.update(DT, mv(), [ev]); };
  let st = at(bounce(980, 5050, 300));
  assert.equal(st.id, 'nearMiss'); assert.equal(st.data.what, 'post'); assert.equal(st.data.team, 0, 'blue attacks the +y goal');
  st = at(bounce(200, -5060, 740));
  assert.equal(st.data.what, 'bar'); assert.equal(st.data.team, 1);
  assert.equal(at(bounce(2000, 5050, 300)).id, 'live', 'back wall beside the goal');
  assert.equal(at(bounce(0, 4000, 93)).id, 'live', 'floor in front of the goal');
});

test('demo streaks: the same attacker twice in a few seconds is a DOUBLE DEMO', () => {
  const d = createDirector();
  run(d, 0.5, mv());
  let st = d.update(DT, mv(), [{ type: EV.DEMO, attackerId: 2, victimId: 0 }]);
  assert.equal(st.data.streak, 1);
  run(d, 1, mv());
  st = d.update(DT, mv(), [{ type: EV.DEMO, attackerId: 2, victimId: 1 }]);
  assert.equal(st.data.streak, 2);
  const cs = new ContentSurface('jumbo', 320, 180);
  cs.step(st, DT, true);
  assert.equal(cs.fx.key.startsWith('demo'), true);
});

test('goal tags: special STATs first, then equaliser / go-ahead from the score', () => {
  const goal = (scores, tags = [], over = {}) => {
    const d = createDirector();
    run(d, 0.2, mv({ scores: over.before || [0, 0] }));
    return d.update(DT, mv({ state: 'goal', scores, lastGoal: { team: 0, scorerName: 'Nova', ballSpeed: 3000 }, ...over.mv }),
      tags.map((k) => ({ type: EV.STAT, kind: k, carId: 0 })));
  };
  assert.equal(goal([1, 0], ['longGoal', 'hatTrick']).data.tag, 'hatTrick');
  assert.equal(goal([1, 0], ['aerialGoal']).data.tag, 'aerialGoal');
  assert.equal(goal([2, 2], [], { before: [1, 2] }).data.tag, 'equaliser');
  assert.equal(goal([2, 1], [], { before: [1, 1] }).data.tag, 'goAhead');
  assert.equal(goal([1, 0], []).data.tag, null, 'the opener is just a goal');
  const st = goal([1, 0], ['overtimeGoal']);
  const cs = new ContentSurface('jumbo', 320, 180, { theme: THEMES.dfh });
  cs.step({ ...st, t: 0.6 }, DT, true);
  assert.ok(cs.fx.key.includes('overtimeGoal'));
  assert.equal(pick(THEMES.dfh, 'overtimeGoal'), 'GOLDEN GOAL!');
});

test('themes: merged over the base, every copy key a theme uses exists, sponsors are complete', () => {
  const T = THEMES.dfh;
  assert.equal(resolveTheme('nope'), resolveTheme(undefined), 'unknown -> default');
  for (const k of Object.keys(BASE.copy)) assert.ok(T.copy[k] && T.copy[k].length, `copy ${k}`);
  assert.ok(T.sponsors.length >= 5);
  for (const sp of T.sponsors) {
    for (const f of ['id', 'name', 'tagline', 'bg', 'fg', 'accent', 'logo']) assert.ok(sp[f] !== undefined, `${sp.id}.${f}`);
    for (const [w, h] of [[666, 59], [640, 360], [120, 450], [300, 30]]) for (const t of [0, 0.2, 0.6, 2, Infinity]) {
      const S = new Surface(w, h);
      drawAd({ S, W: w, H: h, T }, sp, 0, 0, w, h, t === Infinity ? 99 : t);
    }
  }
  for (const id of Object.values(T.tieIns)) assert.ok(T.sponsors.find((s) => s.id === id), `tie-in ${id}`);
  // a partial theme only overrides what it lists
  const X = mergeTheme(BASE, { id: 'x', pal: { accent: 0x123456 }, copy: { save: ['NOPE'] } });
  assert.equal(X.pal.accent, 0x123456); assert.equal(X.pal.ink, BASE.pal.ink); assert.equal(pick(X, 'save'), 'NOPE'); assert.equal(pick(X, 'goal'), 'GOAL!');
  // {TEAM} in chants
  assert.equal(pick(T, 'chant', 0, 1), "LET'S GO ORANGE!");
});

test('ads: intro animates every frame, then the background at a lower rate', () => {
  assert.notEqual(adFrame(0.1), adFrame(0.14));
  const a = adFrame(INTRO + 1.0), b = adFrame(INTRO + 1.02);
  assert.equal(a, b, 'between intro and glint the ad redraws at IDLE_FPS');
});

test('board panels: one whole ad per panel, neighbours on different slots; curve chords are bands', () => {
  const sc = createScreens({}, screenMounts, { theme: 'dfh' });   // no renderer: the tools path
  const boards = screenMounts.filter((m) => m.kind === 'board');
  const panels = boards.filter((m) => m.width >= 2.5), curves = boards.filter((m) => m.width < 2.5);
  assert.ok(panels.length >= 10 && curves.length >= 10, 'the stadium has both panels and corner chords');
  const meshes = sc.object3d.children.filter((o) => o.isMesh).map((o) => o.name);
  assert.ok(meshes.some((n) => /^screens\.board:\d+x\d+$/.test(n)), meshes.join());
  assert.ok(meshes.some((n) => n.startsWith('screens.band:h')), meshes.join());
  // ad rotation: neighbouring slots differ except on a takeover rotation
  const cs = new ContentSurface('board', 666, 59, { slots: 2, theme: THEMES.dfh });
  cs.step({ id: 'live', t: AD_ROT * 0 + 3, epoch: 1, data: sampleData('live')(30) }, DT, true);
  const H = 59, row = (r) => cs.S.data.subarray(r * 666 * H * 4, (r + 1) * 666 * H * 4);
  assert.notDeepEqual(row(0), row(2), 'slot 0 and slot 1 show different ads');
  cs.step({ id: 'live', t: AD_ROT * 3 + 3, epoch: 1, data: sampleData('live')(30) }, DT, true);
  assert.deepEqual(row(0), row(2), 'every 4th rotation one sponsor takes over the bowl');
  sc.dispose();
});

test('raster: rotated text keeps the background, shapes stay inside their bounds', () => {
  const S = new Surface(20, 40);
  S.clear(0x112233);
  S.rotated(40, 20, 0, 0, (R) => R.rect(0, 0, 5, 20, 0xff0000));
  assert.equal(S.get(10, 39), 0xff0000, 'the left of the drawing ends at the bottom');
  assert.equal(S.get(10, 10), 0x112233, 'untouched LEDs keep what was there');
  const P = new Surface(30, 30);
  P.clear(0);
  P.disc(15, 15, 10, 0xffffff);
  assert.equal(P.get(15, 15), 0xffffff); assert.equal(P.get(2, 2), 0);
  P.view(0, 0, 10, 10); P.poly([0, 0, 50, 0, 50, 50], 0x00ff00); P.resetView();
  assert.equal(P.get(5, 1), 0x00ff00, 'poly drawn inside the view');
  assert.notEqual(P.get(25, 2), 0x00ff00, 'poly clipped to the view');
});
