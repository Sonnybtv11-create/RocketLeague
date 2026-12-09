# TURBO PITCH: notes for Claude

A single-file browser Rocket League recreation. The source is in `src/` (ES modules, three.js r186)
and is bundled into one `index.html`, which also goes to `public/index.html` for the Cloudflare
Worker in `worker/`. Player-facing docs are in `README.md`; module contracts are in
`src/INTERFACES.md`.

## Owner's preferences
- **Quality over token savings.** Do the real checks: run the tests *and* look at screenshots of
  anything visual (see "Checking your work"). Don't skip visual checks to save tokens.
- It's a fan game: Roblox and Rocket League likenesses, sounds and models are fine. Still credit
  sources whose licence asks for it (CC BY etc.) in the README and in `tools/sounds/*/CREDITS.md`.
- Work on branch `claude/rocket-league-html-game-yv8gr0`. It's ahead of `main`. Commit and push
  there. Open a pull request only when asked.
- After every change, rebuild `index.html` and republish the playable artifact. Copy `index.html`
  to the session scratchpad as `turbo-pitch.html` and publish it to
  https://claude.ai/artifact/31BgSwXWASWTt85H2Qw2am. From a new session, read that URL with the
  Artifact tool first, then publish with `url` set to it.
- Keep model names and identifiers out of commits, code and docs.

## Setup, build, test
```
npm ci                                   # three + esbuild (node_modules is not committed)
node tools/assemble.mjs                  # src/ -> index.html + public/index.html (commit both)
node tools/run-selftests.mjs             # physics self-tests (30)
node src/game/tests/run.mjs              # match / game tests (107, ~1 min)
```
- `index.html` is generated. Never edit it by hand. Rebuild it and commit it with the source change.
- `src/dev.html` loads the unbundled modules (faster to iterate). The tools take `--final` to test
  the built `index.html`.

### Local machine (macOS) vs cloud
- In the cloud, Playwright lives in `/opt/node-tools` and Chromium in `/opt/pw-browsers`; the tools
  fall back to those paths. On the Mac neither exists, so after `npm ci` run
  `npm install --no-save playwright && npx playwright install chromium`. `npm ci` deletes
  `node_modules`, so repeat the Playwright install after every `npm ci`.
- On the Mac, Node is in `~/.local/node/bin` (added to `PATH` in `~/.zshrc`). If `node` isn't
  found in a non-interactive shell, prefix commands with `export PATH="$HOME/.local/node/bin:$PATH";`.
- npm warns that it skipped esbuild's install script. That's harmless: the build works without it.
- PIL isn't installed on the Mac. Shrink screenshots with
  `sips -Z 1000 shots/x.png --out <scratchpad>/x.png` before reading them.
- Headless Chromium on the Mac can use the real GPU: launch it with
  `args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist']` for a steady 60 fps and
  real-time physics (SwiftShader manages ~8 fps). Use that for anything timing-sensitive, such as
  input or network delay. The repo tools still default to SwiftShader.
- LAN tests need the Worker running locally: `npx wrangler dev --port 8787 --ip 127.0.0.1` (in the
  background), then `node tools/e2e-lan.mjs [--relay | --block-p2p]`. `--block-p2p` behaves like
  school Wi-Fi: direct links fail and play goes through the website.
- To play it in a real browser, open the built `index.html` directly. `src/dev.html` needs a static
  server (`npx http-server -p 8080 -c-1 .`), because ES modules don't load from `file://`.

### Several sessions at once
- Parallel sessions should each work in their own git worktree (under `.claude/worktrees/`, which
  is gitignored) on a branch cut from `claude/rocket-league-html-game-yv8gr0`, so they don't
  overwrite each other's files. Merge back into that branch when a piece is done.
- `index.html` and `public/index.html` are generated, so they conflict on nearly every merge. Never
  resolve those by hand: resolve the `src/` conflicts, rerun `node tools/assemble.mjs`, then
  `git add` both files.
- Only one session at a time should republish the playable artifact, or they overwrite each other.

## Live site and deploying
- Live site: https://turbo.turbopitch.workers.dev (Cloudflare Worker `turbo`, with LAN play).
  The same push also deploys https://turbo-pitch.pages.dev (Cloudflare Pages: the game only, no
  LAN play).
- Repo: https://github.com/Sonnybtv11-create/RocketLeague. Its default branch is
  `claude/rocket-league-html-game-yv8gr0`.
- **Pushing to that branch is deploying.** Cloudflare builds it from GitHub on every push and the
  site updates about 2 minutes later. No wrangler login is needed. So only push work that's done:
  tests pass and `index.html` has been rebuilt. Work on other branches doesn't go live until it's
  merged into that branch and pushed.
- Push: `git push origin claude/rocket-league-html-game-yv8gr0`.
- On the Mac, GitHub auth goes through the GitHub CLI in `~/.local/gh/bin` (on `PATH` via
  `~/.zshrc`), which is set up as git's credential helper. There's no git user configured, so commit
  with `git -c user.name=Claude -c user.email=noreply@anthropic.com commit ...`, as earlier commits
  do.
- If a push fails with an auth error, the login has expired. The app's terminal panel may not
  accept typing, so run
  `gh auth login --hostname github.com --git-protocol https --web --skip-ssh-key` in a background
  Bash. Give the user the one-time code it prints and https://github.com/login/device, then run
  `gh auth setup-git`.
- Check a deploy:
  1. Build status:
     `gh api repos/Sonnybtv11-create/RocketLeague/commits/<sha>/check-runs --jq '.check_runs[] | {name, status, conclusion}'`
     shows "Workers Builds: turbo" and "Cloudflare Pages".
  2. The live page: `curl -s "https://turbo.turbopitch.workers.dev/?v=$RANDOM" | grep -c '<something new>'`.
     The `?v=` part avoids cached copies.

## Checking your work (do this for anything visual)
Chromium and Playwright are preinstalled in the cloud (on the Mac, see "Local machine" above). Headless rendering uses SwiftShader at about 5 fps, so
the sim runs slower than real time.
- `node tools/shot.mjs "<query>" shots/x.png [--final] [--wait=ms] [--eval="js"] [--gpu]` takes a
  full screenshot (`--gpu`: real GPU on the Mac, much faster). Useful queries:
  - `scene=freeplay|kickoff|spectate`, `q=high`, `size=2` (team size)
  - `body=<id>`: dev override, no unlock needed
  - `cam=x,y,z,tx,ty,tz`: fixed camera in sim uu
  - `light=<preset id>`: dev override of the arena's lighting preset (today only `dfh_day`)
  - `grass=0|1`, `rs=0.5..1` (render scale): dev overrides of those graphics settings
  - hide the HUD for comparisons: `--eval="document.querySelector('#ui-root').style.display='none'"`
- `node tools/chase.mjs --body=jeep --drive=circle --cam=0.55,0.5,-0.95 shots/c` takes close-ups
  from a camera fixed to the player's car, with scripted driving. It also prints the angles of the
  moving parts.
  - `--demo=N` demolishes the car after frame N.
  - `--match=goal|win|lose` fakes match states for the driver animations.
  - `--q=medium`, `--extra=<query>`, `--gpu` as for shot.mjs.
  - Use it for moving parts, rigs and VFX near the car.
- `node tools/gpuperf.mjs [--q=low,medium] [--query=...] [--extra=...]` measures the render
  cost per quality level at 1080p on the real GPU (whole frame: shadow map + scene + post, fenced
  with a pixel readback; timer queries are unreliable on ANGLE/Metal). Compare levels and runs, not
  the 16.7 ms budget: the dev Mac is far faster than a school laptop. Report before/after numbers for
  any rendering change.
- Then *look* at the PNGs with the Read tool: crop or grid them with PIL to save space. `shots/` is
  gitignored.
- Hooks: `window.__api` (`getInput()`, `startFreePlay()`), `window.__game` (`world`, `match`, `fps`)
  and `window.__render`. With `cam=` set, assigning `window.__cam = [x,y,z,tx,ty,tz]` moves the fixed
  camera (scripted camera paths), and `window.__turf` holds the live turf uniforms for tuning
  (`window.__fadeTpp = [start, end, maxRadius]` and `window.__turfLayers(n, sub)` try other grass
  reach / layer counts live).
  `?cardebug=1` exposes `window.__carsDebug.models`, and
  `window.__audioStats()` reports audio activity.
- Sim events are cleared at the start of each tick. To fake one (a demolition, say), emit it inside
  `world.step` (see chase.mjs), or audio and VFX never see it.
- Physics tests for rigs: kart.js / r6driver.js import only three, so they can run in Node with a
  scripted car path. That's much more reliable than reading motion from 5 fps screenshots.

## Map
- `src/sim/`: RocketSim-accurate physics (Z-up, uu = cm). Owned by the lead: don't change its
  behaviour casually; the self-tests guard it.
  The arena collides with Rocket League's real Soccar collision mesh (`sim/soccarField.js`, from
  RLUtilities, GPL-3.0: `tools/arena/soccar/SOURCE.md`), sampled into a distance grid
  (`sim/arenaGrid.js`).
- **Every map uses the Soccar field shell.** `tools/blender/soccar_shell.py` turns that collision
  mesh into clean render geometry (`tools/blender/models/soccar_shell.blend`,
  `src/render/env/soccarShell.js`; standard parts pitch / wall / glass / goal_floor / goal_side /
  goal_net). A new map imports it (`import soccar_shell as SS; SS.build_shell()` in its Blender
  script, `createShell(ctx, preset, style)` from `render/env/shell.js` at runtime) and builds its
  stadium around it. Change a map's look through the shell style, never the shell's shape, so
  every map keeps the real dimensions and what you see is what the cars hit.
- `src/game/`: match flow (`match.js`: states countdown/playing/goal/replay/ended, `lastGoal`,
  `winner`), the replay buffer, `view.js` (the per-frame CarView/MatchView), settings,
  `profile.js` (reward codes like `JEEP` / `KART` unlock garage cars), `modifiers.js` (match
  modifier codes).
- `src/render/`: three.js (Y-up, metres; model space +X forward, +Y up, +Z right; helpers in
  `util.js`).
  - `cars.js` builds a car model. Mesh slots named `<part>.<material>` become part groups. A skin's
    `createRig(groups, {team, cfg, meshes, root, sfx})` returns `update(cv, dt, view)`, an optional
    `demoed(cv, dt)` (called while the car is hidden), and `dispose()`.
  - `cars/skins.js`: garage skins (`jeep`, `kart`) on the Octane hitbox. `CAR_SKINS` in
    `contracts.js`.
  - `cars/kart.js`: ATK Kart materials (blue -> team-colour hue swap) and its pendulum motion rig.
  - `cars/r6driver.js`: the jeep's bacon-hair R6 driver. It sits in the Roblox seat pose and raises
    its arms in the air. On his team's goal he jumps out, falls, breaks apart and goes "oof". On a
    demolition he pops out, waves goodbye and falls apart. At match end he dances if his team won,
    or hangs his head if it lost.
  - `meshpack.js`: decoder for the Blender exports. `env/`: arena, goals, pads, stadium. `vfx/`,
    `post.js`.
  - `env/scenery.js`: what the game cameras can see outside the stadium, and only that
    (`tools/blender/scenery_build.py` casts rays from camera points over the pitch past the stands
    and roof, and drops what none reaches; no camera ever sees the ground). A downtown of modelled
    towers to the east with photo facades, whose tops show over the roof, and the tall cypresses
    round the plaza whose tops show between the stands and the roof. `env/trees.js` draws those as
    impostors of a full 3D cypress rendered by `tools/blender/tree_impostors.py`. The city has its
    own long aerial haze. `env/detail.js` layers tiling photo detail (concrete, roof sheeting,
    painted steel, plates) on the baked stadium from Medium up. Photo assets are CC0 from
    ambientCG / Poly Haven, listed in `tools/assets/SOURCES.md` and packed by
    `tools/assets/pack_textures.py` (`sceneryTextures.js`).
  - `env/turf.js`: the pitch turf. A procedural blade map (tufts of flat blades, 1 m tile, mirrored on
    alternate mow stripes) drives both the flat floor (every level; the only turf on Low) and the 3D
    grass: shell layers in a patch that follows the camera (Medium and up), plus virtual sub-layers
    between shells. Both use one turf light model instead of the full PBR path. The shells fade
    where a blade is about a pixel wide *across* the view (not along it, or the grass stops a few
    metres in front of a chase camera), so the reach scales with resolution; each layer's patch only
    reaches as far as blades can be that tall. Near the end the shells take on the floor's tone, so
    no edge shows. No blades grow on paint. The turf mask (where
    grass grows: not on lines, aprons or pads) comes from `env/textures.js`; colours come from the
    preset's `turf` block.
  - `lighting/`: per-arena lighting. `presets.js` is data only (key light, fills, ambient,
    reflections, sky, backdrop, haze, floodlights, emissive scale, exposure, grade, bloom, optional
    local lights, optional turf look); each arena names one (`ARENA_LIGHTING` in `environment.js`, today
    `dfh_day`, a fixed sunny afternoon: there is one time of day per arena). The stadium's static
    geometry is lit by a lightmap that `tools/blender/arena_build.py --bake` bakes in Cycles from
    that preset's sun and sky, so re-bake after changing its key, ambient or sky. `lighting.js`
    builds the lights (real-time sun shadows only for cars and ball), the camera-following shadow,
    the one env map per arena (captured from the arena itself), the haze and the runtime local-light
    slots (`ctx.addLocalLight`, documented in its header); `tonecurve.js` is the shared tone curve + grade (three.js CustomToneMapping: Low
    runs it in every material, Medium+ once in the post output pass). Things every arena shares
    (glossy clear-coat cars, contact shadows, selective bloom, haze model) stay in code. A new arena
    adds a preset; it shouldn't need code changes. Arena modules read `ctx.lighting` for preset
    colours (floodlights, crowd light, backdrop tint, emissive scale).
  - Materials with `envMap` null use `scene.environmentIntensity` and ignore their own
    `envMapIntensity` (three.js). The lighting module hands the env map to arena materials and
    `cars/materials.js` to car/ball materials, so per-material intensities count.
- `src/audio/`: Web Audio. Everything is synthesised except packed recordings: `kart.js`
  (`KartLayer`, `decodeSounds`) and `*Sounds.js`. Render rigs play sounds through `ctx.sfx(name,
  pos)` -> `audio.playSfx`.
- `src/ui/`: menus, including the garage, Profile (redeem codes) and the modifier-code box; HUD.
- `src/bots/`, `src/camera/`, `src/input/`, `src/net/` (LAN/WebRTC + relay), `worker/` (rooms).

## Assets pipeline
- Blender models live in `tools/blender/models/`. Importers in `tools/blender/import_*.py` write
  `src/render/cars/*Mesh.js` through `tools/blender/meshpack.py`.
- Blender needs the bpy wheel in a uv venv (gitignored):
  `uv venv --python 3.13 .bl && uv pip install --python .bl/bin/python bpy`, then
  `.bl/bin/python tools/blender/import_kart.py`.
- Don't name a scratch script after a stdlib module (e.g. `inspect.py`): bpy crashes on import.
- Sounds: `tools/sounds/<set>/*.mp3` plus `CREDITS.md`. `node tools/pack_sounds.mjs` writes
  `src/audio/<set>Sounds.js`. BigSoundBank (CC0) has worked well. freesound and Wikimedia block
  scripted downloads, and Sketchfab downloads need the user to sign in and upload the file.

## Open items
- The jeep driver's demolition wave has a `'bye'` sound slot (`audio.playSfx('bye')`) with no sound
  yet. The owner wants a "work at a pizza place ... baii" clip but hasn't identified it. Ask for a
  link or file. Add it as `tools/sounds/jeep/bye.mp3`, then repack.
