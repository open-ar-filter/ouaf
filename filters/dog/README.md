# Ouaf the pup

The project's mascot (#263): a plush pup in 3D on the face. It is written as [`filter.ts`](filter.ts), the source
`ouaf pack` builds the package from; its assets are made by code in [`../make-demo-assets.ts`](../make-demo-assets.ts).

Try it: `/engine.html?filter=/filters/dog/` on the camera, or on its clip from the playground's demo list. Open your
mouth wide, raise your eyebrows, shake your head.

## The look

| Part | Layer | What it shows |
|---|---|---|
| Fur | `faceTexture` with `head` | Painted fur on the UV template (`fur.webp`) and on the rest of the head (`fur-head.webp`, the head's own UV layout): it follows the expressions and wraps the skull, with no seam at the face contour. |
| Snout | `morph` on `noseTip` | The nose and the mouth pushed forward and widened, in 3D: the shape holds when the head turns. Drawn after the fur, so the muzzle and the nose painted on the texture move with it. |
| Rounder head | `morph` on `forehead` | The whole head scaled up a little. |
| Ears | `model` × 2 on `head`, `occlusion: "head"` | Felt GLBs. They hide behind the head **as drawn**: occlusion follows the morphed face, not the tracked one. The model's origin is the ear's root, so a `rotation` swings the ear about it. |

Anchors are the face as drawn too: the tongue on `mouth` sits in the pushed-forward mouth of the snout.

## The three moments

| Moment | Gesture | Layers | How |
|---|---|---|---|
| Bark | the mouth wide open | `tongue` (`model` on `mouth`), `bubble` (`sticker`), `bark` (`text`, a built-in font) | The tongue's `scale` is **bound** to `jawOpen` (`range` / `to`): it comes out with the jaw, every frame, without the script. On `mouthOpen` (threshold raised to 0.5 in `events`, above talking), the script shows the "Ouaf !" bubble with a scale pop (`animate` keyframes) and fades it out after 1.3 s. |
| Puppy eyes | the eyebrows up | `eyes` (`morph` on both eyes), the ears | The eyes' `opacity` is bound to `browInnerUp`: they grow as the eyebrows go up. On `eyebrowRaise`, the script lifts the ears (`animate` of `rotation`, `outBack` easing) and lowers them 1.4 s later: no event says when the eyebrows come down. |
| Wet-dog shake | the head says no | `drops` (`canvas` on `head`, `orient: "screen"`), the ears | On `shake`, the script throws 70 droplets from the sides of the head and draws them falling (`draw.drops`, `f.every` invalidates the canvas while they fly, then hides it); the ears flap and settle (`rotation` keyframes). |

Each moment is per face: the events carry their face, and `f.layer(id, face)` changes that face's layers only. A
new bark or perk restarts the timer (a counter in `state`).

## Cost

- The script asks for no tracking data (`script: { uses: [] }`): the events carry what it needs. It runs on events
  and, during a shake, 30 times a second to redraw the droplets.
- The bindings (tongue, eyes) are evaluated by the engine every frame.
- Package: 1.2 MB, mostly the fur (WebP: the fine grain would weigh 5 MB as PNG).

## Assets

All made by [`../make-demo-assets.ts`](../make-demo-assets.ts) (`node filters/make-demo-assets.ts`), CC0:

- `fur.webp`, `fur-head.webp`: felt grain, short hairs along the flow from the nose, the cream muzzle and blaze, the
  brow spots, the embroidered nose and the muzzle's seam, a light baked from the head's normals. Encoded by libwebp's
  `cwebp` (it must be on the PATH).
- `ear-right.glb`, `ear-left.glb`: swept felt surfaces with a felt texture.
- `tongue.glb`: a curved felt tongue with a groove.
- `bubble.svg`: a cream bubble with a stitched border.
