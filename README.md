# TURBO PITCH

A browser car-soccer game in a single page (`index.html`), with physics ported from RocketSim.
Play against bots or free play from any copy of the file. LAN play (friends on other computers)
needs the website version described below.

## Putting it online with LAN play (Cloudflare)

LAN play uses a small Cloudflare Worker that ships in this repo (`worker/index.js`, configured by
`wrangler.jsonc`). It serves the game from `public/index.html` and gives every 6-digit game code a
"room" on the same website. Because everything goes through the game's own site, it works on
school or office Wi-Fi that blocks other services. When the computers can reach each other directly,
the game connects directly. When they can't, the website relays the game traffic.

**One-time setup (no command line needed):**

1. Sign in at <https://dash.cloudflare.com> and open **Workers & Pages**.
2. Choose **Create** → **Workers** → **Import a repository** and connect your GitHub account if asked.
3. Pick this repository. Set the branch to the one with the latest game. Leave the build command
   empty and keep the deploy command as `npx wrangler deploy`. Then press **Deploy**.
4. When it finishes you get a link like `https://turbo-pitch.<your-name>.workers.dev`. Open that link
   on every computer. Under **Settings → Domains & Routes** you can also add your own domain.

After this, every push to that branch redeploys the site by itself. The Worker and its Durable
Object rooms run on Cloudflare's free plan.

A site that only hosts `index.html` (for example a Cloudflare Pages upload) can still run the game,
but not LAN play. The LAN screen will say "Network play isn't set up on this website yet".

**From a terminal instead:** `npx wrangler login`, then `npx wrangler deploy`.

## How LAN play works

- **Host:** **Play LAN › Host game** opens a room and shows a 6-digit code.
- **Joiners:** **Play LAN › Join game**, then type the code.
- **Who runs the match:** the host's computer runs the match, including the bots. Joiners send their
  controls and draw the host's game.
- **How it connects:** for each joiner the host tries a direct WebRTC connection for 4 seconds. If
  that doesn't open, which is normal on school Wi-Fi, the game goes through the website's room.
  The lobby shows which one each player got: **Direct** or **Via website**.
- **Free plan budget:** relayed play uses the Worker's free daily allowance of Durable Object
  requests. Roughly a few hours of relayed 1v1 a day; bigger lobbies use it faster. Direct connections
  use almost none. Usage is shown in the Cloudflare dashboard.

## Profile and reward codes

**Profile** on the main menu (or the Profile button by your name) shows:

- **Your name:** type a new one and press Save or Enter. It's used in matches and LAN lobbies.
- **Your level and rank.**
- **Stats on this device:** games played, wins, losses, win rate, win streaks, MVPs, goals, assists,
  saves, shots and demolitions. Every match vs bots and LAN match you finish counts; free play doesn't.
  They're saved in this browser, so another computer has its own stats.
- **Redeem a code:** a code unlocks items on your profile, such as a car skin. Unlocked items are listed
  underneath and stay unlocked on this device.

Codes so far: `JEEP` (the Jeep) and `KART` (the ATK Kart). Both are cars on the Octane hitbox and go
straight into your Garage. To add a code, put it in `REWARD_CODES` in `src/game/profile.js`. The
comment at the top of that file shows the format.

## Development

- `node tools/assemble.mjs` bundles `src/` into `index.html` and `public/index.html`.
- `node tools/run-selftests.mjs` runs the physics and game self-tests.
- `node tools/shot.mjs "scene=freeplay&body=jeep" shots/x.png` takes a screenshot; `node tools/chase.mjs --body=kart --drive=circle`
  takes close-ups from a camera fixed to your car (moving parts, driver animations).
- `npx wrangler dev --port 8787` runs the website and rooms locally.
- `node tools/e2e-lan.mjs [--relay | --block-p2p]` runs a two-browser LAN test against that local site.

## Car models (Blender)

The Vector (Octane) car is the Blender model in `tools/blender/models/octane.blend`.
`tools/blender/import_octane.py` converts it for the game:

- **Body:** reduced to about 26k triangles and written to `src/render/cars/vectorMesh.js`.
- **Wheel:** one wheel (front right), reduced to about 7k triangles and written to
  `src/render/cars/vectorWheel.js`. The game uses it for all four wheels.
- **Placement:** the model is placed so its wheel centres land on the game's wheel positions.
- **Materials:** Blender material names map to the game's material slots:
  - `Paint_Primary_Blue` becomes the team colour.
  - Glass, trim, chrome and metals, and the lights keep their own looks.
  - `Emit_Boost_Blue` glows in the team colour and brightens while boosting.

The ball is the Blender model in `tools/blender/models/ball.blend`, converted by
`tools/blender/import_ball.py` into `src/render/cars/ballMesh.js`. The importer:

- **Core:** replaces the honeycomb core (about a million displaced faces) with a 5k-triangle sphere
  that keeps the model's UVs. The game redraws the hex holes per pixel from those UVs, with the same
  spacing, size, colours and recess as the honeycomb texture.
- **Other parts:** reduces the scale panels and armour to fit a budget, keeps the small parts (lenses,
  vents, clips) close to their original shape, and gives the lettering its own budget.
- **Lights:** the lenses glow cyan in midfield and blue or orange in each team's half. The whole ball
  lights up briefly when a car hits it.

The arena is Rocket League's real Soccar field. Its collision mesh comes from
[RLUtilities](https://github.com/samuelpmish/RLUtilities) (`assets/soccar/`, GPL-3.0, see
`tools/arena/soccar/SOURCE.md`), assembled the way the game does it: the physics collides with it
(`src/sim/soccarField.js`, sampled into a distance grid by `src/sim/arenaGrid.js`), and
`tools/blender/soccar_shell.py` turns the same mesh into the visible shell (pitch, walls, glass, goal
interiors) that every map builds on (`tools/blender/models/soccar_shell.blend`,
`src/render/env/soccarShell.js`).

The stadium round it is modelled by `tools/blender/arena_build.py`: stands, roof, floodlights, end
podiums, flags, trees, display housings and the screen mounts the LED screens (`src/render/screens/`)
show on, plus a lightmap baked in Cycles under the arena's fixed sunny afternoon (`--bake`). It saves `tools/blender/models/arena_stadium.blend` and exports
`src/render/env/stadiumMesh.js`. The goal frames and boost pads come from
`tools/blender/arena_assets.py` (`src/render/env/arenaAssets.js`). Material names start with the game
slot they map to. All Blender scripts share `tools/blender/meshpack.py` for export.

Skins are extra cars on an existing hitbox, unlocked with **Profile › Redeem a code**. They then appear
in the Garage (`REWARD_CODES` in `src/game/profile.js`, `CAR_SKINS` in `src/contracts.js`).
The jeep (code `JEEP`, Octane hitbox) comes from `tools/blender/models/jeep.blend` through
`tools/blender/import_jeep.py`. It is scaled evenly to the Octane's footprint, and its green parts
take the team colour. The game side lives in `src/render/cars/skins.js`.

The jeep is driven by a bacon-hair Roblox avatar: "Bacon Hair." by John Doe (@mauimorehu) on
[Sketchfab](https://sketchfab.com/3d-models/bacon-hair-55184f05d7104daa80a3662f73648142), CC BY 4.0
(`tools/blender/models/bacon_hair.glb`). `tools/blender/import_bacon.py` splits it into Roblox's six R6
parts (head, torso, two arms, two legs) plus the hair, and seats it the way Roblox seats an R6 in a
VehicleSeat. `src/render/cars/r6driver.js` animates it like Roblox does:

- **Driving:** the R6 seated pose: arms straight out to the wheel, legs straight along the seat, the
  body welded rigidly to the jeep. The joints turn at Roblox's motor speed, so the driver snaps from
  standing into the seat when the jeep appears. When the jeep is in the air his arms go straight up
  (the R6 jump pose).
- **His team scores:** he jumps out of the jeep, falls (R6 fall pose), breaks apart when he hits the
  floor and goes "oof" (a CC0 recording, `tools/sounds/jeep/CREDITS.md`). He's back in his seat for
  the replay or kickoff.
- **Demolished:** he pops out of the wreck, lands on his feet, waves goodbye and falls apart. He's back
  in the seat when the jeep respawns.
- **End of the match:** the winners' drivers stand on their seats and do the R6 dance; the losers stay
  seated with their heads down.

The ATK Kart (code `KART`, Octane hitbox) comes from `tools/blender/models/kart.blend` through
`tools/blender/import_kart.py`, which bakes every surface into one colour atlas and splits off the
parts that move. `src/render/cars/kart.js` draws it and moves those parts:

- **Team colour:** the kart is blue-trimmed. On the orange team every blue surface (stripes, bumpers,
  rim lips, seats, piping) turns orange at the same brightness; white, yellow, red and green stay.
- **Hanging and loose parts** are small pendulums driven by the car's real motion (speeding up,
  braking, cornering, jumps and landings): the tomato and burger charms swing on their strings and
  stream back in the wind; the whip flag bends and its cloth flutters harder with speed; the llama
  bobble-head wobbles; the cooler, axe and propane tank jiggle and hop on landings; the cooler lid
  bangs open; the pickaxe sign swings on its hinge; the roof light bar rocks.
- **Driver controls:** the steering wheel turns with steering, the GO / STOP pedals press, the coil
  springs follow the suspension and the tail lights brighten when braking.
- **Sounds** are real recordings: a small engine loop pitched by speed, a flag flapping in the wind,
  metal rattles on landings and bumps, a plush squeak when the charms bounce, and a beep-beep horn
  when the kart scores or demolishes someone (`src/audio/kart.js`). All are CC0 from BigSoundBank;
  sources and edits are listed in `tools/sounds/kart/CREDITS.md`. `node tools/pack_sounds.mjs`
  packs every `tools/sounds/<set>/` into `src/audio/<set>Sounds.js`.

To rebuild after editing a model:

    uv venv --python 3.13 .bl && uv pip install --python .bl/bin/python bpy
    .bl/bin/python tools/blender/import_octane.py [--target 26000] [--wheel 7000]
    .bl/bin/python tools/blender/import_ball.py [--target 46000] [--print 9000]
    .bl/bin/python tools/blender/arena_assets.py [--preview out_prefix]
    .bl/bin/python tools/blender/import_jeep.py
    .bl/bin/python tools/blender/import_bacon.py
    .bl/bin/python tools/blender/import_kart.py [--target 30000] [--atlas 1024]
    node tools/assemble.mjs

`tools/blender/octane_build.py` is the earlier script-built body. To use it again, run it in place
of the importer. `?procedural=1` in the URL shows the older code-built car and ball for comparison.

## Third-party data

- **Soccar collision mesh**: from [RLUtilities](https://github.com/samuelpmish/RLUtilities)
  (`assets/soccar/*.bin`), licensed GPL-3.0. Kept unmodified in `tools/arena/soccar/` and packed into
  `src/sim/soccarMesh.js`; the visible arena shell is derived from it. Details in
  `tools/arena/soccar/SOURCE.md`.
- **Photo textures**: CC0 texture sets from [ambientCG](https://ambientcg.com) (concrete, painted
  steel, roof sheeting, plastic, steel plates, bark, building facades), packed by
  `tools/assets/pack_textures.py` into `src/render/env/sceneryTextures.js`. The list, and how to
  fetch them again, is in `tools/assets/SOURCES.md`.
