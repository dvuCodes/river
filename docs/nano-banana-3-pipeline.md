# Nano Banana 3 Game Asset Pipeline (Starglade Reference & River Mapping)

Reference breakdown and verbatim transcript from Kevin Ngo's (`@kevin_t_ngo`) walkthrough of building **Starglade** (`kevintngo.github.io/starglade`) with **Nano Banana 3** on fal, mapped directly to River's existing asset, audio, and Godot packages.

- Source post: `https://x.com/kevin_t_ngo/status/2131041299927339474`
- Playable demo: `https://kevintngo.github.io/starglade`

> "I made a technical breakdown of how I used Nano Banana 3 on fal to make a pixel art battle arena game. Everything started as an image: the map, the characters, and the spells. The strangest trick is that the sound effects started as images too."

---

## 1. Full Video Transcript (`00:00`–`02:34`)

*Extracted from the video's English captions (auto-caption "fall" normalized to "fal"), grouped by on-screen chapter titles.*

### Intro (`00:02`–`00:15`)
> This is Starglade, set in a glowing jungle at twilight. Almost every picture in it was painted with Nano Banana 3 on fal: the ground, the champions, the spells—even the sounds.

### Chapter 1 — One style key, sent with every request (`00:18`–`00:22`)
> It starts with one painting—the style key. Almost every request carries it as a reference.

### Chapter 2 — Paint large, then snap (`00:24`–`00:30`)
> Pixel art lives on a grid, so everything is painted large, then snapped—one color per cell from one palette.

- On-screen spec: painted at `2720 × 1530`, then quantized to one color per grid cell from a single shared palette.

### Chapter 3 — Paint over a plan (`00:33`–`00:42`)
> The map is one painting, nearly four thousand pixels wide. Its layout comes first, as a flat plan where every color stands for a surface.

- On-screen spec: `3,840` pixels wide overhead map driven by a flat color-coded layout plan + lane/surface legend.

### Chapter 4 — Paste the finished neighbors in (`00:44`–`00:52`)
> The model paints over the plan, piece by piece, with the finished neighbors pasted in, so every slab and crack runs straight across the joins.

- On-screen spec: `120` tiles at `480 × 270` each, painted via Nano Banana 3 edit with previously completed neighbor borders composited into the input canvas.

### Chapter 5 — Copy it, then describe each frame (`00:57`–`01:05`)
> The same idea makes animation. Copy a finished crystal ten times, describe each frame in a sentence, and one request returns the whole shatter.

- On-screen input: `Image 1: the crystal, 10 times` → Nano Banana 3 edit → `Result: 10 frames`.
- Verbatim on-screen prompt:
  ```text
  1. A bright crack of light appears deep inside the crystal.
  2. More cracks spread outward; the inner light pulses brighter.
  3. The crystal glows near white through a web of cracks.
  4. A blinding near-white flare as the crystal breaks apart.
  5. It bursts into sharp shards that fly outward and start to fall.
  6. The shards fall; the light at the center fades.
  7. The shards fall lower, toward the ground.
  8. The shards land on the ground, some still glowing.
  9. They settle in a small heap, glowing faintly.
  10. At rest, the light out: dim cyan glass.
  ```

### Chapter 6 — One sheet, every frame (`01:11`–`01:14`)
> Champions are the hardest test—more than 600 frames each, in eight directions, all from one approved design sheet.

- On-screen spec: 4-view turnaround design sheet ("Sola's design sheet") → `658` frames of Sola across `14` animations and `8` directions.

### Chapter 7 — Give motion a pose to follow (`01:18`–`01:23`)
> For motion, every frame of a run starts as a rough pose, and Nano Banana 3 paints the character over it.

- On-screen flow: `Pose guide [code]` → `Painted over it [Nano Banana 3 edit on fal]`.

### Chapter 8 — Ask for a normal map (`01:29`–`01:45`)
> A flat painting can't react to light, so everything gets a second picture—a normal map—which records the way each pixel faces. Now the engine can light the scene for real. Crystals glow on the leaves around them, and a spell lights the stones as it passes.

- On-screen flow: `Color` + `Normal map [Nano Banana 3 · normals]` → `Lit by the engine [code]`.

### Chapter 9 — Paint the sound (`01:49`–`02:15`)
> Strangest of all, the sound effects are paintings too. A spectrogram is a picture of a sound. Time runs left to right, and pitch runs bottom to top. So we described each sound as shapes: a thin rising line, a bright vertical crack, a scatter of sparks. Nano Banana 3 painted it, and a script turned the picture into audio. Here's that painting, played back.

- On-screen spec: `One painting: 9 frames and their sound`, played back at full speed (`0.51s`) and one-third speed (`1.53s`) with annotations (`Rising line`, `Crack`, `Glide down`, `Sparkle`).
- Verbatim on-screen prompt:
  ```text
  Bottom quarter: a spectrogram on pure black.
  Time runs left to right, 0.6 seconds.
  Frequency runs from 80 Hz at the bottom to 14 kHz at the top.
  22-33%: a thin magenta ribbon rising from 900 Hz to 1.8 kHz.
  At 33%: one razor-thin bright streak from 300 Hz to 12 kHz, the crack of the bolt leaving.
  33-60%: a bright ribbon gliding down from 2.6 kHz to 1.1 kHz.
  33-70%: a scatter of bright dots between 6 and 13 kHz.
  ```

### Outro (`02:24`–`02:29`)
> That's how we made Starglade with Nano Banana 3 on fal. It runs in your browser. Come and play.

---

## 2. Mapping These Techniques to River

River already ships the baseline **Nano Banana 3** image provider (`packages/agent/src/image/gemini.ts`), multi-turn **Asset Studio** sessions (`packages/agent/src/asset-studio.ts`), zero-dependency RGBA sprite slicing (`packages/core/src/assets/sprite-slicer.ts`), Godot `SpriteFrames` `.tres` generation (`packages/adapter-godot/src/sprite-frames.ts`), and zero-dependency 16-bit PCM WAV encoding (`packages/agent/src/audio/procedural.ts`).

The table below maps each Starglade technique to what River already has and the concrete additions needed to support it end-to-end.

| Technique | Already in River | What to Add in River |
| --- | --- | --- |
| **1. Style key on every request** | `ImageGenConfig` (`stylePrompt`, `palette`, `outlineColor`) in `packages/core/src/project/types.ts`; up to 4 reference images in `packages/agent/src/image/gemini.ts`. | Add `styleKey?: string` (relative asset path, e.g. `.river/refs/style-key.png`) to `ImageGenConfig` in `river.json` and auto-prepend it as `Image 1` in `asset-studio.ts` and `asset-jobs.ts` unless opted out. |
| **2. Paint large, then snap** | `palette?: string[]` in `ImageGenConfig`; pure RGBA buffer utilities in `packages/core/src/assets/sprite-slicer.ts`. | Add `packages/core/src/assets/pixel-snap.ts`: grid-cell downsampler (center or mode sample per cell) + OKLab/RGB nearest-color quantizer locked to `imageGen.palette`, preserving RGBA alpha and clean 1px pixel boundaries. |
| **3. Plan-driven tiled map + neighbor seams** | Multi-reference image editing in `gemini.ts`; `backdrop` and `tileset` categories in `packages/agent/src/image/prompt.ts`. | Add a tiled map pipeline (`packages/agent/src/map-painter.ts`): takes a flat color-coded plan PNG + color-to-surface legend + tile dimensions (e.g. `480×270`), iterates tiles in scanline order, composites completed top/left neighbor border strips onto each tile's plan crop, calls Nano Banana 3 edit with `[styleKey, tileCanvas]`, pixel-snaps, and stitches into a master map + chunked textures. |
| **4. Copy-and-describe animation strips** | `sprite-sheet` category; `gridSlice` / `autoSlice` in `sprite-slicer.ts`; `buildGodotSpriteFramesTres` in `packages/adapter-godot/src/sprite-frames.ts`. | Add a frame-strip builder (`packages/core/src/assets/frame-strip.ts`) that tiles an approved base sprite `N` times into a uniform reference sheet, sends `[styleKey, tiledBaseSheet]` + numbered per-frame descriptions in one request, then feeds the output straight into `gridSlice()` → `buildGodotSpriteFramesTres()`. |
| **5. Character design sheet + pose guides** | Multi-turn sessions (`AssetStudioSession`, `fromTurnId`) and reference attachments. | Add a `design-sheet` preset (4-view or 8-direction turnaround stored per character) and a pose-guide job runner that accepts code-generated/Godot-captured pose strips and sends `[styleKey, designSheet, poseGuide]` per animation/direction batch, slicing directly into multi-animation `SpriteFrames` `.tres`. |
| **6. Paired normal map pass** | `sceneEffects` prompt controls; Godot `SpriteFrames` `.tres` generator. | Add a `normal-map` follow-up pass in `asset-studio.ts` / `asset-jobs.ts` that takes a finished albedo turn, prompts Nano Banana 3 for an aligned tangent-space normal map (`#8080FF` flat base, matching silhouette), and copies the exact alpha mask from the albedo. Extend `sprite-frames.ts` to optionally emit Godot `CanvasTexture` (`diffuse_texture` + `normal_texture`) so `PointLight2D` lights sprites dynamically. |
| **7. Spectrogram-to-audio SFX** | `encodeWavPcm16` (`44.1 kHz` mono PCM WAV) in `packages/agent/src/audio/procedural.ts`; pluggable provider registry in `packages/agent/src/audio/registry.ts`. | Add `packages/agent/src/audio/spectrogram.ts` (`gemini-spectrogram` audio provider): prompts Nano Banana 3 for a black-background magnitude spectrogram (or crops the bottom quarter of a combined FX+sound sheet), converts `(x → time, y → log/linear frequency 80 Hz–14 kHz)` luminance to PCM via pure-TS Griffin-Lim / inverse STFT, and encodes with `encodeWavPcm16()`. |

---

## 3. Implemented Modules & CLI Usage

All five steps of the build order are implemented across `@river/core`, `@river/adapter-godot`, `@river/agent`, and `@river/cli`:

1. **`styleKey` + `pixel-snap`**
   - Core PNG codec & RGBA ops: `packages/core/src/assets/png.ts` (`decodePng`, `encodePng`, `createRgba`, `cropRgba`, `blitRgba`, `scaleNearestRgba`)
   - Pixel-art grid snapper & perceptual OKLab palette quantizer: `packages/core/src/assets/pixel-snap.ts` (`pixelSnapRgba`, `pixelSnapPng`)
   - Project config (`river.json`): `imageGen.styleKey` (auto-attached as Image 1 in `asset-studio.ts` and `asset-jobs.ts`) and `imageGen.pixelSnap`
   - CLI: `river asset snap --source <rel.png> --out <rel.png> --cell-size 4 --palette "#10141f,#00ccb8"`
2. **Paired Normal Maps + Godot `CanvasTexture` Export**
   - Tangent-space normal re-normalization + albedo alpha-mask transfer: `packages/core/src/assets/normal-map.ts` (`normalizeNormalMapRgba`, `postProcessNormalMapPng`)
   - Normal map generation pass: `packages/agent/src/normal-map.ts` (`generateNormalMap`)
   - Godot 4 `CanvasTexture` export: `packages/adapter-godot/src/sprite-frames.ts` (`buildGodotCanvasTextureTres`, plus `normalTextureResPath` on `buildGodotSpriteFramesTres`)
   - CLI: `river asset normal-map --source art/crystal.png [--out art/crystal_n.png] [--hint "..."]`
3. **Copy-and-Describe Frame Strips, Design Sheets & Pose-Guided Animation**
   - Frame tiling + procedural 8-directional mannequin pose rasterizer: `packages/core/src/assets/frame-strip.ts` (`buildRepeatedFrameSheet`, `buildPoseGuideSheet`, `buildPresetPoseFrames`, `rasterizeStickPose`)
   - Pipeline runners: `packages/agent/src/animation-pipeline.ts` (`generateCopyDescribeAnimation`, `generateDesignSheet`, `generatePoseGuidedAnimation`)
   - CLI:
     - `river asset animate --source art/crystal.png --frames-file shatter.json --out art/shatter.png --with-normal --godot-tres art/shatter.tres`
     - `river asset design-sheet --prompt "Sola, glowing jungle mage" --views 4 --out art/sola_sheet.png`
     - `river asset pose-animate --design-sheet art/sola_sheet.png --pose-preset run --direction se --frame-count 8 --out art/sola_run_se.png --godot-tres art/sola_run_se.tres`
4. **Spectrogram-to-Audio Provider (`gemini-spectrogram`)**
   - Pure-TS radix-2 FFT/IFFT + Griffin-Lim phase reconstruction + WAV encoder: `packages/agent/src/audio/spectrogram.ts` (`fftRadix2`, `spectrogramRgbaToSamples`, `spectrogramPngToWav`, `geminiSpectrogramAudioProvider`, `convertProjectSpectrogramToWav`)
   - Registered in `packages/agent/src/audio/registry.ts` as `gemini-spectrogram`
   - CLI:
     - `river audio generate --provider gemini-spectrogram --kind sfx --prompt "..." --duration 0.6 --out audio/bolt.wav`
     - `river audio spectrogram --source art/bolt_sheet.png --bottom-quarter --duration 0.6 --out audio/bolt.wav`
5. **Neighbor-Aware Tiled Map Painter**
   - Scanline tile orchestrator with top/left neighbor border compositing, active-surface legend detection, per-tile snapping, and optional normal-map + Godot `CanvasTexture` export: `packages/agent/src/map-painter.ts` (`paintTiledMap`, `buildNeighborTileCanvas`, `detectSurfacesInTile`)
   - CLI: `river asset paint-map --plan art/arena_plan.png --legend-file legend.json --tile-width 480 --tile-height 270 --overlap 64 --out art/arena.png --with-normal --godot-tres art/arena.tres`
