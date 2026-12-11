# Authoring Ouaf filters

How to write a filter for Ouaf (Open Universal AR Filter), for people and for AI agents. It covers everything an
author needs, from a text above the head to a scripted mini-game; the details live in the
[format specification](docs/spec/ouaf-v1.md) (linked as §n below) and the
[JSON Schema](docs/spec/ouaf-v1.schema.json). If this guide and the spec disagree, the spec wins; if the spec and the
schema disagree on structure, the schema wins.

The format is a draft (`1.0.0-draft.5`: its open items may change defaults and limits, not the structure of a
manifest) and the tools are not published yet: today you write filters in a clone of this repository. Every complete
example below is checked by the unit tests (`packages/cli/test/authoring-guide.test.ts`).
Section 14 lists what is specified but not available yet; this guide only promises what works today.

**Contents**: 1 Quick start · 2 Package layout · 3 Manifest · 4 Anchors · 5 Layers · 6 Assets · 7 Params and presets ·
8 Bindings · 9 Events · 10 Scripts · 11 Shaders · 12 Limits · 13 Privacy and security · 14 Not available yet ·
15 Complete examples · 16 Validation errors · 17 Working with an AI agent

## 1. Quick start

```sh
git clone https://github.com/open-ar-filter/ouaf.git && cd ouaf
npm ci
npm run fetch-models   # face tracking model, needed to preview face filters
```

Create `filters/hello/manifest.json`:

```json ouaf=hello/manifest.json
{
  "ouaf": "1",
  "id": "hello",
  "name": "Hello",
  "version": "1.0.0",
  "license": "CC0-1.0",
  "requires": { "face": true },
  "layers": [
    { "type": "text", "text": "Hello 👋", "anchor": "forehead", "offset": [0, 0.8, 0], "size": 0.5, "orient": "screen" }
  ]
}
```

Check it, then preview it:

```sh
npx ouaf validate filters/hello        # exit 0: valid; 1: errors (listed with a fix); 2: usage error
npx ouaf preview filters/hello         # screenshots on reference faces: ouaf-preview/<reference>.png
npm run dev                            # https://localhost:5173 (self-signed certificate: accept it)
```

`ouaf preview` renders the filter in headless Chromium on reference faces (photos and frames of the test clips) and
writes one screenshot per reference (section 17); it needs Playwright's Chromium once: `npx playwright install chromium`. To see it
live, open `https://localhost:5173/engine.html?filter=/filters/hello/&source=pesquet-talk&autostart`: the engine page
plays a [test clip](test-media/README.md) (`source=<clip>`, `autostart` starts it) with your filter on top. Without
`source`, click **Start** to use the camera. The **Source** picker above Start switches to another clip, the front or
rear camera, or a video file of your own (read in the page, not uploaded), live once started. Other query parameters: `filter` can be repeated to stack filters,
`maxFaces=<1–16>` (default 1), `seed=<n>` fixes random choices. The **Stack** panel under the video adds filters (its
menu lists the demos and the folders of `filters/`), orders, turns off and removes them, and keeps the stack in the
URL; the parameters (section 7) of the filter selected there appear as controls. Warnings show on the filter's row,
errors under the video. A filter under `filters/` reloads by itself when you save one of
its files: the clip keeps playing, the values you set on the page are kept, the script restarts; a version with
errors shows its report above the video and the previous one stays on screen.

## 2. Package layout

A filter is a folder; `ouaf pack` turns it into a `.ouaf` package (a zip) for distribution (§3).

| Form | Folder content | Check | Preview |
|---|---|---|---|
| **Manifest folder** (no code) | `manifest.json`, optional `assets/` | `npx ouaf validate <folder>` | the folder itself |
| **Source folder** (with a script) | `filter.ts` or `filter.js`, optional `assets/` | `npx ouaf pack <folder> -o <file.ouaf>` (packs and validates) | the folder itself (`npm run dev` packs it, below) |
| **Package** | `<id>.ouaf`: `manifest.json`, `script.js`, `assets/` | `npx ouaf validate <file.ouaf>` | `?filter=/filters/<id>.ouaf`, or open / drop the file on the page |

- Asset files live under `assets/`; paths are relative, use `/`, never `..`, and are case-sensitive; no symbolic
  links (§3).
- `ouaf pack` bundles `filter.ts` (TypeScript is fine; files of the folder and npm packages are bundled, nothing
  outside the folder: no `../`, absolute path or link that points outside), runs it once to read its default
  export, writes `manifest.json` from the data and `script.js` from the functions, then zips and validates the result. Nothing is written when there are errors. Other files of the folder (README…) are left out.
- `ouaf validate` on a source folder fails with `missing-manifest`: pack it instead.
- The dev server (`npm run dev`) packs a source folder under `filters/` in memory, as `ouaf pack` does, each time
  one of its files changes: open `/engine.html?filter=/filters/my-filter/&source=pesquet-talk&autostart` and save.
  A `.ouaf` from anywhere else can be opened with the page's **Open .ouaf** button or dropped on the page (it is
  read locally). `npx ouaf preview <folder>` packs it in memory and renders it, nothing to serve (section 17).
- A manifest folder may also hold a hand-written `script.js` (a self-contained ES module, as in
  `filters/fixtures/canvas-screen/`), but then you write the manifest's `script` section yourself (§12.2): prefer
  `filter.ts`.
- `--json` (every command) prints a machine-readable report; `--strict` fails on warnings too.

## 3. Manifest

| Field | Req. | Notes |
|---|---|---|
| `ouaf` | ✔ | `"1"`. In `filter.ts`, leave it out: `ouaf pack` adds it. |
| `id` | ✔ | `[a-z0-9-]`, starts with a letter or digit, 64 characters max. |
| `name` | ✔ | Text or translations: `"Pirate"` or `{ "en": "Pirate", "fr": "Pirate" }`. Same form for `description`. |
| `version` | ✔ | Semver, e.g. `"1.0.0"`. |
| `license` | ✔ | SPDX id or expression, e.g. `"CC0-1.0"`, `"MIT"`, `"CC-BY-4.0 AND MIT"`. |
| `requires` | ✔ | `{ "face": true }` when anything uses the face (anchor, binding, event, script data); `{}` otherwise. `blendshapes: true` only if the filter is useless without them (§4.1, §16.2). `plugins: ["name@^1"]` for plugin vocabulary. |
| `layers` | ✔ | Up to 64, in order (section 5). |
| `author`, `credits`, `thumbnail`, `tags` | | `credits`: `[{ "what", "author", "license", "source"? }]` for third-party assets; `thumbnail`: an `assets/…` path; `tags`: `[a-z0-9-]`, 16 max. |
| `params`, `presets` | | Section 7. |
| `assets` | | Section 6. |
| `events` | | Tuning of expression events (section 9). |
| `engine` | | Compatible engine range, default `"^1"`. |
| `script` | | Written by `ouaf pack`. In `filter.ts`, write only `script: { uses: [...] }` (section 10). |
| `$schema` | | Optional, for editors, e.g. `"../../docs/spec/ouaf-v1.schema.json"` from `filters/<id>/`. |

**Unknown properties are errors** everywhere (typos are caught, with a "did you mean"). Units: angles in degrees,
durations in milliseconds, times in seconds, colors `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`.

## 4. Anchors and coordinates

**Face anchor frame** (§5.1): origin at the anchor, **1 unit = the distance between the eye centres** (≈ 6.3 cm),
**+x right, +y up, +z towards the camera, as seen on screen**; it turns with the head. Mirroring is handled by the
engine. "Left/right" in anchor names are the person's side (their left eye is on the left of a mirrored view).

| Anchor | Where | Follows |
|---|---|---|
| `head` (default) | centre of the head (about 1.5 units behind the eyes) | rigid |
| `forehead`, `eyes`, `leftEye`, `rightEye`, `noseBridge`, `noseTip` | top of the forehead, between the eyes, eye centres, nose | rigid |
| `mouth`, `upperLip`, `lowerLip`, `chin` | mouth centre, lips, bottom of the chin | expression |
| `leftCheek`, `rightCheek`, `leftTemple`, `rightTemple` | cheekbones, temples | rigid |
| `screen` | the screen: origin at the centre, +y up, **1 unit = screen height** (y from -0.5 to 0.5) | — |

- A **rigid** anchor follows the head pose only (steady while talking); an **expression** anchor follows the live
  landmarks (a beard on `chin` follows the jaw). Override per layer with `follow: "rigid" | "expression" | "auto"`.
- `orient: "face"` (default) turns the layer with the head; `orient: "screen"` keeps it facing the screen (readable
  text).
- `faces`: `"all"` (default, one instance per face), `"first"`, `"largest"`, or a maximum count (1–16). The host
  sets how many faces are tracked (`maxFaces`, default 1 in the reference engine): a filter cannot ask for more. For
  a filter meant for several people, say so in its `description`, and test it with two faces (the `two-faces`
  reference of `ouaf preview`, or `maxFaces=2` on the engine page).
- Under a `morph` (section 5), anchors follow the face **as drawn**: a sticker on `noseTip` sits on the tip of a
  pushed-out snout. They are only moved, not turned or scaled; `head` never moves. Pose, size, blendshapes and
  events stay those of the person's real face (§5.5).
- `offset` `[x, y, z]` is in anchor units (screen heights with `screen`); `rotation` `[x, y, z]` in degrees, applied
  z, then y, then x, around the layer's own point (anchor + offset); `scale` a number or `[x, y, z]`. Layers have no
  parent: an object made of several layers (a hat from a cone and rings) needs each part's offset computed, for
  example by a helper in `filter.ts`.

## 5. Layers

Layers are drawn in fixed stages, whatever their order in the list (§7):
`background → video → face → warp → objects → color → overlay`. Within a stage, list order applies; objects (`text`,
`sticker`, `model`, `canvas`) are depth-sorted, except objects of the same face on the same anchor: those are drawn
by their `offset` z (higher in front, whatever the head's rotation), then list order. A text over a bubble on the
same anchor only needs a small z gap (`[0.2, 1, 0.01]` over `[0, 1, 0]`). Face textures are painted on the face
before the morphs and the warps; the morphs of the whole stack are summed and drawn first in the `warp` stage, then
the warps deform everything drawn before them; color layers and post shaders are chained.

**Every layer**: `type` (required), `id` (unique; needed to drive it from a script), `visible` (bindable),
`opacity` 0–1 (bindable). Hiding a layer does not pause its animations (§6.1).

**Anchored layers** (`text`, `sticker`, `model`, `canvas`) also take `anchor`, `offset`, `rotation`, `scale`,
`orient`, `follow`, `faces` (section 4), `overlay: true` (drawn last, above the color grading: UI, score) and
`excludeFromCapture: true` (with `overlay`: left out of photos, videos and streams).

`scale` (bindable, default 1) multiplies the layer's size: a number scales it uniformly, `[x, y, z]` per axis of the
layer (`[1, 1.4, 1]` stretches it vertically). It is a visual transform of what is drawn: a text is not laid out
again (its wrapping stays), so `scale` is the cheap way to animate a "pop". The engine draws a text at a resolution
that follows its size on screen (`size`, the face's distance, the screen size): a large `size` stays sharp, and so
does a lasting `scale` once it stops changing; while it animates, the text is not redrawn (it may look a little soft
at the peak of a large pop).

Bindable properties accept a fixed value, `{ "param": … }` or `{ "bind": … }` (section 8). The asset properties
`src` (sticker, model, faceTexture), `font` and `lut` accept an asset or a `{ "param": … }` binding (section 7). The schema gives
every bound and default; the main ones are below.

### `text`

`text` (required, bindable, 500 characters, emoji allowed), `size` (font size in anchor units, default 0.3,
bindable), `font` (default `builtin:font/sans-bold`, a font asset, or a param: section 7), `color` (default `#ffffff`, bindable),
`outline: { width, color }` (width relative to the font size, ≤ 0.5), `shadow: { color, blur?, offset? }`, `align`
(`left`, `center`, `right`), `maxWidth` (wraps lines, anchor units), `lineHeight` (multiple of `size`, default 1.2).
The anchor is on the alignment edge, at the vertical middle of the block: each wrapped line grows the block up and
down. `\n` starts a new line; a word wider than `maxWidth` breaks between characters. Emoji use the platform's emoji
font.

```json ouaf=layer
{ "id": "score", "type": "text", "text": "SCORE 0", "anchor": "screen", "offset": [0, 0.42, 0], "size": 0.06,
  "font": "builtin:font/mono", "color": "#ffe000", "outline": { "width": 0.1, "color": "#000000" }, "overlay": true }
```

### `sticker`

`src` (required: an image, spritesheet or video asset, `{ "pick": [...], "by": "face" | "random" }`, or a param:
section 7), `size`
(height in anchor units, default 1, width from the aspect ratio, bindable), `blend` (`normal`, `add`, `multiply`,
`screen`), `loop` (default true), `autoplay` (default true), `rate` (playback rate 0–4, bindable).
Animations start when the filter is activated and when the first face appears. `{ pick }` gives each face one asset
of the list, kept while the face is tracked: `by: "face"` (default) cycles through the list in order of appearance,
`by: "random"` draws one (§10.1).

```json ouaf=layer
{ "type": "sticker", "src": { "pick": ["assets/cat.png", "assets/dog.png"], "by": "random" },
  "anchor": "forehead", "offset": [0, 0.5, 0], "size": 1.2, "orient": "screen" }
```

### `model`

`src` (required: a glTF/GLB asset, `{ pick }`, a generated shape, or a param: section 7), `scale`, `fit: { width?, height? }` (rescales
the bounding box to this size in anchor units), `animation` (glTF clip played from activation), `loop` (default
true), `occlusion: "head"` (parts behind the head are hidden: hats, glasses temples; the head is the tracked face,
closed by the back of an average head, and what is less than about 1.3 cm under the face surface stays visible, so
a temple modelled as wide as the head near the ear, x ≈ ±1.2 face units, shows up to the ear; the average head
covers the crown, not big hair: a hat sunk slightly into the head, its base behind the forehead, hides its own
underside). 1 glTF unit = 1 face unit.
Shapes need no file: `{ "shape": "box" | "sphere" | "torus" | "ring" | "cone" | "cylinder" | "plane", "color"?,
"metalness"?, "roughness"?, "emissive"?, "thickness"? }`, all of size 1 centred on the anchor (`torus`, `ring` and
`plane` in the xy plane, facing the camera; `cone` and `cylinder` along y; `thickness` for `torus` and `ring`).

```json ouaf=layer
{ "id": "hat", "type": "model", "src": "assets/hat.glb", "anchor": "forehead", "offset": [0, 0.4, -0.5],
  "fit": { "width": 2.6 }, "occlusion": "head", "animation": "idle" }
```

### `faceTexture`

An image painted on the face (makeup, face paint, a mask), which follows its expressions: paint it over the **UV
template**, [`docs/spec/face-uv-template.svg`](docs/spec/face-uv-template.svg) (layers to hide while painting) or its
1024 × 1024 PNG. The image may have any size: it is stretched to the template's square, so paint on a square
canvas to keep its proportions. The template shows the face
from the front, the person's right on the left. Transparent pixels leave the face as it is; the eyes and the inside
of the mouth (red on the template) are never painted, so the eyes and teeth show through. `src` (required: an
image, spritesheet or video asset, `{ pick }`, a canvas (below), or a param: section 7), `blend` (`normal`, `add`, `multiply`,
`screen`; `multiply` keeps the skin's shading under makeup), `faces`, `loop`, `autoplay`, `rate` as for a sticker.
Not anchored (no `anchor`, `offset`, `size`); needs `requires.face`. Drawn under the warps (a bulge also deforms
the makeup) and under every object.

```json ouaf=layer
{ "type": "faceTexture", "src": "assets/makeup.png", "blend": "multiply", "opacity": 0.8 }
```

**The whole head** (fur, a hood, a mask that goes round, painted hair): add `head`, a second image painted on the
head beyond the face, from the top of the forehead, the temples and the jaw to the back of the head. Paint it over
the **head UV template**, [`docs/spec/head-uv-template.svg`](docs/spec/head-uv-template.svg) (or its PNG): the head
seen from the front and opened flat around the face. The hole in the middle is the face (what `src` paints, at 0.4
of the size of the face template); the top of the head is above it, the ears on its sides, and the outer circle is
the back of the head. What is inside the dashed line is seen from the front, the rest when the head turns. Leave
the orange area transparent (under the jaw, in front of the neck), and give both images the same colours along the
contour of the face, where they meet. `head` takes the forms of `src` and shares the layer's `blend`, `opacity`,
`visible`, `faces` and playback. The head is an average one that follows the contour of the face, its expressions
and the morphs: big hair and ears stand out around it, as under a hood, and a `model` with `"occlusion": "head"` sits
on it. It is drawn after the morphs, so it also covers what a face-stage shader drew there.

```json ouaf=layer
{ "type": "faceTexture", "src": "assets/fur-face.png", "head": "assets/fur-head.png" }
```

**Painted by the script**: `"src": { "canvas": "<id>" }` (or `"head"`) paints the image the script draws in that `canvas` layer,
from its first draw, and follows its redraws (face paint that spreads, a pattern that changes with an event). Draw on
the canvas as on the template, stretched to its square; give the canvas `"display": false` so it is not also shown
at its anchor. The demo `filters/face-paint` does both: a face paint chosen by a parameter, and sparkles drawn by
its script.

```json ouaf=part
{
  "layers": [
    { "id": "paint", "type": "canvas", "width": 256, "height": 256, "fps": 10, "display": false },
    { "type": "faceTexture", "src": { "canvas": "paint" }, "blend": "multiply" }
  ],
  "script": { "entry": "script.js", "draw": ["paint"] }
}
```

### `morph`

Changes the **shape** of the face in 3D (a longer nose, a snout, a rounder head, bigger eyes): the face mesh moves
and the image is redrawn on it, so the change holds when the head turns, and objects on the face follow it. A
region is placed on each `anchor` (one face anchor or a list of up to 8, default `head`; not `screen`):

| Property | Default | |
|---|---|---|
| `center` | `[0, 0, 0]` | centre of the region relative to the anchor, face units, anchor frame (-2 to 2), bindable |
| `radius` | `1` | size of the region in face units (above 0, up to 3), or `[x, y, z]` for an ellipsoid, bindable; the move fades smoothly to none at the edge |
| `offset` | `[0, 0, 0]` | move at the centre, face units, anchor frame (+z towards the camera; -1 to 1 each), bindable |
| `scale` | `1` | scales the face around the centre (0.5 to 2), a number or `[x, y, z]`, bindable; the same change on every face and expression (an enlarged eye still blinks) |
| `faces` | `all` | as on other layers |

`opacity` fades the move (0: the real face, 1: the full morph): bind it to a param with a `transition` to animate a
transformation. The moves of every morph of the stack add up; the engine limits each face to 1 face unit of move.
The region's weights are taken on an average face, so it does not slide when the mouth opens. Needs
`requires.face`. Keep a sideways move (`offset` x, y) under about 0.65 × `radius`, or the image folds over itself
(`ouaf validate` warns, `morph-fold`); what surrounds the face (hair, neck, background) stretches to meet a moved
outline, and stretched parts blur (there is no relighting: paint shading in a `faceTexture` if needed). Try it with
`ouaf preview` on a frontal and a three-quarter reference (`--references test-media/faces/all.json --ref talk --ref
three-quarter`), and on the engine page with `&mesh` to see the moved mesh.

```json ouaf=layer
{ "type": "morph", "anchor": "noseTip", "center": [0, -0.3, 0], "radius": 1.1, "offset": [0, -0.05, 0.55], "scale": [1.3, 1, 1] }
```

A snout, a rounder head and bigger eyes, faded in by a parameter:

```json ouaf=part
{
  "params": { "dog": { "type": "number", "default": 1, "min": 0, "max": 1, "step": 0.05, "transition": 600, "label": "Dog" } },
  "layers": [
    { "type": "morph", "anchor": "noseTip", "center": [0, -0.3, 0], "radius": 1.1, "offset": [0, -0.05, 0.55], "scale": [1.3, 1, 1], "opacity": { "param": "dog" } },
    { "type": "morph", "anchor": "forehead", "radius": 1.8, "scale": [1.12, 1.1, 1.05], "opacity": { "param": "dog" } },
    { "type": "morph", "anchor": ["leftEye", "rightEye"], "radius": 0.45, "scale": 1.3, "opacity": { "param": "dog" } }
  ]
}
```

#### Caricature (the `caricature` plugin)

`caricature`, a layer type of the project's official `caricature` plugin, exaggerates what makes the face
recognisable: how it differs from an average face (a longer nose, a stronger chin, eyes set further apart). It learns
the person's face from its frames towards the camera, from the first one on (a photo is enough), neutral frames
counting far more than expressive ones, and keeps it up to date over about two seconds: expressions and tracking
noise are not exaggerated. The features (eyes, nose, mouth) move, the outline of the face does not. A face turned
more than 45° away teaches nothing (a face only seen in profile is left as it is). `amount` (-1 to 2, default 1, bindable): 1 doubles the difference, 0 leaves the face
as it is, -1 gives the average face. Also `faces`, `visible`, `opacity`, and it adds up with `morph` layers. Needs
`"requires": { "face": true, "plugins": ["caricature@^1"] }`; the host page must install the plugin (the playground
and `ouaf preview` do), and `ouaf validate` knows it.

```json ouaf=part
{
  "requires": { "face": true, "plugins": ["caricature@^1"] },
  "params": { "amount": { "type": "number", "default": 1, "min": -1, "max": 2, "step": 0.05, "label": "Caricature" } },
  "layers": [{ "type": "caricature", "amount": { "param": "amount" } }]
}
```

### `warp`

`kind` (required: `bulge`, `pinch`, `swirl`, `stretch`), `anchor` (required: one anchor or a list of up to 8),
`radius` (face units, default 0.5, bindable), `strength` (-1 to 1, default 0.3, negative inverts, bindable),
`direction` (`stretch` only, `[x, y]` in the anchor frame, default `[0, 1]`, bindable), `faces`. Not anchored
otherwise (no `offset`). `opacity` scales the strength.

```json ouaf=layer
{ "type": "warp", "kind": "stretch", "anchor": "chin", "radius": 1.2, "strength": 0.5, "direction": [0, -1] }
```

### `color`

`lut` (a `.cube` asset, `builtin:lut/…`, or a param: section 7), `intensity` (strength of the LUT only, default 1), `brightness`,
`contrast`, `saturation`, `temperature` (-1 to 1, default 0), `tint` (color multiplied in, its alpha is the
strength), `vignette`, `grain` (0 to 1), `region: "all" | "face"` (`face`: only the face ovals, needs
`requires.face`). All numbers and `tint` are bindable. Applied in that order on sRGB values (§6.3, Appendix E).

```json ouaf=layer
{ "type": "color", "lut": "builtin:lut/noir", "intensity": 0.8, "contrast": 0.2, "vignette": 0.5, "grain": 0.3 }
```

### `shader`

`src` (required: a `.frag` / `.glsl` file defining `vec4 effect(vec2 uv)`, section 11), `stage` (`post`: full
screen, default; `face`: the face mesh only, needs `requires.face`; `background`), `uniforms` (name → number,
boolean, `[x, y]`, `[x, y, z]` or color; each bindable; 32 max), `textures` (name → image or video asset, 4 max),
`anchors` (face anchors given to the shader, 16 max, needs `requires.face`). Example in section 15.

### `canvas`

A Canvas 2D image drawn by the script's `draw.<id>` function (section 10): `id` (required), `width`, `height`
(pixels, 16–2048, required), `size` (displayed height in anchor units, default 1, bindable), `fps` (maximum redraws
per second of media time, default 30; `0`: only the first time and after `invalidate()`), `display` (default `true`;
`false`: not shown by itself, only painted on the face by a `faceTexture`, see above). Keep it small and `fps`
low: each redraw is uploaded to the GPU, and a hidden canvas (`visible: false`) is still drawn at `fps`: for an
effect that shows now and then, use `fps: 0` and call `invalidate()` from a timer while it is shown. Text uses the
fonts declared in `assets` by their name (section 10). The width follows `width / height`; what falls outside the
screen is not shown. **Full screen**: with `anchor: "screen"`, `size: 1` is the screen height; make the canvas wider
than any screen you expect (2:1 covers phones and laptops) and draw in its visible middle, `frame.aspect × height`
pixels wide. Example in section 15.

## 6. Assets

Declare files once in `assets` and refer to them by name, or use an `assets/…` path or a `builtin:` resource
directly (§10.1). **Remote URLs (`http:`, `https:`, `data:`…) are forbidden.**

```json ouaf=part
{
  "assets": {
    "hat": "assets/hat.glb",
    "fire": { "src": "assets/fire.mp4", "alpha": "packed" },
    "walk": { "src": "assets/walk.png", "frames": { "cols": 4, "rows": 2, "count": 7, "fps": 12 } },
    "star": { "svg": "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><circle cx='5' cy='5' r='5' fill='#fc0'/></svg>" },
    "cool": { "emoji": "😎" },
    "grade": "assets/grade.cube"
  },
  "layers": [
    { "type": "sticker", "src": "fire", "anchor": "mouth", "size": 1 },
    { "type": "sticker", "src": "walk", "anchor": "screen", "size": 0.2 },
    { "type": "model", "src": "hat", "anchor": "forehead" },
    { "type": "sticker", "src": { "pick": ["star", "cool"] }, "anchor": "noseTip", "size": 0.5 },
    { "type": "color", "lut": "grade" }
  ]
}
```

| Kind | Formats | Notes |
|---|---|---|
| image | PNG, WebP, JPEG, AVIF, SVG, KTX2 (+ inline `svg`, `emoji`) | ≤ 4096 px per side. SVG is rendered as an image (no script, no external resource). KTX2 (smaller in GPU memory, good on mobile): a 2D sRGB texture in Basis Universal, ETC1S or UASTC (`basisu -ktx2 in.png`, `basisu -ktx2 -uastc in.png`), or uncompressed RGBA8 (no supercompression); for stickers only (not shader `textures`, not `f.asset()`). |
| spritesheet | an image + `frames: { cols, rows, count?, fps }` | Grid read left to right, top to bottom. |
| video | MP4 (H.264), WebM (VP9) | ≤ 1080p, 720p recommended; muted; at most 2 playing at once on phones. Transparency: `"alpha": "packed"` (color left half, mask right half), made with `npx ouaf pack-alpha <webm, ProRes 4444 or PNG folder> -o assets/x.mp4` (needs ffmpeg). |
| model | glTF 2.0 / GLB | Draco and meshopt compression supported. Export as GLB: a `.gltf` with external files (under `assets/`) is valid in the format, but the engine only loads models that embed their buffers and images (`ouaf validate` warns). Embedded textures: PNG, JPEG, WebP or AVIF, ≤ 4096 px per side, checked by `ouaf validate` as the engine does (KTX2 textures: valid in the format, not loaded yet, a warning). |
| lut | `.cube` | 1D or 3D: one `LUT_3D_SIZE` (2 to 256) or `LUT_1D_SIZE` (2 to 65536) line, then that many rows of three numbers. Optional `DOMAIN_MIN` / `DOMAIN_MAX` (three numbers each, the maximum above the minimum). |
| shader | `.frag`, `.glsl` | Section 11. |
| font | WOFF2, WOFF, TTF, OTF | For `text.font`, and by asset name in canvases (`ctx.font`, section 10). |

Data a script needs (word lists, levels, tables) is not an asset: import the JSON in `filter.ts`
(`import levels from './levels.json'`, the file next to `filter.ts`, not in `assets/`) and `ouaf pack` bundles it
into `script.js`. The `data` (`.json`) and `lottie` kinds are reserved: nothing reads them yet, and `ouaf validate`
reports such assets as unused.

The kind comes from the extension; set `kind` to override it. An entry can also be a built-in resource under a name
of your own, e.g. `"title": "builtin:font/rounded-bold"` for the text of a canvas. Built-in resources (§10.3), always
available:
fonts `builtin:font/sans`, `builtin:font/sans-bold` (default), `builtin:font/rounded-bold`, `builtin:font/serif`,
`builtin:font/mono`, `builtin:font/handwritten`; LUTs `builtin:lut/vintage`, `builtin:lut/noir`, `builtin:lut/warm`,
`builtin:lut/cool`, `builtin:lut/vivid`. Credit third-party assets in `credits`, with a license that allows
redistribution.

## 7. Params and presets

Parameters are settings the host or the user changes at run time; the engine shows them as controls in the
playground (§9). A layer uses one with a `{ "param": "name" }` binding; a script reads them (`f.params`) but cannot
change them.

```json ouaf=part
{
  "params": {
    "size": { "type": "number", "default": 1, "min": 0.5, "max": 2, "step": 0.1, "transition": 300,
      "label": { "en": "Size", "fr": "Taille" } },
    "glow": { "type": "boolean", "default": true, "label": "Glow" },
    "word": { "type": "string", "default": "WOW", "maxLength": 20, "label": "Word" },
    "ink": { "type": "color", "default": "#ff3366", "label": "Color", "visibleIf": { "glow": true } },
    "mood": { "type": "select", "default": "happy", "options": { "happy": "Happy", "sad": "Sad" } }
  },
  "presets": { "subtle": { "size": 0.7, "glow": false }, "loud": { "size": 1.8, "word": "WOOOW" } },
  "layers": [
    { "type": "text", "anchor": "forehead", "offset": [0, 0.8, 0], "text": { "param": "word" },
      "size": { "param": "size" }, "color": { "param": "ink" }, "visible": { "param": "glow" } },
    { "type": "text", "anchor": "chin", "offset": [0, -0.5, 0], "size": 0.3,
      "text": { "param": "mood" } }
  ]
}
```

- Types: `number` (`min`, `max`, `step`), `boolean`, `string` and `text` (`maxLength`), `color`, `select`
  (`options`: value → label, or `{ "from": "host" }` for a list the host supplies), `vec2`, `vec3`, `asset` (a file
  supplied at run time, below).
- Metadata: `label`, `description`, `group`, `visibleIf: { "<param>": value }`, `apply` (`live` default, or
  `reload`), `transition` (ms; numbers, colors and vectors animate to a new value).
- A parameter binding must fit the property: a number param for a number, a `color` for a color, `vec3` for
  `offset`; text properties accept `string`, `text`, `select` and `color` params. Preset values must be valid.
- A binding uses the whole value: a text made of a parameter and fixed words ("Happy birthday, {name}!") is set by a
  script, in `setup` (`f.params` already holds the values) and in `on.paramChange`, which fires only for later
  changes. In a script, values are numbers (`number`), booleans (`boolean`), strings (`string`, `text`, `select`,
  and `color` as written: `#rgb` to `#rrggbbaa`), arrays (`vec2`, `vec3`).

**Choosing an asset** (§8.1). The asset properties `src` (sticker, model), `font` (text) and `lut` (color) take a
param too: a `select` (or `string`) param with `map` from its values to the filter's own assets, or an `asset` param
whose file the host gives (a logo, a photo):

```json ouaf=part
{
  "params": {
    "crown": { "type": "select", "default": "gold", "options": { "gold": "Gold", "flowers": "Flowers" } },
    "logo": { "type": "asset", "accept": ["image/png", "image/svg+xml"], "maxSize": 500000, "optional": true, "label": "Logo" }
  },
  "assets": { "gold": { "emoji": "👑" }, "flowers": { "emoji": "🌸" } },
  "layers": [
    { "type": "sticker", "anchor": "forehead", "offset": [0, 0.6, 0], "orient": "screen",
      "src": { "param": "crown", "map": { "gold": "gold", "flowers": "flowers" } } },
    { "type": "sticker", "anchor": "screen", "offset": [0, -0.42, 0], "size": 0.08, "overlay": true, "src": { "param": "logo" } }
  ]
}
```

- `map` values are asset names, `assets/…` paths or `builtin:` resources of the kind the property shows (image,
  spritesheet or video; model; font; LUT); give every option of a `select` an entry. A value without one shows
  nothing: the sticker or model is hidden, the text uses the default font, the color layer applies no LUT. The same
  goes for an `asset` param without a file.
- `accept` lists what the property can show: `image/png`, `image/jpeg`, `image/webp`, `image/avif`, `image/svg+xml`
  for a sticker; `model/gltf-binary`, `model/gltf+json` for a model; `font/woff2`, `font/woff`, `font/ttf`, `font/otf`
  for a font; `text/x-cube` for a LUT. A host file is an image, not a spritesheet or a video.
- The engine checks the host's file like an asset of the package (§15): its content (not its name or declared type)
  must be an accepted format, then the usual limits apply (4096 px per side…). A refused file leaves the previous one
  in place; a valid one replaces it at the start of a frame, once loaded (never an empty frame).

## 8. Bindings

A bindable property can follow tracking data, evaluated by the engine every frame, outside the script, at no cost
(§8):

| Form | Meaning |
|---|---|
| `{ "param": "size" }` | value of a parameter |
| `{ "bind": "face.blendshapes.jawOpen" }` | the data itself |
| `{ "bind": "…", "range": [a, b], "to": [c, d] }` | clamped to `[a, b]`, mapped linearly to `[c, d]` (both or neither) |
| `{ "bind": "…", "map": { "…": … } }` | lookup table: data value → property value |
| `"default": value` | used when the data is missing (no face, blendshapes dropped, a value `map` does not list), as it is (not passed through `map` or `range`) |

Data paths: `time` (media time, s), `faces.count`, `face.index`, `face.size` (eye distance / screen height),
`face.pose.yaw`, `face.pose.pitch`, `face.pose.roll` (degrees), `face.blendshapes.<name>` (0–1, the 51 ARKit names
of Appendix B: `jawOpen`, `mouthSmileLeft`, `mouthSmileRight`, `eyeBlinkLeft`, `eyeBlinkRight`, `browInnerUp`,
`mouthPucker`, `cheekPuff`…). Values are per face: each instance of a layer reads its own face. A `face.*` binding
needs `requires.face`.

```json ouaf=layer
{ "type": "warp", "kind": "bulge", "anchor": ["leftEye", "rightEye"], "radius": 0.5,
  "strength": { "bind": "face.blendshapes.browInnerUp", "range": [0.1, 0.7], "to": [0, 0.6], "default": 0 } }
```

Tracking data are numbers. A number property takes them as they are or through `range` / `to`, a text shows them;
other types (booleans, colors, vectors) need `map`, whose keys are exact values, which suits `faces.count` and
`face.index`. Write numeric keys as JSON writes the number: `"1"` matches 1, but `"1.0"` or `"01"` never match
(`ouaf validate` warns about them). Anything richer (conditions, sums, state) belongs in a script.

```json ouaf=layer
{ "type": "text", "text": "★", "anchor": "forehead", "offset": [0, 0.7, 0], "size": 0.5,
  "color": { "bind": "face.index", "map": { "0": "#ff3060", "1": "#30a0ff" }, "default": "#ffffff" } }
```

## 9. Events

Expression events fire **once** at the start of a gesture, with hysteresis (§13). A script handles them with
`on.<event>` (section 10); a filter without a script cannot use them.

| Event | Trigger | Default threshold |
|---|---|---|
| `faceEnter`, `faceLeave` | a face appears / leaves (after ~0.5 s of grace) | — |
| `blink`, `wink` | both eyes / one eye (`side`: `left` or `right`) | 0.5 |
| `mouthOpen`, `mouthClose` | `jawOpen` crosses the threshold | 0.35 |
| `smile`, `smileEnd` | mean of `mouthSmileLeft/Right` | 0.5 |
| `eyebrowRaise` | `browInnerUp` | 0.5 |
| `kiss` | `mouthPucker` | 0.7 |
| `nod`, `shake` | head "yes" / "no" (0.5 ≈ 10° each way) | 0.5 |
| `pairContact`, `pairSeparate` | two face outlines touch on screen / move apart (`faces`: the two faces); threshold: the gap, in face units | 0 |
| `paramChange` | a parameter changed: `{ name, value, previous }` | — |
| `message:<name>` | message from the host page (`engine.send(name, data)`): `{ data }`, a copy, ≤ 64 KB; `name`: a letter, then letters, digits, `_`, `-` | — |

Tune them in the manifest: `"events": { "smile": { "threshold": 0.6, "minDurationMs": 150 } }` (`threshold` 0–1,
only for events that have one; `minDurationMs` 0–5000). Face events need `requires.face`. They keep working when the
engine drops blendshapes. Blinks and winks also use the shape of the eyelids, so a person whose `eyeBlink` score stays
low still blinks; keep the default blink threshold unless you have measured otherwise. Talking moves `jawOpen` up to
about 0.35 on the test clips: the default `mouthOpen` fires on a wide-open word; for a deliberate wide-open mouth,
use a threshold of 0.5 or more. Pair events need at least two faces (the engine's `maxFaces`); a threshold of `0.2`
fires slightly before the faces touch. Payloads carry no time: to time an effect, read `frame.time` in the next
`update` or `draw` (section 10), or use `f.after`.

## 10. Scripts

Logic goes in `filter.ts` (or `filter.js`): `export default defineFilter({ …manifest data, state, setup, update, on,
draw })`, with `import { defineFilter } from '@ouaf/spec'` (complete examples in section 15). Spatial work stays
native (anchors, bindings, animations); the script does the logic (count, change a text, start an animation).

`defineFilter` returns its argument; it types `f.layer()` (declared ids only), event payloads and `f.state`. The
only data that may hold functions is `setup`, `update`, `on.<event>` and `draw.<canvas id>`; everything else must
be plain JSON (no `Date`, `Map`, getters, `undefined` in lists). The top level of the file runs once at pack time
(within 2 s, without browser or Node APIs): keep work in the functions.

| Function | Called |
|---|---|
| `setup(f)` | once, when the filter is activated |
| `update(f, frame)` | every frame the script receives; avoid it when a binding is enough: a script without `update` gets a frame only for its events, timers and canvas draws, so it costs almost nothing per frame |
| `on.<event>(f, payload)` | for each event of section 9; face events get `{ face }` (`wink` also `side`), `paramChange` `{ name, value, previous }`, `message:<name>` `{ data }` |
| `draw.<id>(ctx, f, frame)` | canvas layers: first frame, then up to `fps` times per second, and after `.invalidate()`; `ctx` is an `OffscreenCanvasRenderingContext2D` of `width × height` px, cleared before each call; the `font` assets are its fonts by asset name (`ctx.font = '24px title'`) |

**The `f` API** (§12.4):

| | |
|---|---|
| `f.layer(id, face?)` | handle on a layer: every instance (faces that appear later included), or with `face` only that face's |
| `.set({ … })` | sets properties until set to `null` (back to the manifest value: fixed, picked or bound). Settable: the bindable properties: `visible`, `opacity`, `offset`, `rotation`, `size`, `scale`, `text`, `color`, sticker `rate`, warp `radius` / `strength` / `direction`, the color-layer numbers and `tint`, shader `uniforms: { name: value }` (one by one: `{ uniforms: { amount: null } }` restores only `amount`; a value keeps the uniform's type); and the asset properties `src` (sticker, model), `font`, `lut`, to the **name** of an asset declared in `assets` of the right kind (`{ src: 'crownGold' }`; not a path or `builtin:`), and model `animation` to a clip name |
| `.animate({ prop: target }, { duration, easing?, delay?, repeat? })` | tween numbers, vectors, colors from the current value; `{ prop: { keyframes: [a, b, …] } }` plays evenly spaced values; `repeat: -1` loops |
| `.play(name)` | model layers: start a glTF animation |
| `.invalidate()` | canvas layers: redraw |
| `f.state` | global state (plain data, starts as `state`); `face.state`: per face, reset when the face leaves |
| `f.params` | parameter values, read-only |
| `f.emit(name, data?)` | message to the host (`handle.on('filter:<name>')`): structured-cloneable, ≤ 64 KB, ≤ 60 per second |
| `f.random()` | seeded random in [0, 1): use it instead of `Math.random()` so runs are reproducible |
| `f.after(ms, fn)`, `f.every(ms, fn)` | timers in media time, `fn(f)`; return `{ cancel() }` |
| `f.asset(name)` | an image asset as an `ImageBitmap`, for `ctx.drawImage` (scripts that draw canvas layers only) |

Easings: `linear`, and `in`, `out`, `inOut` × `Quad`, `Cubic`, `Back`, `Elastic`, `Bounce` (e.g. `outBack`);
default `inOutQuad`.

**`frame`**: `time` (s), `dt` (s since the previous call), `aspect` (displayed width / height), `faces` (each with
`id`, stable while tracked, `index`, `state`) and, depending on `script: { uses: [...] }` (data minimization, §12.4,
§15.2):

| `uses` | Per face |
|---|---|
| `face.pose` (default) | `pose: { yaw, pitch, roll }` (degrees), `size` |
| `face.blendshapes` (default) | `blendshapes: { jawOpen: 0.3, … }`; absent when the engine dropped them |
| `face.anchors` | `anchors: { noseTip: [x, y], … }`, 0–1 over the displayed image, origin top left, **y down** |
| `face.landmarks` | `landmarks`: `Float32Array` of 478 × (x, y, z), same space |
| `face.trackedLandmarks` | `trackedLandmarks`: the same for the real face, before any `morph` |
| `pairs` | (on `frame`) `pairs`: `{ a, b, distance, contact }` per pair of faces: `distance` between the head centres in face units, `contact` as `pairContact` |

`anchors` and `landmarks` are the face as drawn, moved by morphs; `pose`, `size`, `blendshapes` and
`trackedLandmarks` describe the real face. Declare only what the script reads: `script: { uses: [] }` when it reads
nothing but ids; `face.*` uses need
`requires.face`. Without `uses`, the script gets pose and blendshapes. Positions are normalized over the width and
the height: multiply x differences by `frame.aspect` to measure on-screen distances or keep circles round.

**Canvas fonts**: a `draw` function sees only the platform's fonts, which differ between devices, plus the `font`
assets of the manifest under their asset name: declare `"assets": { "title": "builtin:font/rounded-bold" }` (or a
font file) and write `ctx.font = 'bold 24px title'`. Quote a name that is a CSS keyword (`'24px "serif"'`). Where a
browser cannot load fonts in the script's Worker, the platform font is used and the engine warns.

**Sandbox and timing** (§12.1, §12.7, §15):

- The script runs in a sandboxed Worker: no DOM, no network (`fetch`, `XMLHttpRequest`, `WebSocket`…), no storage,
  no `import()`; it cannot see the page or other filters. `ouaf pack` bundles imports, so `script.js` has none.
- In a frame, the script runs its due timers, then the events, then `update`, then the `draw` functions; all of
  them share `f.state`, so a value a `draw` writes is seen by the handlers and timers of the next frame. Commands
  apply at the next frame at the earliest (one frame of latency); a slow script skips frames (`frame.dt`
  covers them) but never slows the rendering. Events are queued, never dropped, except while the filter is disabled or
  hidden: past 256 waiting events, only the last `message:<name>` of each name and `paramChange` of each parameter stay.
- **Watchdog**: a script that does not answer within **1 s** (`setup` included) is stopped (`script-stopped`); the
  layers, bindings and running animations go on. An exception in a function is reported as a warning (code `script`;
  `script-slow` when the script answers more slowly than the frame rate) and the script keeps running.
- Use `frame.time` and `f.after` rather than `Date.now()` or `setTimeout`, and `f.random()` rather than
  `Math.random()`: media time and the seed make offline renders reproducible (§12.5).

## 11. Shaders

A shader file only defines `vec4 effect(vec2 uv)`, in GLSL ES 3.0, **without** `#version` or `main()` (the engine
wraps it, §11). The engine mixes the returned color over the image by its alpha times the layer's `opacity`, so
alpha 0 leaves the image unchanged.

| Input | |
|---|---|
| `vec4 ouaf_sample(vec2 uv)` | the image at this stage (sRGB values) |
| `float ouaf_time`, `float ouaf_dt` | media time and frame duration (s) |
| `vec2 ouaf_resolution` | rendered size in pixels |
| `float ouaf_faceMask(vec2 uv)` | 1 inside the tracked faces, 0 outside, soft edge |
| `vec4 ouaf_prevFrame(vec2 uv)` | this shader's previous output (trails); black at first; costs a buffer |
| `int ouaf_faceCount`, `OUAF_MAX_FACES` | tracked faces, size of the per-face arrays |
| `float ouaf_faceSize[OUAF_MAX_FACES]` | eye distance of each face, in uv units of the image height |
| `vec2 ouaf_anchor_<name>[OUAF_MAX_FACES]` | each anchor listed in the layer's `anchors` |

- `uv` and anchor positions: 0–1 over the image, **origin bottom left, y up** (unlike script data), mirroring
  applied. Per-face values are meaningful for `i < ouaf_faceCount`.
- Each `uniforms` entry is a uniform of the same name (number → `float`, boolean → `bool`, `vec2`, `vec3`,
  color → `vec4`), each `textures` entry a `sampler2D`. Names must be GLSL identifiers, not keywords or built-ins,
  not `main` / `effect`, no `gl_` prefix or `__`; `ouaf_` / `OUAF_` are reserved. Bound uniforms read the first face.
- Declare `requires.face` when the shader uses the face: `anchors`, `stage: "face"`, or `ouaf_faceMask`,
  `ouaf_faceCount`, `ouaf_faceSize` in the source (comments do not count). `ouaf validate` and `ouaf pack` read the
  shader file and report a missing `requires.face`.
- `ouaf validate` checks the declarations, `#version`, `main()` and `effect()`, then compiles each shader layer as
  the engine wraps it, in headless Chromium, with `OUAF_MAX_FACES` = 1 (the engine's default) and 16 (the most a host
  may set): errors come with the line in your file (code `glsl`), and say which value when only one fails. A
  constant index into a face array (`ouaf_faceSize[3]`) fails with 1: loop up to `ouaf_faceCount` instead. It needs Playwright's Chromium (`npx playwright install chromium`, as for
  `ouaf preview`); without it, or with `--no-glsl`, compilation is listed under `skipped`. `ouaf pack` does not
  compile.

## 12. Limits

| What | Limit |
|---|---|
| Package | files unpacked: ≤ 5 MB recommended (warning), an engine may refuse above 50 MB or 1000 files |
| Layers / assets / params | 64 / 256 / 64 |
| Images | ≤ 4096 px per side (the textures embedded in a model included) |
| Videos | ≤ 1080p (720p recommended), at most 2 playing at once on phones |
| Text | 500 characters per layer; inline SVG 100 000 characters |
| Shader | 32 uniforms, 4 textures, 16 anchors; a shader that keeps the GPU busy over 3 s a frame is disabled |
| Canvas | 16–2048 px per side, ≤ 60 fps |
| Script | 1 s watchdog; `f.emit` ≤ 64 KB and ≤ 60 per second; host messages ≤ 64 KB; top level of `filter.ts` ≤ 2 s at pack time |

Performance: prefer bindings to `update`, keep canvases small and slow, few videos, `fps: 0` canvases redrawn on
`invalidate()`, GLB with compressed meshes, and `requires.blendshapes` only when truly needed (it prevents the
engine from dropping them on slow devices).

On a slow device (§16), the engine first drops blendshapes (`face.blendshapes.*` bindings take their `default`,
scripts get none, expression events still fire, from the landmarks), then the faces beyond those tracked, then the
analysis resolution; below 12 Hz of tracking for 3 s it hides face filters and shows the plain camera until the rate
is back above 14 Hz. Give blendshape bindings a sensible `default`. To see it on a desktop, open
`/engine.html?throttle=120&filter=…` (simulated slow tracking, also a slider in the panel). When the device cannot
draw every camera frame, the engine also renders at a lower resolution (down to half size) until it can: in shaders,
use `ouaf_resolution` and `uv`, never a size in pixels. To know what your filter costs, open
`/bench.html?filter=/filters/<id>/&source=<clip>` (with `npm run dev`; on a phone too): it times every frame on the
clip next to the demos and the baselines (no filter, tracking alone), and copies the table for an issue.

## 13. Privacy and security

- A filter cannot send data anywhere: no network in scripts, no remote assets, SVGs without scripts (§15).
- A script only gets the data of `script.uses`: ask for the least.
- Face ids are ephemeral; a filter MUST NOT try to recognize people. Events describe expressions, not emotions.
- `overlay` layers are drawn in the image: a filter cannot create input fields.
- The engine defends itself against a filter that tries anyway (a script that loops or exhausts its memory, one
  that rewrites the runtime's messages, a shader that stalls the GPU, a zip bomb): the browser tests run a suite of
  malicious filters on Chromium, Firefox and WebKit ([`filters/evil/`](filters/evil/), [`SECURITY.md`](SECURITY.md)).
- Use only assets you may redistribute, credit them, and never use photos or videos of people who have not agreed
  (test with the clips of `test-media/`).

## 14. Not available yet

Specified, or reserved, but not working in the reference engine today. Do not rely on them:

- A host file as a video or spritesheet sticker (only images), or as a shader texture: `textures` take assets only.
- Starting a sticker with `autoplay: false` from a script; `f.sound()` and audio assets; `lottie` and `data` assets
  (reserved: import JSON in `filter.ts`, section 6).
- `apply: "reload"` on a parameter: it is applied at the next frame like a `live` one (no preload and swap of the
  filter), and without its `transition`.
- A `.gltf` model with external buffers or images (use GLB).
- KTX2 textures in models (`ouaf validate` warns), and KTX2 images as shader `textures` or in `f.asset()` (use PNG,
  WebP, JPEG or AVIF there); reserved `requires` (`hands`, `segmentation`, `pose`, `audio`) and reserved events
  (`tap`…): warnings.
- Reserved layer types (`particles`, `lottie`, `background`…): unknown types, errors. Draw particles
  (confetti, snow, sparks) on a `canvas` layer with a script (section 15; the demo `filters/ai-birthday` rains
  confetti on `mouthOpen`).

## 15. Complete examples

From simple to complex. Each is a whole folder; in this repository, put it under `filters/<id>/`.

Larger examples: the demo filters next to them (`filters/text-bubble/`, `filters/duo/`…, listed with what each shows
in [`filters/README.md`](filters/README.md)), one per feature set, each with the test clip that shows it. Their ids
are taken: give your filter another one. Their scripts are already packed (`manifest.json` with a `script` section and
`script.js`, section 2).

### Sunglasses and a caption (stickers, params, presets, a binding)

`filters/cool-shades/manifest.json`. The flame shows as the mouth opens.

```json ouaf=cool-shades/manifest.json
{
  "ouaf": "1",
  "id": "cool-shades",
  "name": { "en": "Cool shades", "fr": "Lunettes cool" },
  "version": "1.0.0",
  "license": "CC0-1.0",
  "requires": { "face": true },
  "params": {
    "size": { "type": "number", "default": 1.4, "min": 0.8, "max": 2, "step": 0.1, "transition": 200, "label": "Size" },
    "caption": { "type": "string", "default": "Too cool", "maxLength": 40, "label": "Caption" },
    "ink": { "type": "color", "default": "#ffd400", "label": "Caption color" }
  },
  "presets": { "big": { "size": 2 }, "quiet": { "size": 1, "caption": "" } },
  "assets": { "shades": { "emoji": "😎" }, "fire": { "emoji": "🔥" } },
  "layers": [
    { "type": "sticker", "src": "shades", "anchor": "eyes", "size": { "param": "size" } },
    { "type": "sticker", "src": "fire", "anchor": "mouth", "offset": [0, -0.2, 0.3], "size": 0.8,
      "opacity": { "bind": "face.blendshapes.jawOpen", "range": [0.15, 0.5], "to": [0, 1], "default": 0 } },
    { "type": "text", "text": { "param": "caption" }, "color": { "param": "ink" }, "anchor": "chin",
      "offset": [0, -0.6, 0], "size": 0.35, "orient": "screen", "outline": { "width": 0.08, "color": "#000000" } }
  ]
}
```

### Big eyes, old film (warp, color, a halo)

`filters/old-film/manifest.json`: bulging eyes, a built-in LUT with vignette and grain, and a gold ring above the
head whose back is hidden by the head.

```json ouaf=old-film/manifest.json
{
  "ouaf": "1",
  "id": "old-film",
  "name": "Old film",
  "version": "1.0.0",
  "license": "CC0-1.0",
  "requires": { "face": true },
  "params": {
    "eyes": { "type": "number", "default": 0.4, "min": 0, "max": 1, "step": 0.05, "label": "Big eyes" },
    "film": { "type": "number", "default": 0.8, "min": 0, "max": 1, "step": 0.05, "label": "Film look" },
    "halo": { "type": "boolean", "default": true, "label": "Halo" }
  },
  "presets": { "natural": { "eyes": 0.15, "film": 0.4, "halo": false } },
  "layers": [
    { "type": "warp", "kind": "bulge", "anchor": ["leftEye", "rightEye"], "radius": 0.45, "strength": { "param": "eyes" } },
    { "type": "model", "src": { "shape": "torus", "color": "#ffd700", "emissive": "#806000", "metalness": 0.8,
      "roughness": 0.3, "thickness": 0.08 }, "anchor": "head", "offset": [0, 1.6, 0], "rotation": [80, 0, 0],
      "scale": 2.2, "occlusion": "head", "visible": { "param": "halo" } },
    { "type": "color", "lut": "builtin:lut/vintage", "intensity": { "param": "film" }, "vignette": 0.45, "grain": 0.25 }
  ]
}
```

### Spotlight (a shader with uniforms and anchors)

`filters/spotlight/manifest.json` and `filters/spotlight/assets/spotlight.frag`: everything outside a circle around
each face gets darker.

```json ouaf=spotlight/manifest.json
{
  "ouaf": "1",
  "id": "spotlight",
  "name": "Spotlight",
  "version": "1.0.0",
  "license": "CC0-1.0",
  "requires": { "face": true },
  "params": {
    "darkness": { "type": "number", "default": 0.75, "min": 0, "max": 1, "step": 0.05, "label": "Darkness" }
  },
  "layers": [
    { "type": "shader", "src": "assets/spotlight.frag", "anchors": ["noseTip"],
      "uniforms": { "radius": 2, "darkness": { "param": "darkness" } } }
  ]
}
```

```glsl ouaf=spotlight/assets/spotlight.frag
// Darkens the image outside a circle of `radius` face units around the nose of every face.
vec4 effect(vec2 uv) {
  vec4 c = ouaf_sample(uv);
  vec2 aspect = vec2(ouaf_resolution.x / ouaf_resolution.y, 1.0);
  float light = 0.0;
  for (int i = 0; i < OUAF_MAX_FACES; i++) {
    if (i >= ouaf_faceCount) break;
    float d = length((uv - ouaf_anchor_noseTip[i]) * aspect) / ouaf_faceSize[i];
    light = max(light, 1.0 - smoothstep(radius, radius + 1.0, d));
  }
  return vec4(c.rgb * mix(1.0 - darkness, 1.0, light), 1.0);
}
```

### Smile counter (a script: events, state, set, animate, emit, messages)

`filters/smile-total/filter.ts`. Pack it to try it (section 2). The host can reset the count with
`handle.send('reset')`.

```ts ouaf=smile-total/filter.ts
import { defineFilter } from '@ouaf/spec'

export default defineFilter({
  id: 'smile-total',
  name: { en: 'Smile counter', fr: 'Compteur de sourires' },
  version: '1.0.0',
  license: 'CC0-1.0',
  requires: { face: true },
  assets: { sparkle: { emoji: '✨' } },
  layers: [
    { id: 'count', type: 'text', text: '😐 0', anchor: 'forehead', offset: [0, 0.9, 0], size: 0.4, orient: 'screen' },
    { id: 'sparkle', type: 'sticker', src: 'sparkle', anchor: 'eyes', size: 1.5, opacity: 0 },
  ],
  events: { smile: { threshold: 0.6 } },
  // The script only needs face ids (events carry the face): no tracking data is sent to it.
  script: { uses: [] },
  state: { total: 0 },
  on: {
    smile(f, { face }) {
      f.state.total++
      f.layer('count').set({ text: `😄 ${f.state.total}` })
      f.layer('count').animate({ size: { keyframes: [0.4, 0.6, 0.4] } }, { duration: 400, easing: 'outBack' })
      f.layer('sparkle', face).animate({ opacity: { keyframes: [0, 1, 0] } }, { duration: 800 })
      f.emit('smiles', f.state.total)
    },
    'message:reset'(f) {
      f.state.total = 0
      f.layer('count').set({ text: null })
    },
  },
})
```

### Mouth meter (a canvas drawn by the script, timers, `uses`)

`filters/mouth-meter/filter.ts`: a gauge in the corner of the screen shows how wide the mouth is open, kept out of
photos and videos; a star blinks every half second.

```ts ouaf=mouth-meter/filter.ts
import { defineFilter } from '@ouaf/spec'

export default defineFilter({
  id: 'mouth-meter',
  name: 'Mouth meter',
  version: '1.0.0',
  license: 'CC0-1.0',
  requires: { face: true },
  assets: { star: { emoji: '⭐' } },
  layers: [
    { id: 'meter', type: 'canvas', width: 160, height: 32, fps: 15, anchor: 'screen', offset: [0, -0.4, 0], size: 0.05,
      overlay: true, excludeFromCapture: true },
  ],
  script: { uses: ['face.blendshapes'] },
  state: { star: true },
  setup(f) {
    f.every(500, (f) => {
      f.state.star = !f.state.star
    })
  },
  draw: {
    meter(ctx, f, frame) {
      const open = frame.faces[0]?.blendshapes?.jawOpen ?? 0
      ctx.fillStyle = 'rgba(0, 0, 0, 0.6)'
      ctx.fillRect(0, 0, 160, 32)
      ctx.fillStyle = open > 0.5 ? '#ff3060' : '#30d0ff'
      ctx.fillRect(36, 8, 116 * Math.min(1, open), 16)
      if (f.state.star) ctx.drawImage(f.asset('star'), 4, 4, 24, 24)
    },
  },
})
```

## 16. Validation errors

`ouaf validate` and `ouaf pack` print one line per problem: file and line, JSON pointer, severity, code, message,
then `→` a hint. Fix errors first; warnings do not block (unless `--strict`). Common codes:

| Code | Cause | Fix |
|---|---|---|
| `required` | a required property is missing | add it (`ouaf`, `id`, `name`, `version`, `license`, `requires`, `layers`; `text` of a text layer…) |
| `unknown-property` | a typo, or a property of another layer type | use the suggested name; check the layer's properties in section 5 |
| `enum`, `type`, `format`, `range` | wrong value, type, pattern (ids, colors, semver) or bound | follow the hint: it lists the accepted values |
| `unknown-anchor` | e.g. `"nose"` | `noseTip`; the hint lists every anchor |
| `not-face-anchor` | `"screen"` on a `morph` or in a shader's `anchors` | a face anchor |
| `morph-no-effect`, `morph-fold` | a `morph` with no `offset` and no `scale` (warning); a sideways `offset` over about 0.65 × `radius`: the image folds (warning) | give it an `offset` or a `scale`; enlarge `radius` or move less |
| `requires-face` | a face anchor, `face.*` binding, face event, `face.*` use or shader face input (`ouaf_faceMask`…) without `requires.face` | add `"requires": { "face": true }` |
| `unused-requirement` | `requires.face` (or `blendshapes`) while nothing uses it | remove it: tracking costs performance |
| `unknown-asset`, `missing-file` | name not declared in `assets`; file not in the folder (paths are case-sensitive) | declare it / fix the path or the file name |
| `unused-asset`, `unreferenced-file` | declared or shipped but never used (a `data` asset: scripts cannot read it) | remove it, or reference it; import JSON in `filter.ts` |
| `format-mismatch`, `unsupported-format` | the content does not match the extension (a JPEG named `.png`), or an unsupported format (GIF…) | export again in a supported format, fix the extension |
| `image-too-large`, `video-too-large`, `unsupported-codec` | over the limits of section 12, HEVC video… | resize / re-encode (H.264 MP4 or VP9 WebM) |
| `ktx2-unsupported` | a KTX2 image that is a cube map or an array, in linear color, or not Basis Universal (ETC1S, UASTC) or RGBA8 | encode it again from the PNG: `basisu -ktx2 in.png` |
| `unknown-param`, `param-type-mismatch`, `preset-invalid` | binding or preset on a missing param, of the wrong type or out of bounds | declare the param, use a fitting type |
| `asset-accept`, `asset-kind`, `binding-map-unexpected`, `binding-map-missing` | an asset param whose `accept` lists a type the property cannot show (`video/mp4` for a sticker); a `map` value of the wrong kind (a model for a sticker); `map` on an asset param; a `select` option without a `map` entry (warning) | follow the hint: it lists the accepted types; map every option to an asset the property shows (section 7) |
| `unknown-data-path`, `binding-range`, `binding-map-required`, `binding-map-key` | wrong `bind` path; `range` without `to`; data bound without `map` to a property of another type (a number into a color, a vector or `visible`; plugin text into a color), or a `select` param bound to an asset property without `map`; a `map` key that never matches (`"1.0"` for a number, a key that is not an option) | use a path of section 8; give both `range` and `to`; add `map` from data (or param) values to property values; write the key the hint gives (`"1"`) |
| `unknown-event`, `not-tunable` | wrong event name; `threshold` on an event that has none | names of section 9 |
| `duplicate-id`, `missing-id`, `unknown-layer`, `not-canvas`, `canvas-not-drawn`, `canvas-not-shown` | layer ids; a canvas needs an `id` and a `draw.<id>` function; `src: { "canvas" }` names a canvas layer; a canvas with `display: false` is the source of a `faceTexture` | give unique ids; add the draw function; fix the id, or remove `display: false` |
| `shader-version`, `shader-main`, `shader-no-effect`, `shader-name` | `#version`, `main()`, no `effect()`, a reserved uniform name | write only `vec4 effect(vec2 uv)`; rename the uniform |
| `shader-uniform` | a `uniforms` value with no GLSL type (a `map` mixing types, a string) | bind a number, boolean, vec2, vec3 or color |
| `glsl` | the shader does not compile (line in the `.frag` file) | fix the GLSL at that line: types are strict (`2.0`, not `2`), `ouaf_sample` returns a `vec4` |
| `lut-syntax` | malformed `.cube`: a bad or repeated size line, a row that is not three numbers, a wrong row count, a bad `DOMAIN_MIN` / `DOMAIN_MAX` | follow the hint, or export the LUT again |
| `gltf-version`, `gltf-invalid` | a model that is not glTF 2.0, a broken GLB, a `data:` URI that cannot be decoded | export the model again as GLB (glTF 2.0) |
| `missing-manifest` | `ouaf validate` on a `filter.ts` folder | run `ouaf pack` |
| `function-in-data`, `not-json`, `accessor-in-data`, `script-section` | in `filter.ts`: a function outside `setup` / `update` / `on` / `draw`, a non-JSON value, a getter, or `script.<key>` other than `uses` | keep data plain; let `ouaf pack` write the `script` section |
| `run-error`, `no-default-export`, `build-error` | the top level of `filter.ts` throws, has no default export, or imports something that cannot be bundled (Node built-ins) | `export default defineFilter({ … })`; no browser or Node APIs at the top level |
| `import-outside` | in `filter.ts`: an import of a file outside the filter folder (`../shared.js`, an absolute path, a link that points outside, a package linked to another folder) | copy the file into the folder, or install the code as an npm package |
| `outside-layout` | extra files in a manifest folder (README…) | warning only: they are left out of the package |
| `case-conflict` | two paths that differ only by case (`assets/Hat.png`, `assets/hat.png`) | rename one |
| `package-size`, `package-too-large`, `too-many-entries` | files over 5 MB unpacked (warning), over 50 MB or 1000 files (error) | compress assets (WebP, GLB with Draco/meshopt, 720p videos); merge small images |

## 17. Working with an AI agent

This guide is written so that an agent can write a filter from it alone; [`llms.txt`](llms.txt) indexes it with the
spec and the schema. An agent writing a filter follows this loop:

1. **Create** `filters/<id>/` with `manifest.json` (no logic) or `filter.ts` (logic), and `assets/` for files.
   Start from the closest example of section 15. Use only the vocabulary of this guide; for an exact bound or
   default, read the [JSON Schema](docs/spec/ouaf-v1.schema.json).
2. **Validate**: `npx ouaf validate filters/<id> --json`, or `npx ouaf pack filters/<id> -o filters/<id>.ouaf --json`
   for `filter.ts`. Exit code 0 means valid. Each issue has a `code`, a `file` (with `line` / `column` when known), a
   JSON `path` and a `hint`: apply the hint, then validate again until there are no errors and, ideally, no warnings.
3. **Preview**: `npx ouaf preview filters/<id> --json` (a manifest folder, a `filter.ts` folder or a `.ouaf`; several
   stack, the first at the bottom). It renders the filter in headless Chromium on reference faces, photos and frames
   of the test clips (`talk`, `dark-frontal`, `elder-beard-bw`, `mask-hijab`, `three-quarter`, `selfie-lowres`,
   `two-faces`, `no-face`, which has no face; `--ref <id>` picks some, `--references test-media/faces/all.json` uses
   the full set, with hard cases where no face is found, `--input <clip.mp4 | image.png>` another file, `--at <s>`
   its time, `--from <s>` its first frame, `--max-faces <n>` its faces) and writes `ouaf-preview/<reference>.png`
   (`-o <dir>` elsewhere). Every frame from `from` to `at` is rendered, so events fire and scripts run: with
   `--from 0`, the screenshot shows what the events of the whole clip did. Look at
   each screenshot: is every layer where it should be, at the right size? In the JSON, each reference has
   `errors` and `warnings` from the engine (an asset that fails to decode, a script error: things `validate` cannot
   see), `faces` (faces tracked on the screenshot, those the face layers are drawn for; `expectedFaces` is what the
   reference set documents: 0 on `no-face` and on the hard cases of the full set, where a filter rightly shows
   nothing), `changed` (share of the pixels the filter changed: near 0 means nothing shows), `pixelsSha256` and `perf` (frame times, measured with software rendering: compare
   filters, do not predict a phone). Exit code 0: rendered without engine errors; 1: errors; 2: usage error (also when
   Playwright's Chromium is missing: `npx playwright install chromium`). The same command gives the same pixels on
   every run on one machine. `--param <name>=<value>` sets a parameter as a host would (`--param name=Sam`; checked
   against its type, exit 2 otherwise). Each reference also lists the `events` delivered to the filters between
   `from` and `at` (`{ filter, name, time, face }`: `faceEnter`, `blink`, `mouthOpen`…) and the peak of the
   `signals` that drive them (`jawOpen` for `mouthOpen`, `mouthSmile` for `smile`, `browInnerUp` for
   `eyebrowRaise`, `mouthPucker` for `kiss`, `eyeBlink` for `blink`); the filter's `thresholds` are those of the
   events its script handles. The test clips seldom reach an event's threshold (no clip opens the mouth wider than
   `jawOpen` ≈ 0.35): compare the peak with your threshold, and to see the effect, preview with a lower one,
   `--event-threshold mouthOpen=0.1`, which changes the rendered package only: keep the intended threshold in the
   filter. To see another value, debug on a copy (in a scratch folder, not in `filters/<id>/`): a text layer bound
   to it (`{ "bind": "face.pose.yaw" }`) shows it on the screenshot; nothing of it can then stay in the filter.
   For a live view, `npm run dev`, then
   `https://localhost:5173/engine.html?filter=/filters/<id>/&source=pesquet-talk&autostart`, which reloads the
   filter on every save (section 1).
4. **Report** what the filter does, the commands run and their result, and anything section 14 made impossible.

`ouaf pack` and `ouaf preview` run a folder's `filter.ts` once on the machine, to read its export (in a Node process
without permissions: no files, no processes, no environment, see [`SECURITY.md`](SECURITY.md#the-tools-a-filters-source-runs-on-your-machine)).
`ouaf validate` runs nothing. To check a filter someone else wrote, run `ouaf validate` on its `.ouaf`, and run pack
or preview on its source only in a container or VM without secrets.

Rules for agents: do not invent properties, anchors, events or data paths (the validator rejects them); do not use
features of section 14; never fetch remote assets or use images of real people; prefer emoji, inline SVG,
`builtin:` resources and generated shapes over binary files you cannot produce; declare `requires.face` only when
the face is used and `script.uses` as small as possible.

To give an agent these instructions in a project of your own, put this in its `AGENTS.md` (or `CLAUDE.md`):

```md
# Ouaf filter

This folder is an Ouaf (Open Universal AR Filter) filter. Before writing or changing it, read the authoring guide
(AUTHORING.md of https://github.com/open-ar-filter/ouaf) and follow its section 17: create, then validate with
`npx ouaf validate <folder> --json` (`npx ouaf pack <folder> -o <id>.ouaf --json` when the folder has a filter.ts)
until there are no errors, then render it with `npx ouaf preview <folder> --json` and look at the screenshots.
Use only what the guide documents.
```
