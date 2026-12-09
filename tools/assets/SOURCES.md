# Photo assets for the arena and its surroundings

All CC0 (public domain): no attribution required, credited anyway in the README. The downloads live
in `tools/assets/cache/` (gitignored); only resized, compressed copies ship in the game.

| Asset | Source | Used for |
|---|---|---|
| Concrete034 (2K JPG) | https://ambientcg.com/view?id=Concrete034 | stadium concrete detail |
| PaintedMetal004 (1K) | https://ambientcg.com/view?id=PaintedMetal004 | wear on painted steel |
| CorrugatedSteel005 (1K) | https://ambientcg.com/view?id=CorrugatedSteel005 | roof sheeting |
| Plastic010 (1K) | https://ambientcg.com/view?id=Plastic010 | seats |
| MetalPlates008 (1K) | https://ambientcg.com/view?id=MetalPlates008 | dark steel parts |
| Bark014 (1K) | https://ambientcg.com/view?id=Bark014 | cypress trunk (impostor render) |
| Facade021A, 022A, 024A, 025A (2K) | https://ambientcg.com/view?id=Facade021A (etc.) | city tower facades |

Fetch: ambientCG zips from `https://ambientcg.com/get?file=<id>_<res>-JPG.zip` into
`tools/assets/cache/ambientcg/<id>/` (unzipped).

Then, in Blender's Python (`/Applications/Blender.app/Contents/MacOS/Blender --background --python`):
1. `tools/assets/pack_textures.py`: detail textures and facades -> `src/render/env/sceneryTextures.js`
2. `tools/blender/tree_impostors.py`: tree impostor atlases -> `src/render/env/treeImpostors.js`
3. `tools/blender/scenery_build.py`: the visible city and tree placements -> `src/render/env/sceneryMesh.js`
   (reads the facade tile sizes from step 1)
