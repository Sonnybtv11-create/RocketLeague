// Settings, key bindings and lifetime stats persisted in localStorage.
// Every storage access is wrapped in try/catch: the game runs without storage.

const KEY = 'turbopitch.v1';

export const DEFAULT_BINDINGS = {
  // keyboard: values are KeyboardEvent.code or 'Mouse0'/'Mouse1'/'Mouse2'.
  // Default layout: keyboard only, no trackpad needed (MacBook-friendly).
  kb: {
    throttle: ['KeyW'],
    reverse: ['KeyS'],
    steerLeft: ['KeyA'],
    steerRight: ['KeyD'],
    pitchUp: ['KeyK', 'ArrowDown'],
    pitchDown: ['KeyI', 'ArrowUp'],
    yawLeft: ['ArrowLeft'],
    yawRight: ['ArrowRight'],
    jump: ['Space'],
    boost: ['KeyJ'],
    powerslide: ['ShiftLeft'],
    airRollLeft: ['KeyQ'],
    airRollRight: ['KeyE'],
    freeLook: ['KeyU'],
    ballCam: ['KeyL'],
    resetBall: ['KeyR'],
    scoreboard: ['Tab'],
    pause: ['Escape'],
  },
  // gamepad: standard mapping button indices / axes
  pad: {
    throttle: 'b7',      // RT (analog)
    reverse: 'b6',       // LT (analog)
    jump: 'b0',          // A
    boost: 'b1',         // B
    powerslide: 'b2',    // X
    ballCam: 'b3',       // Y
    airRollLeft: 'b4',   // LB
    airRollRight: 'b5',  // RB
    scoreboard: 'b8',    // Back/View
    pause: 'b9',         // Start/Menu
    resetBall: 'b12',    // dpad up
    steerAxis: 'a0',
    pitchAxis: 'a1',
    lookX: 'a2',
    lookY: 'a3',
  },
};

// Secondary layout: keyboard & mouse, Rocket League's PC defaults (right click jump, left click boost).
const SECONDARY_KB = {
  throttle: ['KeyW'],
  reverse: ['KeyS'],
  steerLeft: ['KeyA'],
  steerRight: ['KeyD'],
  pitchUp: ['ArrowDown'],      // nose up (pull back)
  pitchDown: ['ArrowUp'],      // nose down
  yawLeft: ['ArrowLeft'],
  yawRight: ['ArrowRight'],
  jump: ['Mouse2'],
  boost: ['Mouse0'],
  powerslide: ['ShiftLeft'],
  airRollLeft: ['KeyQ'],
  airRollRight: ['KeyE'],
  freeLook: ['Mouse1'],      // hold + move mouse to look around
  ballCam: ['Space'],
  resetBall: ['KeyR'],
  scoreboard: ['Tab'],
  pause: ['Escape'],
};

// One-click control layouts (Settings › Controls). Each sets the keyboard bindings plus a
// couple of keyboard options; gamepad bindings are untouched.
export const CONTROL_PRESETS = {
  macbook: {
    name: 'Default',
    hint: 'Keyboard only, no trackpad: Space jump, J boost, I / K pitch, L ball cam',
    kb: DEFAULT_BINDINGS.kb,
    controls: { mouseAirPitch: false, kbThrottlePitch: true },
  },
  kbm: {
    name: 'Secondary',
    hint: 'Keyboard & mouse: right click jump, left click boost, Space ball cam',
    kb: SECONDARY_KB,
    controls: { mouseAirPitch: false, kbThrottlePitch: true },
  },
};

export function applyControlPreset(settings, id) {
  const p = CONTROL_PRESETS[id];
  if (!p) return false;
  settings.bindings.kb = JSON.parse(JSON.stringify(p.kb));
  Object.assign(settings.controls, p.controls);
  settings.controls.preset = id;
  return true;
}

// Which preset the current keyboard bindings match ('custom' after any rebind)
export function currentControlPreset(settings) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const [id, p] of Object.entries(CONTROL_PRESETS)) {
    const kb = settings.bindings.kb;
    if (Object.keys(p.kb).every((k) => same(kb[k], p.kb[k]))) return id;
  }
  return 'custom';
}

export const DEFAULT_SETTINGS = {
  camera: {
    fov: 110, distance: 270, height: 100, angle: -4, stiffness: 0.45,
    swivelSpeed: 5, transitionSpeed: 1.2, shake: true, ballCamDefault: true, ballCamMode: 'toggle', // or 'hold'
    invertSwivel: false,
  },
  controls: {
    deadzone: 0.2,          // controller stick deadzone
    dodgeDeadzone: 0.5,
    aerialSensitivity: 1.0,
    steeringSensitivity: 1.0,
    deadzoneShape: 'cross',
    mouseAirPitch: false,   // mouse movement controls air pitch/yaw
    mouseSensitivity: 1.0,
    kbAirRollMode: 'yaw',   // A/D: 'yaw' in air (default) ; with powerslide held = roll
    invertPitch: false,
    kbThrottlePitch: true,  // W/S also pitch the car in the air (RL keyboard default)
    preset: 'macbook',      // control layout: 'macbook' (Default) | 'kbm' (Secondary), see CONTROL_PRESETS
  },
  bindings: JSON.parse(JSON.stringify(DEFAULT_BINDINGS)),
  graphics: { quality: 'high', motionBlur: false, fpsCap: 0, showFps: false, nameplates: true, renderScale: 1.0, grass: true },
  audio: { master: 0.8, sfx: 0.9, crowd: 0.7, music: 0.0 },
  game: {
    playerName: 'Player', carBody: 'vector', accent: '#e8e8e8', team: 0,
    lastMode: { teamSize: 1, difficulty: 'pro' },
    lastLan: null,          // last LAN lobby setup {teamSize, noBots, difficulty, durationSec}
    freeplay: { predictionLine: true, unlimitedBoost: true },
  },
};

// Lifetime stats on this device (shown on the Profile page). streak = current win streak.
export const DEFAULT_STATS = { matches: 0, wins: 0, goals: 0, assists: 0, saves: 0, shots: 0, demos: 0, mvps: 0, streak: 0, bestStreak: 0, firstPlayed: 0, lastPlayed: 0 };

// Add one finished match to the lifetime stats. mv = match view at the end, me = the player's row in
// mv.players (null when spectating). now = timestamp in ms.
export function recordMatch(stats, mv, me, now) {
  stats.matches = (stats.matches || 0) + 1;
  if (!stats.firstPlayed) stats.firstPlayed = now;
  stats.lastPlayed = now;
  if (!me) return stats;
  if (mv.winner === me.team) {
    stats.wins = (stats.wins || 0) + 1;
    stats.streak = (stats.streak || 0) + 1;
    stats.bestStreak = Math.max(stats.bestStreak || 0, stats.streak);
  } else stats.streak = 0;
  for (const k of ['goals', 'assists', 'saves', 'shots', 'demos']) stats[k] = (stats[k] || 0) + (me[k] || 0);
  if (mv.mvpId != null && mv.mvpId === me.carId) stats.mvps = (stats.mvps || 0) + 1;
  return stats;
}

function deepMerge(base, over) {
  if (typeof base !== 'object' || base === null || Array.isArray(base)) return over === undefined ? base : over;
  const out = {};
  for (const k of Object.keys(base)) out[k] = deepMerge(base[k], over ? over[k] : undefined);
  if (over && typeof over === 'object') for (const k of Object.keys(over)) if (!(k in out)) out[k] = over[k];
  return out;
}

export function loadAll() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { raw = null; }
  return {
    settings: deepMerge(DEFAULT_SETTINGS, raw && raw.settings),
    stats: deepMerge(DEFAULT_STATS, raw && raw.stats),
  };
}

export function saveAll(settings, stats) {
  try { localStorage.setItem(KEY, JSON.stringify({ settings, stats })); return true; } catch (e) { return false; }
}

export function resetSettings() { return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)); }
