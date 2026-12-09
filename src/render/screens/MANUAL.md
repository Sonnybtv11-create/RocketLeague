# Arena screens manual

The in-arena LED screens (jumbos, ribbons, pitch-side boards, towers): what they are, what they
show, when, how they light the arena, what they may cost, and how an arena gets them. Every arena
uses this one system, so a screen *behaves* the same in every map; each arena's **theme** (§12)
decides how it *looks* there: its palette, sponsors, wording, mascot and LED hardware.

The interface with the arena is `docs/arena-screens-contract.md`; this manual is the screens side of
it. Change both on purpose, together.

## 1. Files

| file | what it does |
|---|---|
| `screens.js` | `createScreens(ctx, mounts, {theme})`: groups displays into shared surfaces (board panels, bands), builds meshes and textures, runs director → content → upload → light each frame |
| `kinds.js` | the kinds: pitch, LED shape, brightness, how they light the arena; `kindFor(kind, theme)` applies a theme's display build |
| `themes/` | `index.js`: the base theme, `mergeTheme`, `resolveTheme`, the registry; one file per arena theme (`dfh.js`: Sunhaven Park) |
| `ads.js` | lays out and animates a sponsor's ad on any shape (strip, box, tall), logo units, ad redraw rates |
| `director.js` | the state machine: match view + events → one active program for the whole arena |
| `programs.js` | the programs (what each state draws, per kind), timings, safe margins |
| `content.js` | one native-resolution framebuffer per surface; redraws on change, ≤ 30 Hz |
| `raster.js` | software drawing: rects, gradients, polygons, discs, rings, thick lines, glints, pixel text (also turned 90° for towers), icons, colour averages |
| `fonts.js`, `icons.js`, `palette.js` | pixel fonts, 16×16 icons, the colour palette |
| `led.js` | the LED shader and display geometry (tiles, per-LED world positions) |
| `emission.js` | the light the screens give off, per quality level |
| `tests/screens.test.mjs` | Node tests for the director, programs and raster |

Pure-JS parts (director, programs, content, raster, ads, themes, fonts, icons, palette, kinds) do
not import three.js, so the tests and `tools/screens-preview.mjs` run in Node.

## 2. Kinds, pitch, resolution, tiling

| kind | typical size | pitch | LED shape (fill, round) | gain | light |
|---|---|---|---|---|---|
| `jumbo` | 12–20 m wide, ~16:9 | 2.5 cm | 0.52, 0.55 | 1.8 | own point light(s) |
| `tower` | 1–3 m × 4–12 m | 2.0 cm | 0.56, 0.50 | 1.8 | ring |
| `ribbon` | 0.6–2.6 m tall, any length | 2.0 cm | 0.56, 0.50 | 1.8 | ring |
| `board` | 0.8–1.2 m × 2.5–16 m (a panel) | 1.5 cm | 0.62, 0.45 | 1.6 | ring |
| `band` | board mounts narrower than 2.5 m (corner chords) | 1.5 cm | 0.62, 0.45 | 1.6 | ring |

These are the defaults; a theme's `display` block overrides pitch, fill, round and gain per kind
(the arena's LED hardware, §12). Sunhaven Park uses bigger emitters (fill 0.64–0.8: daylight
modules, solid colour under the sun) at the default pitches.

- **Resolution** = `round(size / pitch)` per axis. Every screen of a kind has the same physical LED
  size, so text drawn N LEDs tall is the same height in metres on every screen of that kind.
- **Display quad**: 1 cm in front of the mount, facing along the mount normal. The LED material also
  uses a polygon offset: 1 cm is below the depth buffer's precision across the arena (~1 cm at
  125 m), and without the offset whatever the map put on the mount would z-fight through as a
  hatch pattern.
- **Tiles**: a display over 1024 LEDs on an axis is split into tiles of at most 1024. They sit in
  one merged mesh and sample one surface, so there's no seam.
- **Shared surfaces**: displays that would show the same picture share one surface (one texture,
  one material, one draw call):
  - 1:1 kinds (jumbo, tower): one surface per `kind + W×H`. A surface has two variant rows: variant 0
    is the blue end (mount z ≤ 1 m), variant 1 the orange end (z > 1 m).
  - **Board panels** (board mounts ≥ 2.5 m wide) are 1:1 too: **one whole ad per panel**, never cut
    mid-word. Panels whose widths are within 1.3× of each other share one surface as wide as the
    middle panel of the group; each panel's LEDs are spaced to fit that width (Sunhaven: 8.1–10.1 m
    panels, ±12% spacing, invisible at play distance). Neighbouring panels (mount order along the
    wall) alternate between **2 ad slots**, so the surface has 4 rows: row = slot × 2 + variant.
  - Loop kinds (ribbon, **band**): one surface per `kind + height`. The content is a loop 1024 LEDs
    wide (`LOOP_WIDTH`), repeated along the display. Displays that continue one another get
    consecutive phases, so a ticker flows across the seams (bands chain round a curved corner as
    one strip). Variant rows split the bowl by half: the shader picks variant 0 or 1 per LED from
    that LED's world z, so the split lands exactly at the halfway line.
- **Draw calls**: one per surface. Sunhaven Park has 216 displays in 8 surfaces (jumbo 640×360,
  tower 120×450, ribbons 90/118/125 tall, board panels 666×59 ×4 rows, bands 59 tall).

## 3. Safe areas and layout grid

All layout is in LEDs, from the surface size (`W × H`), never in metres.

- **Safe margin**: `margin(W, H) = max(2, round(min(W, H) × 0.08))`. Nothing but floods, frames and
  stripes goes closer to an edge than this.
- **Text fitting**: `textFit(c, str, cx, cy, maxW, maxH, colour, {italic})` picks the face (DISPLAY
  when the line has room for 16+ LEDs, else SMALL) and the biggest whole-LED scale that fits.
  Italic shear counts in the width. Text is never scaled by a fraction: every stroke is a whole
  number of LEDs.
- **Jumbo grid** (fractions of W × H, inside the margin): a label row just above the main band; the
  main band from 30% to 80% of the height (scoreboard: team boxes 27% of the width each side, the
  clock between them; cards: the big word or number, fitted to 80% of the width); a footer line 9%
  tall on the bottom margin (TURBO PITCH, OVERTIME, FINAL SECONDS, names, km/h).
- **Towers**: stacked top to bottom: header or clock (top 15%), team blocks or the big number/icon
  (20–70%), a motif or sponsor below. Short words and numbers run horizontally; anything longer runs
  **up the tower** (`textUp`, read bottom to top, like a vertical banner), with a second, thinner
  column beside it for the sub-line.
- **Board panels** (strip, ~11:1): icon or logo at the left, the title, then the sub-line or
  tagline; a tie-in sponsor's logo square at the right end.
- **Loop kinds**: the loop is divided into whole **units** (`units(W, want)`: n = round(W / want),
  u = W / n), so repeats tile the loop exactly. One unit holds one message (a word, a score block,
  an ad). Unit widths: ribbons ~10×H (live), ~3×H (countdown), ~4×H (GO), ~5×H (cards: title,
  sub-line, tie-in sponsor), ~8.5×H (full ads); bands ~5×H (logo units).

## 4. Fonts, palette, icons

- **Fonts** (`fonts.js`): hand-drawn pixel faces, all caps.
  - `SMALL` 5×7: the base face, full A–Z, 0–9 and punctuation (`! ? . , : - + / % ( ) < > # & _ '`
    and `*` as a bullet).
  - `MEDIUM` 10×14 and `LARGE` 20×28: SMALL scaled with Scale2x, so diagonals stay smooth.
  - `DISPLAY` 6×8 with 2-LED strokes: headline face for GOAL!, numbers and names (M and W are 8
    wide, I is 2, 1 is 4).
  - Draw with `S.text(font, str, x, y, {scale, color, italic, align, spacing, shadow})`.
- **Palette** (`palette.js`, `PAL`): `night` (#070a12, the "off" background, never pure black on a
  lit board), `white`, `warm` (attract text), `grey`, `dim`, `gold`, `red` (final seconds,
  demolitions), `cyan`, `magenta`, `lime`, `yellow`, `purple`. Team colours `PAL.team[0|1]` with
  `main`, `light`, `dark`, `glow`, `deep`, `hot`, taken from `TEAM_COLORS` so screens match cars
  and goals.
- **Icons** (`icons.js`): 16×16, drawn with `S.icon(name, x, y, scale, tint)`: `ball`, `boost`,
  `flame`, `crown`, `shield`, `skull`, `chevron` (8×16), `star`, `hands`. `#` takes the tint,
  `l`/`d` lighter/darker tint, other letters are fixed colours.
- **Theme palette**: programs draw with the theme's `pal` (backdrop, ink, paper plates, accent,
  gold, red), not fixed colours; team colours always come from `PAL.team`.
- **Sponsors**: per theme (§12), fictional only, never real brands or artwork copied from
  references.

## 5. States (programs)

The director outputs **one** active program for the whole arena each frame: `{id, t, data, epoch}`.
Every display draws that program for its kind, so all screens agree.

### 5.1 Base programs (follow the match state)

| program | trigger | priority |
|---|---|---|
| `attract` | menu, no match, free play | 0 |
| `live` | match playing (incl. kickoff pause) | 10 |
| `countdown` | match state `countdown` (kickoff, overtime kickoff) | 20 |
| `replay` | match state `replay` | 60 |
| `goal` | match state `goal` | 80 |
| `matchEnd` | match state `ended` | 90 |

### 5.2 Transient cards (events over `live`, and over free play's `attract`)

| program | trigger | priority | lasts |
|---|---|---|---|
| `firstTouch` | `EV.STAT` `firstTouch` (kickoff) | 21 | 1.6 s |
| `clear` | `EV.STAT` `clear` | 23 | 1.8 s, cooldown 8 s |
| `centre` | `EV.STAT` `centre` | 23 | 1.8 s, cooldown 8 s |
| `bigHit` | `EV.BALL_HIT` sending the ball ≥ 115 km/h (`BIG_HIT_KMH`); "fastest today" when it beats the match record | 26 | 2.4 s, cooldown 6 s |
| `lastMinute` | clock crosses 60 s in regulation | 30 | 3.0 s |
| `shot` | `EV.STAT` `shot` | 32 | 2.0 s, cooldown 6 s |
| `aerial` | `EV.STAT` `aerialHit` | 34 | 2.0 s, cooldown 5 s |
| `nearMiss` | `EV.BALL_BOUNCE` off a post or the bar (sim: \|y\| > 4880, near \|x\| = 893 or z = 643), no goal | 36 | 2.2 s, cooldown 4 s |
| `demo` | `EV.DEMO`; the same attacker again within 4 s is a streak (DOUBLE / TRIPLE DEMO!) | 40 | 2.4 s |
| `save` | `EV.STAT` kind `save` | 45 | 2.6 s |
| `epicSave` | `EV.STAT` kind `epicSave` | 46 | 3.2 s |
| `feat` | `EV.STAT` `savior`, `playmaker`, `extermination` | 48 | 3.0 s |
| `goal` (free play) | `EV.GOAL` in free play | 80 | 3.0 s |

**Interruption rules**
- The active program is the transient while one is alive and outranks the base; otherwise it's the base.
- A transient only starts over a base it outranks. Lower-priority events are **dropped, never
  queued**: a stale card is worse than none.
- A new transient replaces the current one if it has higher priority, or the same priority once the
  current card has been up for `MIN_HOLD` = 0.8 s.
- A base change that outranks the transient (goal, replay, countdown, match end) clears it.
- The frequent cards have a **cooldown** (`COOLDOWN`): the same card can't show again within it, so
  play doesn't become a slideshow.
- Goal and replay facts (team, scorer, assist, speed, own goal, tag) are frozen at the goal.
- **Goal tags** pick the goal's title: the most special `EV.STAT` that came with it (`hatTrick` →
  `overtimeGoal` → `aerialGoal` → `backwardsGoal` → `turtleGoal` → `longGoal`), else the score
  situation it made (`equaliser`, `goAhead` once the match has more than one goal). The theme words
  them (Sunhaven: HAT TRICK!, GOLDEN GOAL!, AIR MAIL!, BACKWARDS!?, TURTLE GOAL!, FROM DOWNTOWN!,
  ALL SQUARE!, IN FRONT!). An own goal is always OWN GOAL.
- **Sponsor tie-ins**: a theme can have a sponsor present a moment (`tieIns`): its logo strip on the
  card ("PRESENTED BY"), its logo square on board panels, its unit in ribbon tickers. The replay
  sponsor also takes over every board panel during the replay.

### 5.3 What each program shows

| program | jumbo | tower | ribbon / band | board panel |
|---|---|---|---|---|
| `attract` | 30-s cycle of 6-s segments: welcome (mascot + venue + league) → sponsor spot → crowd prompt (MAKE SOME NOISE meter / DO THE WAVE crowd / CLAP beat, rotating each cycle) → sponsor spot → KICKOFF SOON / FREE PLAY | same, vertical | venue + league blocks split by half; sponsor ad ticker; prompt (the wave is a crest racing round the bowl); bands: sponsor logo ticker | the ad rotation; joins the crowd prompt |
| `countdown` | the theme's burst in this end's team colour, draining ring, number pops and settles, KICKOFF / OVERTIME tab, NEXT GOAL WINS in overtime | number | numbers + chevrons per half; NEXT GOAL WINS units in overtime | same as ribbon |
| `live` | scoreboard: header plate (league / venue, overtime), team blocks, clock plate (red and pulsing in the last 10 s), lower third rotating every 5 s: match situation, shots, saves, top scorer, fastest hit, presenting sponsor | clock plate, team blocks, sponsor of the rotation | 10-s segments: team chevrons + score, live stats ticker, sponsor ads, the crowd chant (each half for its own team); final 10 s red countdown; 0:00 with the ball in play LAST CHANCE!; overtime banners; bands: team chevrons per half | ad rotation (one ad per panel per 8 s, neighbours differ, every 4th rotation one sponsor takes over the bowl); final 10 s: the countdown; overtime: NEXT GOAL WINS every other rotation |
| `live` (GO) | first second after the countdown: team colours burst from the centre, GO! | GO! | GO! units | GO! units |
| `goal` | timeline below: the theme's burst, the tag title slams in, the mascot cheers; scorer card: tag or GOAL SCORED BY, name, assist, km/h, the score now | title letters, then the scorer card | title ticker, then scorer · km/h ticker (and the tag); team sweep | same as ribbon |
| `replay` | REPLAY bug, chevrons, scorer and speed, PRESENTED BY the replay sponsor | REPLAY up the tower + the sponsor | REPLAY / scorer / sponsor units | the replay sponsor's ad on every panel |
| cards (`save`, `epicSave`, `demo`, `feat`, `nearMiss`, `aerial`, `shot`, `bigHit`, `clear`, `centre`, `firstTouch`, `lastMinute`) | icon (or the mascot: shocked at epic saves and near misses, cheering at feats), title from the theme's wording, sub-line (player, `ATTACKER > VICTIM`, or the big km/h number), PRESENTED BY strip; effects per card (gold sparkles, red crackle, speed lines, the burst) | icon, title and sub-line up the tower, sponsor logo | title / sub / sponsor units | icon, title, sub-line, sponsor logo square |
| `matchEnd` | 16-s loop: `<TEAM> WINS!` + crown on the burst → MVP → FINAL score → THANKS FOR COMING (mascot), confetti | same, vertical | the four messages as units | one message per 4 s |

### 5.4 Goal timeline (`GOAL_T`, seconds from the goal)

| time | what happens |
|---|---|
| 0.00–0.12 | white flash on every screen |
| 0.12–0.45 | team flood, GOAL! slams in (scale 1.3 → 1.0, italic), chevrons behind it |
| 0.12–1.10 | the sweep: team colour races round the bowl from the goal that was scored in (ribbons, boards, towers; per LED) |
| 0.45–1.70 | GOAL! held, stripes race |
| 1.10–1.90 | the sweep fades back to the content |
| 1.70 → | scorer card (name, assist, km/h) |
| ~3.2 | match → replay |

### 5.5 Timing rules
- **Countdown sync**: the countdown number comes from `MatchView.countdown`. Each new number
  restarts its own 1-second animation and is drawn on that very frame (no throttle), so the screens
  never lag the game.
- **Redraw**: a surface redraws only when its program's `fx.key` changes, at most 30 times a second
  (`FPS`) unless the program itself switched. Steady states (scoreboard, held cards) redraw only when
  a number changes (the clock: once a second). Cards animate at 15 Hz, goal and countdown pops at
  30 Hz.
- **Flashes**: only deliberate flashes (goal, GO, countdown beats, card entrances) change brightness
  fast. Everything else eases (see §6).

## 6. Light per quality level

The screens' light is coloured by what they show: the CPU averages each surface's linear colour
(per variant, and per zone for jumbos) whenever it redraws, then weights it by display area,
brightness, flash and sweep coverage.

| level | lights | what you see |
|---|---|---|
| Low | none (emissive only) | screens glow and bloom; no light on the arena |
| Medium | 1 point light per jumbo (max 2) | the big boards tint the stands and pitch they face |
| High | + the ring: 2 hemisphere lights | ribbons/boards/towers tint everything; the end that scored floods in team colour |
| Ultra | jumbos split into 2 zone lights each (left/right half, max 4) + the ring | jumbo colour varies left to right |

- **Jumbo lights** are virtual point sources **behind** each jumbo, 0.6 widths back. The arena glass
  faces the pitch, so it faces away from them and never mirrors them as a bright spot. The stands
  below a jumbo are far enough from the source to get no inverse-square hot spot. Intensity is
  scaled by (distance to the arena centre / 40 m)², so the pitch receives the same light wherever a
  map puts its jumbos.
- **The ring** (ribbons, boards, towers) is a broad wrap-around source. A point light inside the glass
  box shows up as bright specular spots in glossy glass and frames, so the ring is two hemisphere
  lights instead (diffuse only, no highlights): one along the pitch (orange end ↔ blue end) and one
  across it (the two sides). Each display adds to the side it faces from, weighted by its facing,
  so corner pieces split between the two.
- **Smoothing**: light colour follows content with a 0.05-s attack and a 0.22-s release; while a
  deliberate flash is above 0.3 it passes straight through. No flicker otherwise.
- **Fixed light count**: the number and kind of lights change only with the quality level, since
  changing them recompiles every lit material.
- The crowd is unlit (it does not react to screen light). The turf takes point and hemisphere lights.
- Do not add lights anywhere else. The arena's lighting engine owns the key, fills and
  reflections. Brightness constants: `K_JUMBO`, `K_RING` in `emission.js`. The preset's `emissive`
  scale multiplies both the screens and their light.

## 7. Performance budgets

| budget | value | why |
|---|---|---|
| draw calls | 1 per surface (temporary stadium: 9) | merged meshes, shared surfaces |
| content redraw | ≤ 30 Hz per surface, and only on change | steady states cost nothing |
| texture upload per frame | Low 0.6 MB, Medium 0.9 MB, High 2 MB, Ultra 3 MB | a surface over budget waits a frame (jumbos go first; at least one upload per frame so nothing starves) |
| anisotropy | Low 2, Medium 4, High/Ultra 8 | sharp at grazing angles |
| lights | Low 0, Medium ≤ 2 point, High ≤ 2 point + 2 hemi, Ultra ≤ 4 point + 2 hemi | every point light is paid on every lit pixel, grass shells included |
| CPU per frame | director + programs + averages: see `window.__screens.stats` | |

Measured numbers (gpuperf, before/after the screens, per level) are in the screens report and
in the commit that added this system. Re-measure with `node tools/gpuperf.mjs` after any change
to the LED shader, the light plan or the surfaces, and compare with the same queries.

## 8. How a map places mounts

Follow `docs/arena-screens-contract.md` §1: a plane `SCREEN.<kind>.<id>` in the `.blend`, exported
as `screenMounts` in render metres: `{id, kind, center, normal, up, width, height}`, normal out of
the display, up along the display's up. Then:

- Sizes inside the kind's range (§2). Prefer widths and heights that are whole multiples of the
  pitch, so the resolution is exact.
- Jumbos: one per end is the norm (variant by end: z ≤ 1 m blue, > 1 m orange). More than two get
  no light of their own (the biggest two do).
- Ribbons: model each straight run and corner as its own mount. The end of one run should meet the
  start of the next within 0.6 m (left→right as seen from the pitch), so tickers chain across
  seams. Ribbons of the same height share one surface; keep a ring's heights equal.
- Boards: same height everywhere. Model straight runs as panels of 2.5–16 m (one ad each; similar
  widths share a surface) with small gaps between them, and follow a curved wall with short flat
  chords (< 2.5 m) butted together: those become one continuous band round the corner. Never put
  a board across a goal mouth.
- The map models housings, bezels and supports. It never textures the display face, and never bakes
  content colours (a neutral, dim glow at most).
- Keep mounts at least ~10 cm off any coplanar surface of the map, other than the housing behind them.

## 9. How to add a program

1. Add it to `PROGRAMS` in `programs.js`: `fx(kind, st, T)` returns
   `{key, same, slots, split, scroll, flash, gain, sweep}` and `draw(c)` draws one row
   (`c = {S, W, H, kind, t, d, v, slot, e, T, P}`; `v` 0 blue / 1 orange; `slot` the board ad
   slot; `e` the program's epoch, for `pick()`; `T` the theme). Most cards are one line:
   `cardProgram(name, {spec: (c) => ({icon, title: pick(c.T, name, c.e), sub, ...})})`.
   - Draw with the theme: `T.pal` colours, `pick(T, key)` wording (add the key to `BASE.copy`),
     `T.burst`, `T.mascot` (may be null), sponsors through `drawAd` / `logoUnit`.
   - `key` must change exactly when the picture changes. Put a frame number in it only while
     animating (`frameNo(t)` = 30 Hz, `frameNo(t * 0.5)` = 15 Hz).
   - `same: true` when both variants are identical (draws once, copies).
   - Draw for every kind and any size; use `margin`, `textFit` and `units`, never fixed pixel
     positions.
2. Give it a priority (and a duration, if it's a transient) in `director.js`, plus a trigger.
   Add a `FORCE_LOOP` length and `sampleData` for the dev hook.
3. Add its sample data to the "programs draw every kind at many sizes" test (every theme × kind ×
   size × time), which also fails on draw errors that `content.js` would otherwise swallow.
4. Check it: `node tools/screens-preview.mjs <program> --kind=jumbo --t=0,0.5,1`, then in the game
   with `screens=<program>` at all four quality levels (§10).

## 10. Dev hooks and tools

- URL `screens=<program>[:team][@t]`: force a program. `screens=goal:0` loops blue's goal;
  `screens=goal:1@1.2` freezes orange's goal at 1.2 s; `screens=countdown`, `screens=matchEnd@9`.
- `window.__screens`: `force(spec)` (same syntax; `force(null)` releases), `state`, `surfaces`,
  `displays`, `stats` (`draws`, `uploads`, `uploadBytes`, `lastUploadBytes`), `lights`.
- URL `screentheme=<id>`: show another theme's screens in this arena (`base`, `dfh`).
- `node tools/screens-preview.mjs <program> [--team=1] [--t=a,b] [--kind=…] [--theme=id] [--tag=hatTrick] [--dots=N] [--out=dir]`:
  renders content to PNG in Node (no browser); programs also `freeplay`, `overtime`, `final`;
  `fonts` renders the font and icon sheet, `ads [--at=t]` every sponsor on every shape.
- `node tools/screens-seq.mjs out.png …`: frame sheets in the real renderer:
  `--prog=goal:0 --times=…` (exact times), `--progs=a@t,b@t` (one cell per program),
  `--real=countdown|goal|end` (the real thing), `--dolly=pose:pose` (moving camera: shimmer and
  moiré), with `--q`, `--cam`, `--crop`.
- `node tools/shot.mjs "scene=kickoff&q=high&cam=…&screens=goal:0@1.0" shots/x.png --gpu`.

## 11. Review checklist for a new arena

- [ ] Every mount is inside its kind's size range; resolutions printed by `__screens.displays` look right.
- [ ] No display is mirrored or faces into a wall: forced `screens=attract` text reads left to right everywhere.
- [ ] Ribbon runs chain: a ticker flows across corners without jumps.
- [ ] The team split lands at the halfway line on ribbons and boards (`screens=live`).
- [ ] Goal sweep starts at the goal that was scored in, for both teams (`screens=goal:0`, `goal:1`).
- [ ] Countdown stays in sync with the HUD (`tools/screens-seq.mjs --real=countdown`).
- [ ] No z-fighting or hatch at the far end of the arena (`--dolly` from the far goal).
- [ ] No moiré on far displays while the camera moves; LED dots visible up close.
- [ ] Light at Medium/High/Ultra: a goal visibly tints stands and turf; no hot spots in glass,
      frames or seats; nothing washes out the arena's key light.
- [ ] Bloom: the goal flash and GO burst read as flashes, not as a white smear over the stands.
- [ ] gpuperf before/after at all four levels; Medium costs almost nothing extra.
- [ ] Board panels each show one whole ad; corner bands flow round the curve without gaps.
- [ ] The theme reads in the arena's light: daylight arenas need bright, full-colour art; night
      arenas can carry dark backgrounds (§12).
- [ ] The housing frames each display; nothing of the map pokes through the display face.

## 12. Themes: each arena's take on the same events

Every arena shows the same events (scoreboard, goal, cards, ads, prompts) because they come from
the same director and programs. **How** they look is the arena's theme, in `themes/<id>.js`,
merged over `BASE` (so a theme lists only what it changes). The arena names it next to its
lighting preset (`ARENA_SCREENS` in `render/environment.js`); `?screentheme=<id>` overrides.

| field | what it sets |
|---|---|
| `display` | the LED hardware per kind: `pitch`, `fill`, `round`, `gain` (a modern arena: finer pitch; a daylight arena: big emitters) |
| `pal` | `bg`/`bg2` backdrop, `ink` text, `paper`/`paperInk` plates, `accent`, `accent2`, `hot`, `gold`, `red`, optional `sky` |
| `brand` | `name` (the game), `venue`, `league`, `logo(S, x, y, s, t)` (the venue badge) |
| `sponsors` | `{id, name, tagline, bg, fg, accent, shadow, logo(S, x, y, s, t), decor(S, x, y, w, h, t)}`: fictional, each with an LED-art logo that animates in, and a moving background |
| `tieIns` | which sponsor presents which moment (`replay`, `demo`, `bigHit`, `save`, …) |
| `copy` | the wording, a list per key; a card picks one per showing (`pick`), `{TEAM}` filled in |
| `italic` | shear of titles |
| `burst(S, x, y, w, h, t, c0, c1)` | the celebration backdrop (goal, big cards, countdown) |
| `mascot(S, cx, cy, r, t, mood)` | optional; moods `idle`, `cheer`, `shock`, `sad` |

**Ads** (`ads.js`): `drawAd` lays out any sponsor on a strip (board panel, ribbon unit: logo,
wordmark sliding in, tagline typing out), a box (jumbo: big logo, wordmark, tagline band) or a tall
display (tower: logo, wordmark and tagline up the tower). The first 1.2 s animate at the full
rate (colour wipe, the logo's own intro, slide, type-out); after that the decor moves at 12 Hz and a
glint crosses every 5 s. Logos are drawn with the raster's shapes, so they stay crisp at any size.

### Sunhaven Park (`dfh.js`, the DFH-style stadium)

A sunny classic pro-league bowl on a summer afternoon. Its screens are **daylight screens**:
high-key, full-colour art (sky blue, sun yellow, cream plates, navy ink) instead of text on black,
which reads as switched off against a bright sky; bigger LED emitters so colour fields look solid
under the sun. The venue is Sunhaven Park, home of the Summer Cup; Sunny, a sun in sunglasses, is
the mascot (waves on the welcome, cheers at goals and feats, is shocked by epic saves and near
misses). Celebrations are sun-ray bursts. Sponsors are local summer businesses, each with its own
logo animation and background: SUNNY POP lemon soda (bubbles), GULLWING AIR (clouds; presents the
replay and aerials), ROLLO TYRES (tread; clearances), SCOOPS GELATO (sprinkles; saves), BOOSTBERRY
energy drink (speed streaks; big hits), DEMOGUARD insurance (demolitions), PITCHSIDE PIZZA (gingham;
shots).

### Planning a new arena's theme

Start from the arena's story and light, then vary the same events:

| | Sunhaven (summer day) | a neon / cyberpunk night arena | a winter / ice arena |
|---|---|---|---|
| hardware | default pitch, big emitters | finer pitch, visible pixels and scanlines as a style | default |
| palette | sky, sun, cream, navy | black backgrounds, neon magenta / cyan, chrome | ice blue, white, steel |
| scoreboard | cream plates, sun-yellow lower third | glowing outlines, glitch transitions | frosted panels |
| celebration | sun-ray burst, confetti | glitch / data-rain burst, chromatic split | snow burst |
| mascot | Sunny | a hologram robot | a penguin |
| sponsors | lemon soda, airline, gelato, pizza … | synth-noodle bar, cyber implants, hover taxis … | hot chocolate, ski lifts … |
| wording | HAT TRICK!, AIR MAIL!, ALL SQUARE! | SYSTEM OVERLOAD!, CRITICAL HIT! | ICE COLD!, FROZEN OUT! |

Ideas kept for later: a seamless "no visible pixels" panel option (no LED dots, smooth
magnification) for a futuristic arena; per-theme fonts; glitch and scanline effects as theme
hooks.

To add one: write `themes/<id>.js` (copy `dfh.js` as a template), add it to `THEMES` in
`themes/index.js`, name it in `environment.js`, then run the tests (every program is drawn in
every theme) and check `node tools/screens-preview.mjs ads --theme=<id>` and the programs in the
arena.
