// Arena screens: state machine, timings and content tests (Node, no browser).
//   node --test src/render/screens/tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirector, PRIORITY, DURATION, MIN_HOLD, LAST_MINUTE_SEC, kmh } from '../director.js';
import { ContentSurface } from '../content.js';
import { PROGRAMS, GOAL_T, FPS } from '../programs.js';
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
  const sizes = { jumbo: [[640, 360], [480, 270], [800, 450]], tower: [[100, 400], [50, 200], [150, 600], [120, 450]], ribbon: [[1024, 30], [1024, 60], [1024, 75]], board: [[533, 80], [267, 53], [800, 80]] };
  const data = {
    attract: { freeplay: false }, countdown: { n: 2, tn: 0.3, overtime: true, scores: [1, 2] },
    live: { scores: [10, 9], clock: 7.5, overtime: false, otSec: 0, go: false, goT: 9 },
    goal: { team: 1, scorer: 'A VERY LONG PLAYER NAME', assist: 'X', speed: 143, ownGoal: false, scores: [1, 2] },
    replay: { team: 0, scorer: null, assist: null, speed: 0, ownGoal: true, scores: [0, 0] },
    save: { name: 'Nova', team: 0 }, epicSave: { name: 'Nova', team: 1 }, demo: { attacker: 'a', victim: 'b', team: 1 },
    lastMinute: {}, matchEnd: { winner: null, mvp: null, scores: [3, 3] },
  };
  // content.js catches draw errors (a broken program must not take the game down) and warns:
  // here any such warning fails the test
  const warns = [];
  const warn0 = console.warn;
  console.warn = (...a) => warns.push(a.map(String).join(' '));
  try {
  for (const [id, d] of Object.entries(data)) {
    for (const [kind, list] of Object.entries(sizes)) {
      for (const [w, h] of list) {
        for (const t of [0, 0.05, 0.3, 1.2, 2.5, 7, 13]) {
          const cs = new ContentSurface(kind, w, h);
          cs.step({ id, t, epoch: 1, data: d }, DT, true);
          const lum = cs.mean(0).reduce((a, b) => a + b, 0);
          assert.ok(Number.isFinite(lum), `${id}/${kind} ${w}x${h} t=${t}`);
          assert.deepEqual(warns, [], `${id}/${kind} ${w}x${h} t=${t}`);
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
