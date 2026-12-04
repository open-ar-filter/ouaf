# Face morphs: moving the face mesh and redrawing the image on it (#50)

Status: **pipeline in the engine, behind playground-only layer types** (2026-12-04, PR 1 of #50). Not in the format
yet. Measured on a desktop in software rendering only; the **Redmi Note 11S measurements and the maintainer's visual
review are still to do**, and they gate the format PR.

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
| Playground | `apps/playground/src/engine/test-plugin.ts` | `playground:morph` (the proposed vocabulary, plus `scaleOn`), `playground:caricature` (throwaway), `/engine.html?…&mesh` (wireframe). |
| Fixtures | `filters/fixtures/morph-*` | `morph-snout`, `morph-snout-fur`, `morph-shrink` (inward), `morph-caricature`; bench cases `morph: snout` and `morph: snout + fur`. |

Not built here, as planned: the format (PR 2), anchors, occluder, masks and script data on the drawn face (PR 3), the
plugin package and the replacement of `registerLandmarkModifier` (PR 4). In this version **only the image moves**: a
sticker on `noseTip` stays on the tracked nose.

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

**Not measured**: a desktop GPU, and the Redmi Note 11S (`/bench.html` on the cases above against `face-paint` and
`tracking only`; then 60 s on the camera with `morph-snout-fur`: `renderScale`, `missedFrames`, tracking rate). The
gate stays: render scale ≥ 0.85 with tracking ≥ 14 Hz.

## Findings that change the plan

1. **The metric shape of a face is not exact (A7).** On a synthetic canonical face, the tracked vertices brought back
   to the head frame differ from the canonical mesh by up to 0.075 face unit (5 mm), 0.03 to 0.06 on most poses:
   the metric landmarks are an approximation (relative depth, weak perspective). A caricature multiplies that by its
   amount, and it changes with the pose. `playground:caricature` runs and can be looked at; the plugin needs at least
   a deviation filtered over time, which the contract of amendment A3 allows. To judge on real faces before PR 4.
2. **`scale` on the live face costs nothing more** (the `local` vertices are 468 × 9 multiply-adds, once per face).
   `playground:morph` has both (`scaleOn`); the choice of amendment A4 is now a visual one, on a clip with a blink
   and an open mouth.
3. **The skirt deforms what is near the face**: with the rounder head of `morph-snout`, a logo next to the head is
   stretched (`pesquet-talk`). Expected of a moved outline, as with a 2D warp, but it is the visible price of
   question 4 of the proposal.

## Still open, before the format PR

- The maintainer's visual gate (amendment A8): does the snout read as one, front, three-quarter and profile?
  `/engine.html?source=pesquet-closeup&filter=/filters/fixtures/morph-snout/` (add `&mesh` for the wireframe), and
  `pesquet-talk`, `pesquet-turn`. The clips of `test-media/faces/` add what these lack (open them with the source
  picker's video file entry): `selfie-bali.mp4` has a blink at 1.5 s and a three-quarter view, `selfie-lowres.mp4` a
  frontal face with the mouth open, at 352 × 640. `webcam-ladakhi.mp4` (a small face) and `backlit.mp4` (a
  silhouette) track but show little of a morph. A sharp frontal clip is still missing from the set.
- The Redmi measurements above.
- `ouaf preview` of a morph fixture on `faces/three-quarter.jpg`, a two-export determinism test, and reference
  screenshots: they come with the `morph` layer of the format (PR 3), since the fixtures use a playground plugin.
  The proposal also named `faces/profile.jpg`: the tracker finds no face on it (`faces: 0` in
  `test-media/faces/all.json`), so the profile case stays on `pesquet-closeup`.
