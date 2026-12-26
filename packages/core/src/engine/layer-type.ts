/**
 * Contract between the engine and a layer type (spec §6, §7, §14). Every layer type, built-in or third-party, is
 * provided by a plugin as a `LayerTypeImpl`; the engine creates one `LayerInstance` per layer declaration of an
 * active filter and drives it every frame.
 *
 * Two kinds of instances, by render stage (spec §7):
 * - **pass** layers (`background`, `face`, `warp`, `color` stages: `shader`, `warp`, `color`) are full-screen image
 *   operations, chained: each reads the image produced so far and writes the next one (`PassLayer.render`).
 * - **object** layers (`objects` and `overlay` stages: `text`, `sticker`, `model`, `canvas`) contribute three.js
 *   objects to a scene shared by the whole stack (`ObjectLayer.object`). The engine renders the `objects` scene once,
 *   depth-sorted, with a camera matched to the tracker (see `ObjectsView`), and the `overlay` scene after color grading,
 *   with the same camera. Screen-anchored objects (`anchor: "screen"`) sit on a plane in front of the faces
 *   (`AnchorProvider.screen`).
 *
 * A third kind, **morph** layers (`MorphLayer`, #50), draws nothing itself: each adds a displacement of the face mesh,
 * and the engine redraws the image once on the summed result, at the start of the `warp` stage.
 *
 * Instances are updated once per rendered frame (`update`), after tracking and params, before rendering. They must not
 * allocate in `update`/`render` in the steady state.
 *
 * Before a filter joins the stack, the engine prepares its layers on the GPU (#271): the programs are compiled and the
 * textures uploaded then, not on the first frame that draws them (`LayerInstance.prepare`, `PrepareContext`).
 */
import type { Stage } from '@ouaf/spec'
import type { Camera, Material, Object3D, Texture, WebGLRenderTarget, WebGLRenderer } from 'three'
import type { FaceFrame } from '../face.ts'
import type { AnchorProvider } from './anchor-provider.ts'
import type { LoadedAssets } from './assets.ts'
import type { BindingEnv } from '../bindings/index.ts'
import type { ParamReader, ParamValue } from '../params/index.ts'

/** A layer declaration as written in the manifest (already validated against the layer type's schema). */
export type LayerDecl = { readonly type: string; readonly id?: string } & Readonly<Record<string, unknown>>

/** Per-frame data shared by every layer of the stack. Valid during `update`/`render` only; never retain it. */
export interface FrameContext {
  /**
   * Time of the frame in seconds (`time` data path): the media time for video files (deterministic, spec §12.5),
   * the clock for a live camera.
   */
  readonly time: number
  /** Monotonic clock of the frame in milliseconds. */
  readonly now: number
  /** Milliseconds since the previous rendered frame (0 on the first one). */
  readonly dt: number
  /**
   * Latest tracking result shared by the stack (spec §7), the **tracked** faces (spec §5.5): what describes the person
   * (pose, size, blendshapes, ids). `count = 0` when no face, or no face tracking.
   */
  readonly faces: FaceFrame
  /**
   * Anchor frames of the faces **as drawn** (spec §5.5: moved by the stack's morphs), in the objects camera space
   * (spec §5): what objects, `warp` centres and the masks of later stages are placed with. The same as
   * `trackedAnchors` while no face is morphed.
   */
  readonly anchors: AnchorProvider
  /**
   * Anchor frames of the tracked faces (spec §5.5): what the `face` stage reads, which paints on the camera image
   * before the morphs carry it.
   */
  readonly trackedAnchors: AnchorProvider
  /**
   * The faces as drawn (spec §5.5): `faces` with the landmarks moved by the stack's morphs; the pose matrices and
   * blendshapes are those of `faces`. `faces` itself when no face is morphed. Valid during the frame.
   */
  readonly drawnFaces: FaceFrame
  /**
   * The face mesh of face slot `face` as drawn: its 468 vertices in the objects camera space (cm, as displayed, like
   * the anchors), when a morph moves it this frame; `undefined` otherwise (the drawn mesh is then the tracked one,
   * `writeFaceMesh`). Valid during the frame.
   */
  drawnMesh(face: number): Readonly<Float32Array> | undefined
  /** Internal render resolution in pixels. */
  readonly width: number
  readonly height: number
  /** True when the image is displayed mirrored (front camera); anchors already account for it. */
  readonly mirrored: boolean
}

/** What a pass layer gets to draw with. */
export interface PassContext {
  readonly renderer: WebGLRenderer
  /** The image produced by the previous stages and passes (sRGB-encoded, like the canvas). */
  readonly input: Texture
  /** Where to write the result; `null` = the canvas (never the same target as `input`). */
  readonly output: WebGLRenderTarget | null
  /** Draws a full-screen triangle with `material` into `output` (`material` samples `input` itself). */
  drawFullscreen(material: Material): void
}

/** Shared scene and camera of the `objects` stage (and the screen-space `overlay` stage). */
export interface ObjectsView {
  /**
   * Perspective camera of the objects stage: camera space with +x right, +y up, looking down -z, vertical field of
   * view of the tracker over the analysed frame, the cover crop applied in its projection. Anchor matrices from
   * `AnchorProvider` are in this space.
   */
  readonly camera: Camera
}

/** Services available to a layer instance for its whole life. */
export interface LayerContext {
  /** The filter's id (for messages). */
  readonly filterId: string
  readonly renderer: WebGLRenderer
  readonly view: ObjectsView
  /** The filter's preloaded assets (spec §10.4: every asset is loaded before the filter is activated). */
  readonly assets: LoadedAssets
  /**
   * The files the host gave the filter's `asset` parameters, loaded and checked (spec §9, §15), for the content
   * properties bound to them (`compileContent`). Absent outside a filter.
   */
  readonly hostAssets?: HostAssetReader
  /**
   * The filter's parameters (spec §9), read-only. Resolve a parameter once with `indexOf`, then read its **animated**
   * value every frame with `numberAt` / `numbers` (transitions); `get` gives the committed value (strings, selects).
   */
  readonly params: ParamReader & { get(name: string): ParamValue }
  /**
   * What bindable properties compile against (spec §8): compile each one once in `create` with `compileBinding` /
   * `compileNumberBinding`, then evaluate it per face every frame (`NumberBinding.write` does not allocate). The engine
   * updates the tracking data before every `update`.
   */
  readonly bindings: BindingEnv
  /** Maximum number of faces of the engine: size per-face resources for it. */
  readonly maxFaces: number
  /**
   * Whether the filter declares `requires.face` (spec §4.1): without it no face is tracked, and face data read as when
   * no face is visible. Absent outside a filter (render passes).
   */
  readonly requiresFace?: boolean
  /**
   * The layer's seeded generator, a number in [0, 1) per call (spec §12.5): use it for every random choice. Seeded at
   * activation and again when the source changes, with a fixed seed for file sources (image, offline video,
   * `pushFrame`: every run gives the same draws), a random one for live sources, or the host's
   * `createEngine({ seed })`. Each layer has its own sequence.
   */
  random(): number
  /** Reports a non-fatal problem to the host (`engine.on('warning')`). */
  warn(message: string): void
  /**
   * The instance of the filter's layer of id `id`, once every layer of the filter is created: call it from `update`,
   * not `create` (a layer declared later does not exist yet). Absent outside a filter.
   */
  layer?(id: string): LayerInstance | undefined
}

/**
 * What a layer asks the engine to prepare on the GPU before its first frame (`LayerInstance.prepare`, #271): the engine
 * does one piece of work per task (one object's programs, one texture), so the frames of the stack already drawn are
 * not held up. Every method returns a promise that resolves once its work is done: a layer only waits for it to
 * prepare a second state of the same material (set the state, prepare, restore it).
 */
export interface PrepareContext {
  /**
   * The meshes, points, lines and sprites of `object` and its descendants, hidden ones included: the programs of
   * their materials are compiled as `camera` draws them into `target`, then the textures the materials read are
   * uploaded. `target`: the render target the layer draws them into; `null` (default) for the canvas, the image of a
   * pass (`PassContext.output`) and the shared scene of the object layers.
   */
  scene(object: Object3D, camera: Camera, target?: WebGLRenderTarget | null): Promise<void>
  /** A material the pass draws with `PassContext.drawFullscreen`: its program and the textures it reads. */
  fullscreen(material: Material): Promise<void>
  /**
   * A texture no material reads yet (an image chosen when drawing: a `{ pick }`, a `map` value): it is uploaded.
   * Videos, render targets and textures without an image are left alone.
   */
  texture(texture: Texture): Promise<void>
}

/** The loaded files of a filter's `asset` parameters. */
export interface HostAssetReader {
  /**
   * The loaded value of the file of asset parameter `name` (what the asset loader of its kind gives: a `StickerAsset`,
   * a `ModelAsset`…), `null` while it has none. It changes at the start of a frame, once a new file is loaded.
   */
  get(name: string): unknown
}

interface LayerInstanceBase {
  readonly stage: Stage
  /**
   * The layer runs GPU code written by the filter's author (`shader` layers, spec §11). When the GPU context is lost,
   * the engine disables the filters whose author code was drawn just before (spec §11, §15.5).
   */
  readonly authorShader?: boolean
  /**
   * Hands the engine what the layer draws, to be compiled and uploaded before its first frame (#271). The engine
   * prepares the `object` of an object layer itself; `prepare` adds what it cannot see there: the scenes and
   * full-screen materials a pass draws, objects made on demand (a copy per face), the textures chosen when drawing.
   * Called once, after every layer of the filter is created and before the filter joins the stack; the engine waits
   * for the promise it returns, if any. What is not prepared is compiled or uploaded on the frame that first draws
   * it, as without `prepare`. A failure is reported as a warning: the filter is added all the same.
   */
  prepare?(gpu: PrepareContext): void | Promise<void>
  /** Called once per rendered frame before rendering, while the filter is drawn. */
  update(frame: FrameContext): void
  /**
   * Forget the state kept from earlier frames (a temporal filter, a calibration, per-face values): the source changed,
   * or a file source starts a new run (a seek back, a loop). Called whether the filter is drawn or not. A layer that
   * keeps state MUST give the same frames for the same sequence of frames in media time (spec §12.5), so it starts
   * over here.
   */
  reset?(): void
  /**
   * The filter stopped being drawn (disabled, or hidden by the device governor, spec §16.3): `update` is not called
   * until it is drawn again. Stop the work that runs on its own meanwhile, such as video playback; the next `update`
   * resumes it.
   */
  suspend?(): void
  /** Frees GPU and other resources. Called once, when the filter is removed or the engine disposed. */
  dispose(): void
}

/**
 * A layer drawn as a full-screen pass (`background`, `face`, `warp`, `color` stages): reads the image so far, draws the
 * next one.
 */
export interface PassLayer extends LayerInstanceBase {
  readonly kind: 'pass'
  /**
   * False when the pass would leave the image unchanged this frame (no face for a face-only effect, opacity 0,
   * strength 0…): the engine then skips it, saving a full-screen copy.
   */
  readonly active: boolean
  render(pass: PassContext): void
  /**
   * A second pass of the layer, drawn at the start of the `warp` stage, right after the stack's morphs are drawn and
   * before its `warp` layers: what a layer of an earlier stage paints on the faces as drawn (spec §5.5; the head part
   * of a `faceTexture`). The layer updates it in its own `update` (which already sees the drawn faces) and frees it in
   * its own `dispose`: the engine only reads its `active` and calls its `render`.
   */
  readonly afterMorphs?: PassLayer
}

/** A layer drawn as three.js objects in the shared scene (`objects` and `overlay` stages). */
export interface ObjectLayer extends LayerInstanceBase {
  readonly kind: 'object'
  /**
   * Root of the layer's objects, added by the engine to the `objects` scene (or the overlay scene when `stage` is
   * `overlay`). The layer positions its children in `update` (one child per face when `faces` selects several) and
   * sets `visible`. The root's own matrix is managed by the engine (identity): do not move it.
   */
  readonly object: Object3D
  /**
   * The layer is left out of photos, recordings and the output stream (`excludeFromCapture`, spec §6.2). Only read
   * for `overlay` layers, which then go to a scene drawn after the other overlays (#33).
   */
  readonly excludeFromCapture?: boolean
  /**
   * Where each instance sits on its anchor, for the draw order of transparent objects (spec §7): instances of the
   * same face on the same anchor are drawn in the order of their offset along the anchor's z axis, then in stack and
   * layer order (`draw-order.ts`). One entry per instance, made once (`createPlacement`), its `face` and `z` updated
   * in `update` for the instances shown. Without it, the layer's objects are only depth-sorted.
   */
  readonly placements?: readonly ObjectPlacement[]
}

/** One drawn face, as a morph layer sees it (`MorphLayer.displace`). Valid during the call only; never retain it. */
export interface MorphFace {
  /** The faces of the displayed frame (smoothed, predicted): landmarks, pose matrices, blendshapes. */
  readonly faces: Readonly<FaceFrame>
  /** The face's slot in `faces`. */
  readonly slot: number
  /** Its stable id (spec §5.4). */
  readonly id: number
  /** The image is displayed mirrored: the head frame's +x is then the person's right. */
  readonly mirrored: boolean
  /** Time of the frame in seconds (`FrameContext.time`). */
  readonly time: number
  /**
   * The 468 vertices of the face mesh in the face's head frame (spec §5.1): 468 × 3 floats, face units, axes as seen
   * on screen, pose removed. Computed by the engine the first time a layer reads it in a frame.
   */
  readonly local: Readonly<Float32Array>
}

/**
 * A layer that moves the face (spec §6.3 `morph`, §14 face morphs): it adds a displacement of the vertices of the
 * tracked face mesh, and the engine redraws the image on the moved mesh, at the start of the `warp` stage. The tracked
 * face itself never changes; what is placed on the image from the `warp` stage on follows the face as drawn (spec
 * §5.5, `FrameContext.anchors`).
 *
 * The engine calls `update` on the morph layers of the stack before the other layers, then `displace` per face, so
 * the other layers' `update` already sees the drawn face.
 *
 * Experimental for plugins until the hook is published (#50, PR 4).
 */
export interface MorphLayer extends LayerInstanceBase {
  readonly kind: 'morph'
  readonly stage: 'warp'
  /**
   * Writes the layer's displacement of each vertex of the face mesh for one face into `out` (468 × 3 floats, zeroed
   * by the engine): face units, in the head frame as seen on screen (+x right, +y up, +z towards the camera). Returns
   * false when it adds nothing to that face: `out` is then ignored.
   *
   * The engine applies the declaration's `faces`, `visible` and `opacity` (spec §14): it only asks for the faces the
   * layer selects, while visible, and multiplies the displacement by the opacity. It then drops the components that
   * are not finite, adds the result to the other layers' and limits the sum.
   *
   * Called once per rendered frame and face, after `update`. Must not allocate, and must give the same result for
   * the same sequence of frames in media time (spec §12.5): no clock, no unseeded random; state kept across frames
   * (a temporal filter, keyed by `MorphFace.id`) starts over in `reset`.
   */
  displace(face: MorphFace, out: Float32Array): boolean
}

/** One instance of an object layer on its anchor (`ObjectLayer.placements`). */
export interface ObjectPlacement {
  /**
   * The instance's object, a child of the layer's root: its matrix places it, it is drawn while `visible`, and every
   * mesh under it is ordered with it.
   */
  readonly object: Object3D
  /** The layer's anchor (`screen` included: one anchor for every face). */
  readonly anchor: string
  /** Stable id of the face the instance is shown for this frame (spec §5.4); ignored with `anchor: "screen"`. */
  face: number
  /** The instance's offset along the anchor frame's z axis this frame (anchor units, +z towards the camera). */
  z: number
}

/** One layer of a filter, created by a `LayerTypeImpl`: a full-screen pass, a three.js object or a face morph. */
export type LayerInstance = PassLayer | ObjectLayer | MorphLayer

/** Implementation of a layer type, registered by a plugin (`PluginApi.registerLayerType`). */
export interface LayerTypeImpl {
  /** Layer `type`, matching the vocabulary the plugin declares (`OuafPlugin.vocabulary.layers`). */
  readonly type: string
  /**
   * Asset references the layer needs (`src`, `font`, `lut`, `textures`…), so the engine preloads them before activating
   * the filter. References are as written: asset names, `assets/…` paths or `builtin:…`. Default: none.
   */
  assets?(layer: LayerDecl): Iterable<string>
  /** Creates the instance; may be async (shader compilation, glTF parsing). Errors reject the whole filter. */
  create(layer: LayerDecl, ctx: LayerContext): LayerInstance | Promise<LayerInstance>
}
