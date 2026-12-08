# Arena ↔ screens contract

Two pieces of work are built in parallel and must fit together without either one guessing:

- **The arena (map)**: geometry, materials, textures, baked lighting, and *where* screens go.
- **The screens system**: everything about *what a screen is and shows*: pixels, content,
  animation and the light it gives off.

This file is the interface between them. Change it only on purpose, in a commit that says so, and
tell the other side.

## 1. Mounts: how an arena says "a screen goes here"

- In the arena's `.blend`, every display surface is a single **rectangular plane** named
  `SCREEN.<kind>.<id>`, for example `SCREEN.jumbo.blue_end` or `SCREEN.ribbon.upper_n_03`.
  - The plane's local +Z (its face normal) points *out of the display*, toward the viewer.
  - Its local +Y is the display's "up".
  - The plane's size is the display's lit area. The map models the housing, bezel, frame,
    supports and cables around it. It does **not** model or texture the display face itself.
- The arena exporter writes these into the arena module as plain data:

  ```js
  export const screenMounts = [
    { id: 'blue_end', kind: 'jumbo', center: [x, y, z], normal: [x, y, z], up: [x, y, z],
      width: 16.0, height: 9.0 },   // render space: three.js Y-up, metres
    ...
  ];
  ```

- The screens system builds its display quad 1 cm in front of each mount, so the frame shows
  around it with no z-fighting.
- Mounts are static. No animated or moving screens.

## 2. Kinds

| kind | what it is | typical size | pixel pitch |
|---|---|---|---|
| `jumbo` | big video board: score, replays, goal celebrations | 12–20 m wide, ~16:9 | 2.5 cm |
| `ribbon` | long, thin LED band on stand fascias and around tiers | 0.6–1.5 m tall, any length | 2.0 cm |
| `board` | pitch-side or goal-side LED advertising board | 0.8–1.2 m tall, 4–12 m long | 1.5 cm |
| `tower` | vertical or pillar display (corners, entrances) | 1–3 m wide, 4–12 m tall | 2.0 cm |

- Resolution = `round(size / pitch)` on each axis, so every screen of a kind has the same physical
  pixel size. A surface over 1024 px on an axis is split into tiles that render as one seamless
  display.
- A new kind needs a row here first.

## 3. What the arena owns vs what the screens system owns

| The arena | The screens system |
|---|---|
| Placement, size and count of mounts | Display surface, LED pixel look, content, animation |
| Housings, frames and supports, modelled and textured | Light the screens give off onto the arena (per quality level) |
| Baked lighting for static geometry (it may bake a *neutral, dim* screen glow; never content colours) | Driving content from match state and events |
| The fixed time of day and weather of that arena | Behaving the same in every arena (see `src/render/screens/MANUAL.md`) |

## 4. Integration

- The arena module exports `screenMounts`. `environment.js` passes them to
  `createScreens(ctx, mounts)` from `src/render/screens/`, which returns
  `{ update(dt, matchView, events), setQuality(name), dispose() }`.
- Until the new arena lands, the screens system tests on temporary mounts placed in today's
  stadium. Once the arena merges, those are deleted in favour of the arena's real `screenMounts`.
- Whichever branch merges second does the integration and rebuilds `index.html`. Never merge the
  generated `index.html` by hand.
