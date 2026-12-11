# Face morphs: moving the face mesh and redrawing the image on it (#50)

Status: **in the engine and the format** (2026-12-04). The pipeline came with PR 1 (#256), the format with PR 2
(`1.0.0-draft.5`, spec §5.5 and §6.3, #259, #260), the built-in `morph` layer type and the face as drawn (anchors,
occluder, masks, shader inputs, script data) with PR 3 (#261), the plugin hook and `@ouaf/caricature` with PR 4. The maintainer's visual review passed, and the Redmi Note 11S measurements passed the gate (below).

## Question

How does a filter change the shape of a face (a dog's snout, a rounder head, a caricature) so that the result holds
when the head turns, without changing what the engine knows about the person (pose, expressions, ids)?

The design is the [proposal](https://github.com/open-ar-filter/ouaf/issues/50#issuecomment-7395369203) of #50, with
the [amendments](https://github.com/open-ar-filter/ouaf/issues/50#issuecomment-7395723739) A1–A9. This record says
what PR 1 built, what it measured, and what it found that changes the plan.

## What is built

| Part | Where | What |
|---|---|---|
| Canonical mesh | `anchoring/canonical-mesh.ts` | The 468 neutral vertices of MediaPipe's canonical face model (`CANONICAL_MESH_CM`, cm) and the same in the head frame, in face units (`CANONICAL_MESH`). |
| Face shape | `anchoring/face-shape.ts` | Per face and frame: tracked positions (once), the summed field, the drawn positions, and the tracked vertices in the head frame (`local`, on demand). |
| Region morph | `layers/morph/field.ts` | The field of the proposed `morph` vocabulary: `anchor`, `center`, `radius` (ellipsoid), `offset`, `scale`, weights on the neutral face. |
| Geometry | `layers/morph/geometry.ts` | Silhouette (convex hull on screen), skirt, fill, and the two positions of every vertex (drawn, source). |
| Pass | `layers/morph/pass.ts` | One pass for the stack, first in the `warp` stage: copy, skirts and fills without depth (farthest face first), then the closed meshes, both sides, with a depth test. |
| Hook | `engine/layer-type.ts`, `engine/engine.ts` | `MorphLayer.displace(face, out, opacity)`; the engine sums the layers per face. Experimental until PR 4. |
| Playground | `apps/playground/src/engine/test-plugin.ts` | `/engine.html?…&mesh` (wireframe). PR 1 also had `playground:morph` (the proposed vocabulary, plus `scaleOn`), replaced by the `morph` layer type in PR 3, and `playground:caricature`, replaced by `@ouaf/caricature` in PR 4. |
| Fixtures | `filters/fixtures/morph-*` | `morph-snout`, `morph-snout-fur`, `morph-shrink` (inward), `morph-caricature`, `morph-snout-nose` (a sticker on the snout, PR 3); bench cases `morph: snout` and `morph: snout + fur`. |

Not built in PR 1, as planned: the format (PR 2), anchors, occluder, masks and script data on the drawn face (PR 3),
the plugin package and the replacement of `registerLandmarkModifier` (PR 4).

## What PR 3 adds: the `morph` layer and the face as drawn

| Part | Where | What |
|---|---|---|
| Layer type | `layers/morph/layer.ts`, `index.ts` | The built-in `morph` (spec §6.3): one region per anchor (`field.ts`), its properties evaluated per face, `faces`, `visible`, `opacity`. `playground:morph` is gone; the fixtures use `morph`. |
| Order | `engine/engine.ts` | The morph layers are updated and summed **before** the other layers' `update`, so objects are placed on the drawn face whatever the stack order. |
| Anchors | `engine/anchor-provider.ts` | `DrawnAnchors` (`FrameContext.anchors`): the tracked anchor translated by the mean move of its landmarks through the head frame (`FaceShape.anchorMove`); `head` and plugin anchors never move. `FrameContext.trackedAnchors` keeps the tracked ones. |
| Landmarks | `anchoring/face-shape.ts` | `FaceShape.writeLandmarks` gives `FrameContext.drawnFaces`: each mesh vertex moved by the change of its projection (x, y) and of its relative depth (z, at the slope `writeFaceMesh` uses, read from the two vertices farthest apart in z), each iris (468–472 right, 473–477 left) by the mean move of its eye's contour. Without a morph, `drawnFaces` is the tracked frame itself. |
| Readers | layers, `script/frame-data.ts` | Drawn: objects, `warp` centres, the head occluder (`FrameContext.drawnMesh`), the head part of a `faceTexture` (`head`, #264: a pass of its own right after the morph pass, `PassLayer.afterMorphs`, on the occluder's skirt from the drawn contour; painted in the `face` stage it would be stretched by the morph pass's skirt and would leave the head the occluder hides models behind), `region: "face"`, `post` shaders, script `anchors` and `landmarks`. Tracked: `faceTexture` (its face part) and `face` shaders, `background` shaders, events, pair contacts, bindings, script `pose`, `blendshapes`, `trackedLandmarks`. |

Choices to check:

- **The drawn landmarks are not re-derived from the drawn mesh with `writeFaceMesh`.** That function rescales depth
  from the landmarks themselves (the basis depth), so a moved nose would change the depth of the whole face. The
  occluder therefore takes the drawn vertices directly, and the landmarks (2D masks, scripts) are the drawn mesh
  projected back.
- **The iris mapping** follows MediaPipe's (`FACEMESH_RIGHT_IRIS` 469–472 with `FACEMESH_RIGHT_EYE`); no other part of
  the engine used the irises before. The synthetic faces of the tests put them elsewhere, which does not matter: the
  test checks the move, not the place.
- **An anchor a plugin adds** (no landmarks on the face mesh) is not moved, and a `morph` placed on one warns at load
  and adds nothing there.

## What PR 4 adds: the plugin hook and `@ouaf/caricature`

| Part | Where | What |
|---|---|---|
| Hook | `engine/layer-type.ts`, `engine/morph-host.ts` | `MorphLayer.displace(face, out)` is published: the engine applies `faces`, `visible` and `opacity` of the declaration to every morph (`hostMorph`), a plugin writes its move only. `LayerTypeDef.face` (`@ouaf/spec`) tells the validator a layer type reads the tracked face. |
| State | `engine/layer-type.ts`, `engine/engine.ts` | `reset?()` on every layer instance (amendment A3), called on a new source and a new run of a file source (seek back, loop). |
| Observer | `engine/plugin.ts`, `engine/tracking.ts` | `registerTrackingObserver(observer)` replaces `registerLandmarkModifier`: it sees each tracking result, read only. A plugin that changes the face is a face morph. |
| Public API | `@ouaf/core` | `CANONICAL_MESH`, `FACE_MESH_VERTICES` (what `MorphFace.local` is read against), `compileNumberBinding` and `NumberBinding`, so a face morph plugin needs no internal module. |
| Plugin | `packages/caricature` | `@ouaf/caricature`: the `caricature` layer type (`amount`, -1 to 2). `@ouaf/caricature/vocabulary` alone for tools. Installed in the playground, the bench, `ouaf preview`; `ouaf validate` knows its vocabulary (`cli/src/registry.ts`). Fixture `morph-caricature`. |

The caricature exaggerates a **running mean** of the deviation (decided on #50 before this PR), not the deviation of
each frame (finding 1 below): per face id, over media time, a time constant of 2 s, each frame weighted by its
duration (at most 0.1 s) and by how neutral the face is: `max(0.05, (1 − max expression blendshape / 0.6)²)`, gaze
excluded, times a ramp from a 20° to a 45° turn. The floor of 0.05 is there because real footage may have no neutral
frame: `pesquet-talk` smiles (0.93) and squints (0.82) throughout, at about 40° of turn, and without it nothing was
ever learnt. The first frames count fully (a cumulative mean until 2 s of weight), and the
caricature applies from the first frame that taught something: a 1 s fade-in was tried and dropped, because a photo
(one frame) or `ouaf preview` on an image (10 frames) then showed 3 % to 33 % of the caricature. The mean is kept in
the person's frame, so mirroring does not change it.

The move fades out towards the outline of the face (`FEATURE_WEIGHTS`: 1 inside 0.55 of an ellipse around the
canonical face, 0 from 0.9). Without it, `ouaf preview` on `elder-smile` at `amount` 1 stretched the hair above the
forehead and the collar below the chin into streaks (the skirt of finding 3): the tracker guesses the outline, and a
person's face shape differs from the canonical one most there. With it, the same face changes on 12 % of the pixels
instead of 38 %, and nothing around the face moves.

Choices to check:

- **A morph whose `opacity` is 0, or that is hidden, is not asked for its move**, so the caricature learns nothing
  while hidden; at `amount` 0 it still learns (the face is known when the amount goes up).
- **The tools know the official plugins**: `ouaf validate` and `ouaf preview` include `@ouaf/caricature`, and the
  `filters/` fixtures test validates with its vocabulary. A third-party plugin's types stay unchecked.
- **No `anchor` region on the caricature** (the throwaway layer had one): the whole face is exaggerated. A region can
  come later without breaking filters.

## Choices made while building, and why

### The skirt is around the silhouette on screen (A1)

The proposal put a ring around the face oval, in the face plane. Turned, the silhouette of a face is made of inner
vertices (nose ridge, lips, brow) and that ring is seen edge-on, so a nose pulled in left the original nose visible.
The geometry now takes the **convex hull of the tracked mesh on screen** (about 35 vertices from the front, 23 in
profile), puts the ring around it, and fills the hull with a fan before the mesh is drawn. `morph-shrink` on
`pesquet-closeup` (a profile): no second nose; the pixels of the real nose outside the tracked mesh are compressed with
the surroundings.

The ring is placed around the silhouette **half-way between its tracked and its drawn place**, at a width of
`max(0.5 face unit, 1.5 × the largest move of a silhouette vertex on screen)`. The first version (ring around the
tracked silhouette, width from the outward move only) folded the skirt when the whole face slid sideways; the unit
tests found it.

Known limit: two neighbours on the silhouette that are at different depths can swap places under a large move towards
or away from the camera (the mesh itself folds there). The skirt then overlaps itself on a sliver: under 0.2 % of its
area in the unit tests, on fields at the 1-unit limit.

### Texture coordinates are projective, and divided on the CPU (A2)

Each vertex carries where it is drawn and, as a homogeneous coordinate, where its image is; the fragment shader
divides. A triangle that does not move then samples its own pixels, inside too.

First written with clip-space positions divided by the GPU, a near-zero morph still changed sharp edges by 3 to 5
levels: interpolating coordinates of the size of the depth loses a few hundredths of a pixel. The positions are now
divided in `geometry.ts` (drawn: normalized device coordinates with w = 1; source: x, y times the ratio of the tracked
depth to the drawn one, and that ratio as w). The mathematics is the same, and for a triangle that does not move the
ratio is exactly 1.

What remains, measured on `pesquet-closeup` (640 × 1139, a profile) with a field of 10⁻⁷: 938 pixels differ by 1 level
and 56 by 2, out of 729,000, all along the silhouette, where triangles are seen edge-on. Nothing elsewhere. The
browser test allows 4 levels.

### One factor per face for the limit (A6)

The summed field is scaled so that its largest vertex is at 1 face unit, instead of clamping each vertex: no crease.

### `displace` writes into its own buffer; the opacity goes through an array (A5)

The engine zeroes a buffer per layer and face, multiplies by the opacity the layer writes into `opacity[0]`, drops
non-finite components and adds. The opacity is not the function's return value: V8 boxes a fraction returned from, or
passed to, a call it does not inline (16 bytes per layer, face and frame, found by the allocation test), the reason
bindings write into arrays too. `MorphFace.local` is computed the first time a layer reads it, so there is no
`usesLocal` flag.

## Measurements

**Main thread**, this desktop (Node 24, x86-64), per face and frame, two region morphs summed, limit, drawn positions
and geometry: **0.05 ms** (0.04 in profile). Most of it is the hull (gift wrapping over the vertices left by an
Akl–Toussaint filter; 0.10 ms without the filter). Nothing is allocated per frame (`face-morph.test.ts`).

**Frame time**, `/bench.html`, headless Chromium with **software WebGL** (SwiftShader), 150 frames after 40 of warm-up.
These numbers order the cases; they say nothing about a phone's GPU.

| Case | Clip | Mean ms | p95 ms |
|---|---|---|---|
| tracking only | pesquet-talk | 66.7 | 76.8 |
| face-paint (a `faceTexture`) | pesquet-closeup | 87.3 | 101.6 |
| morph: snout | pesquet-closeup | 79.1 | 95.4 |
| morph: snout + fur | pesquet-closeup | 86.6 | 101.5 |

In software, the morph pass costs about what a `faceTexture` pass does (one full-screen copy plus a face mesh).

**Redmi Note 11S** (Chrome 158, on mains, 88–90 % battery, 29–31 °C; 2026-12-04, `main` at `375dfb3`),
`/bench.html`, 150 frames after 40 of warm-up, two series in opposite orders. Each frame waits for the tracker, so
tracking dominates and the noise between series is about ±8 ms:

| Case | Clip | Mean / p95 ms, series 1 | Series 2 |
|---|---|---|---|
| no filter | pesquet-talk | 34.0 / 40.4 | |
| tracking only | pesquet-talk | 131.4 / 158.2 | 140.4 / 163.5 |
| face-paint | pesquet-closeup | 136.3 / 157.7 | 132.2 / 158.6 |
| morph: snout | pesquet-closeup | 127.2 / 149.8 | 139.9 / 166.7 |
| morph: snout + fur | pesquet-closeup | 142.1 / 158.0 | 148.1 / 162.7 |

The snout alone does not stand out from tracking only; snout + fur is the slowest case of both series, 6 and 16 ms
above face-paint.

**Live** on the Redmi's front camera, `morph-snout-fur`, 60 s: once the tracker's backend is measured (the first
~15 s, during which the resolution governor went down to ×0.7 once), render scale **×1.0** (720 × 1280), **0 %**
missed frames, tracking **19–20 Hz**, 30 frames per second, 3.3 ms of main-thread time per frame (p50). The gate
(render scale ≥ 0.85 with tracking ≥ 14 Hz) is passed.

**Not measured**: a desktop GPU.

## Findings that change the plan

1. **The metric shape of a face is not exact (A7).** On a synthetic canonical face, the tracked vertices brought back
   to the head frame differ from the canonical mesh by up to 0.075 face unit (5 mm), 0.03 to 0.06 on most poses:
   the metric landmarks are an approximation (relative depth, weak perspective). A caricature multiplies that by its
   amount, and it changes with the pose. `playground:caricature` runs and can be looked at; the plugin needs at least
   a deviation filtered over time, which the contract of amendment A3 allows. To judge on real faces before PR 4.
2. **`scale` on the live face costs nothing more** (the `local` vertices are 468 × 9 multiply-adds, once per face).
   `playground:morph` has both (`scaleOn`). **Decided** (maintainer, 2026-12-04, after the format PR first specified
   the live face): the format scales the **neutral face**, like the weights; there is no `scaleOn` property. The
   live face was chosen so that enlarged eyes still close, as amendment A4 feared they would not. Compared on
   `test-media/faces/selfie-bali.mp4` with the eyes (× 1.6) and the mouth (× 1.5) enlarged, eyes open (0.5 s) and
   during the blink (1.5 s): on the neutral face the closed eye stays a closed line, slightly thicker; on the live
   face the result is close, with a more visible ring at the edge of the region, and the landmark noise is
   multiplied by `scale` − 1. The neutral field is the same for every person and frame, which is simpler to specify
   and to test. A caricature, which does need the tracked face, is not a `scale`: it is the plugin's layer type
   (PR 4), which reads `MorphFace.local`.
3. **The skirt deforms what is near the face**: with the rounder head of `morph-snout`, a logo next to the head is
   stretched (`pesquet-talk`). Expected of a moved outline, as with a 2D warp, but it is the visible price of
   question 4 of the proposal.

## Decided before the format PR (2026-12-04)

- The maintainer's visual gate (amendment A8) passed on the playground:
  `/engine.html?source=pesquet-closeup&filter=/filters/fixtures/morph-snout/` (add `&mesh` for the wireframe), and
  `pesquet-talk`, `pesquet-turn`. The clips of `test-media/faces/` add what these lack (open them with the source
  picker's video file entry): `selfie-bali.mp4` has a blink at 1.5 s and a three-quarter view, `selfie-lowres.mp4` a
  frontal face with the mouth open, at 352 × 640. A sharp frontal clip is still missing from the set.
- The Redmi measurements above.
- `scale` reads the neutral face (amendment A4, finding 2): first specified on the live face, changed the same day.
- Scripts get the tracked landmarks as `face.trackedLandmarks` (amendment A9), next to `face.landmarks`, the drawn
  face.

## Still open

- Determinism is checked with `ouaf preview` (two runs of `morph-snout-nose` on `talk` and `three-quarter`, the same
  pixels), not with two `engine.export` runs of a clip; no reference screenshot of a morph is committed yet (the dog
  filter's demo will have one). The proposal also named `faces/profile.jpg`: the tracker finds no face on it
  (`faces: 0` in `test-media/faces/all.json`), so the profile case stays on `pesquet-closeup` in the browser tests.
- A head occluder behind a rounder head (ears with `occlusion: "head"`) is checked in Node only (the occluder gets
  the drawn mesh); the dog filter will show it.
