# Rocket League Soccar collision mesh

These eight files are Rocket League's own Soccar arena collision mesh, as shipped by
[RLUtilities](https://github.com/samuelpmish/RLUtilities) (branch `develop`,
`assets/soccar/soccar_{corner,goal,ramps_0,ramps_1}_{vertices,ids}.bin`). RLUtilities is licensed
under the GNU GPL v3.0; these files are redistributed unchanged under that licence.

- `*_vertices.bin`: float32 x, y, z triples in Unreal units (Z up).
- `*_ids.bin`: int32 triangle vertex indices.

`node tools/arena/pack_soccar.mjs` packs them into `src/sim/soccarMesh.js`, and `src/sim/arena.js`
assembles the full field exactly as RLUtilities' `Field::initialize_soccar()` does
(`src/simulation/field.cc`): four mirrored corners, two goals (translated to y = -5120, one mirrored
in y), the side ramps mirrored in x, plus the floor, ceiling (z = 2048) and side-wall planes.
