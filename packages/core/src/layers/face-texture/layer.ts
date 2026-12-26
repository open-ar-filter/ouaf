/**
 * The `faceTexture` layer type (spec §6.3, #41): an image painted on the face, laid out on the UV template, following
 * its expressions.
 *
 * A pass of the `face` stage (spec §7): it copies the image so far, then draws, for each selected face (`faces`), the
 * face mesh (`FACE_TEXTURE_TRIANGLES`: the canonical mesh with its eyes and mouth left open) on the tracked landmarks
 * (`writeFaceMesh`, in the objects camera space, mirrored like the anchors), textured with the layer's asset at the
 * template's coordinates (`FACE_MESH_UVS`). The warp, later in the chain, deforms it; objects are drawn over it.
 *
 * - **Visibility**: a depth-only copy of the meshes is drawn first, slightly pushed back, then the textured meshes
 *   with a depth test, so a part of the face hidden by another (the far cheek behind the nose on a turned head) is
 *   not painted, whatever the texture holds where the nearer part is. Triangles turned away from the camera are not
 *   drawn either: the canonical mesh is counter-clockwise as seen from the front, and clockwise once mirrored.
 * - **What it shows** (asset, `{ pick }`, a `src` bound to a param or set by the script) and **playback** (spritesheets,
 *   videos, `loop`, `autoplay`, `rate`) are those of a sticker (`sticker/source.ts`), with its material
 *   (`StickerMaterial`: premultiplied alpha, packed-alpha videos, `blend`).
 * - `src: { "canvas": id }` shows the image the script draws in that canvas layer (spec §12.6), shared with it (one
 *   texture, uploaded once per draw), from its first draw on; the script can still set `src` to an asset.
 * - `visible` and `opacity` are evaluated per face; `rate` once per layer, for the first selected face.
 * - `head` (#264) paints a second image on the head beyond the face mesh, in a pass of its own after the morphs
 *   (`head.ts`, `afterMorphs`), with the same choice of forms, playback, `visible`, `opacity` and `blend`.
 *
 * `update` and `render` allocate nothing in the steady state.
 */
import type { TFaceTextureLayer } from '@ouaf/spec'
import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  FrontSide,
  GLSL3,
  LessEqualDepth,
  Matrix4,
  Mesh,
  RawShaderMaterial,
  Scene,
  Sphere,
  Vector3,
  type Side,
  type Texture,
} from 'three'
import { FACE_MESH_VERTICES, FACE_OVAL, writeFaceMesh } from '../../anchoring/face-mesh.ts'
import { FACE_MESH_UVS, FACE_TEXTURE_TRIANGLES } from '../../anchoring/face-uv.ts'
import { NO_FACE, compileBinding, compileNumberBinding, type CompiledBinding, type NumberBinding } from '../../bindings/index.ts'
import { FULLSCREEN_VERTEX } from '../../engine/compositor.ts'
import { compileContent } from '../../engine/content.ts'
import { OuafError } from '../../engine/errors.ts'
import type { FrameContext, LayerContext, LayerDecl, LayerTypeImpl, PassContext, PassLayer } from '../../engine/layer-type.ts'
import { instanceCount, selectFaces, type FacesSelector } from '../faces.ts'
import { isCanvasLayer, type CanvasLayerInstance } from '../canvas/layer.ts'
import { isStickerAsset, type StickerAsset } from '../sticker/assets.ts'
import { apparentSize, stickerRefs } from '../sticker/layer.ts'
import { StickerMaterial, type BlendMode } from '../sticker/material.ts'
import type { PickMode } from '../sticker/select.ts'
import { StickerSource } from '../sticker/source.ts'
import { HeadPaint } from './head.ts'
import { COPY_FRAGMENT, DEPTH_FRAGMENT, DEPTH_PUSH, DEPTH_VERTEX } from './shaders.ts'

/**
 * Texture coordinates of the mesh as `StickerMaterial` reads them: it flips v for the plane geometry of stickers
 * (v up), and the template's v already runs down like the textures, so v is flipped here once more.
 */
const UVS: Float32Array = FACE_MESH_UVS.map((value, i) => (i % 2 === 1 ? 1 - value : value))

/**
 * The margin of the face part when the layer has a `head`, as a fraction of the distance from the middle of the face
 * to its contour (≈ 3 px on a face 300 px high). The morph pass redraws the face by reading the image at the
 * tracked contour: without a margin, it reads the skin just outside the face mesh there, and the face would be drawn
 * with a thin line of skin along its contour, between the face and the head (painted after the morphs, around the
 * face, over the margin). With a `head`, the face part is drawn up to that margin beyond its contour, with the
 * texture's colours on the contour.
 */
export const FACE_TEXTURE_MARGIN = 0.02
const CONTOUR = FACE_OVAL.length
/** Texture coordinates of the face mesh with the margin: the contour's again, for the vertices of the margin. */
const MARGIN_UVS: Float32Array = (() => {
  const out = new Float32Array((FACE_MESH_VERTICES + CONTOUR) * 2)
  out.set(UVS)
  for (let i = 0; i < CONTOUR; i++) {
    out[(FACE_MESH_VERTICES + i) * 2] = UVS[FACE_OVAL[i]! * 2]!
    out[(FACE_MESH_VERTICES + i) * 2 + 1] = UVS[FACE_OVAL[i]! * 2 + 1]!
  }
  return out
})()
/**
 * Triangles of the face mesh with the margin: a band from each contour edge to the margin's vertices, wound like the
 * face triangle on the other side of that edge (which runs it the other way).
 */
const MARGIN_TRIANGLES: Uint16Array = (() => {
  const t = FACE_TEXTURE_TRIANGLES
  const edges = new Set<number>()
  for (let k = 0; k < t.length; k += 3) {
    for (let e = 0; e < 3; e++) edges.add(t[k + e]! * 65536 + t[k + ((e + 1) % 3)]!)
  }
  const out = new Uint16Array(t.length + CONTOUR * 6)
  out.set(t)
  let k = t.length
  for (let i = 0; i < CONTOUR; i++) {
    const n = (i + 1) % CONTOUR
    // The band runs the edge from p to q, the opposite of the face triangle.
    const forward = edges.has(FACE_OVAL[i]! * 65536 + FACE_OVAL[n]!)
    const [p, q] = forward ? [n, i] : [i, n]
    for (const v of [FACE_OVAL[p]!, FACE_OVAL[q]!, FACE_MESH_VERTICES + q, FACE_OVAL[p]!, FACE_MESH_VERTICES + q, FACE_MESH_VERTICES + p]) out[k++] = v
  }
  return out
})()

/**
 * Writes the vertices of the margin after the face mesh in `out` (camera space): each contour vertex moved away from
 * the middle of the contour by `FACE_TEXTURE_MARGIN` of its distance to it.
 */
function writeMargin(out: Float32Array): void {
  let cx = 0, cy = 0, cz = 0
  for (let i = 0; i < CONTOUR; i++) {
    const o = FACE_OVAL[i]! * 3
    cx += out[o]!
    cy += out[o + 1]!
    cz += out[o + 2]!
  }
  cx /= CONTOUR
  cy /= CONTOUR
  cz /= CONTOUR
  for (let i = 0; i < CONTOUR; i++) {
    const o = FACE_OVAL[i]! * 3
    const m = (FACE_MESH_VERTICES + i) * 3
    out[m] = out[o]! + (out[o]! - cx) * FACE_TEXTURE_MARGIN
    out[m + 1] = out[o + 1]! + (out[o + 1]! - cy) * FACE_TEXTURE_MARGIN
    out[m + 2] = out[o + 2]! + (out[o + 2]! - cz) * FACE_TEXTURE_MARGIN
  }
}

/** One face mesh: the textured mesh and its depth-only copy, sharing one geometry. */
interface Instance {
  readonly geometry: BufferGeometry
  readonly positions: BufferAttribute
  readonly mesh: Mesh<BufferGeometry, StickerMaterial>
  readonly depth: Mesh<BufferGeometry, RawShaderMaterial>
}

/** A `faceTexture` instance: a pass, and the scene of its meshes (a textured mesh then a depth-only one per face). */
export interface FaceTextureLayer extends PassLayer {
  readonly scene: Scene
  /** The scene of the head part (`head`), when the layer has one. */
  readonly headScene?: Scene
}

/** The asset references of a `faceTexture` declaration: those of `src` and of `head`. */
export function faceTextureRefs(decl: LayerDecl): string[] {
  const head = (decl as unknown as TFaceTextureLayer).head
  return [...stickerRefs(decl), ...(head === undefined ? [] : stickerRefs({ type: decl.type, src: head }))]
}

export function createFaceTexture(decl: LayerDecl, ctx: LayerContext): FaceTextureLayer {
  const d = decl as unknown as TFaceTextureLayer
  const path = (name: string) => `${decl.id ? `layer "${decl.id}"` : 'faceTexture'}.${name}`

  const load = (ref: string): StickerAsset => {
    const value = ctx.assets.get(ref)
    if (!isStickerAsset(value)) throw new OuafError('asset', `Filter "${ctx.filterId}": asset "${ref}" is not an image, spritesheet or video, so a face texture cannot show it.`)
    return value
  }
  const assets: readonly StickerAsset[] = stickerRefs(decl).map(load)
  const content = compileContent(d.src, { name: 'src', path: path('src'), accepts: isStickerAsset, what: 'an image, spritesheet or video' }, ctx)
  const pickMode = (value: TFaceTextureLayer['src']): PickMode => (typeof value === 'object' && 'pick' in value && value.by === 'random' ? 'random' : 'face')
  const by = pickMode(d.src)
  const faces: FacesSelector = d.faces ?? 'all'
  const blend: BlendMode = (d.blend as BlendMode | undefined) ?? 'normal'

  const env = ctx.bindings
  const visible: CompiledBinding<boolean> = compileBinding(d.visible ?? true, { type: 'boolean', fallback: true, path: path('visible'), name: 'visible' }, env)
  const opacity: NumberBinding = compileNumberBinding(d.opacity ?? 1, { fallback: 1, path: path('opacity'), name: 'opacity' }, env)
  const rate: NumberBinding = compileNumberBinding(d.rate ?? 1, { fallback: 1, path: path('rate'), name: 'rate' }, env)

  // Meshes: one per instance, drawn in the objects camera space (positions written every frame).
  const scene = new Scene()
  const margin = d.head !== undefined
  const vertices = margin ? FACE_MESH_VERTICES + CONTOUR : FACE_MESH_VERTICES
  const uv = new BufferAttribute(margin ? MARGIN_UVS : UVS, 2)
  const index = new BufferAttribute(margin ? MARGIN_TRIANGLES : FACE_TEXTURE_TRIANGLES, 1)
  const depthMaterial = new RawShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: DEPTH_VERTEX,
    fragmentShader: DEPTH_FRAGMENT,
    colorWrite: false,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: DEPTH_PUSH,
    polygonOffsetUnits: DEPTH_PUSH,
    side: FrontSide,
  })
  const count = instanceCount(faces, ctx.maxFaces)
  const instances: Instance[] = []
  for (let i = 0; i < count; i++) {
    const positions = new BufferAttribute(new Float32Array(vertices * 3), 3).setUsage(DynamicDrawUsage)
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', positions)
    geometry.setAttribute('uv', uv)
    geometry.setIndex(index)
    geometry.boundingSphere = new Sphere(new Vector3(), Infinity) // rewritten every frame: never culled
    const material = new StickerMaterial(blend)
    material.depthTest = true
    material.depthFunc = LessEqualDepth
    material.side = FrontSide
    if (assets[0]) material.setAsset(assets[0])
    const mesh = new Mesh(geometry, material)
    const depth = new Mesh(geometry, depthMaterial)
    for (const m of [mesh, depth]) {
      m.matrixAutoUpdate = false
      m.frustumCulled = false
      m.visible = false
      scene.add(m)
    }
    instances.push({ geometry, positions, mesh, depth })
  }
  const playback = { random: ctx.random, loop: d.loop ?? true, autoplay: d.autoplay ?? true, rate, instances: count, warn: ctx.warn }
  const source = new StickerSource({ ...playback, assets, content, by, owner: scene })

  // The head part: its own image, chosen and played like `src`, painted after the morphs.
  const head = d.head === undefined ? undefined : new HeadPaint(count, blend, ctx.view)
  const headSource =
    d.head === undefined || !head
      ? undefined
      : new StickerSource({
          ...playback,
          assets: stickerRefs({ type: decl.type, src: d.head }).map(load),
          content: compileContent(d.head, { name: 'head', path: path('head'), accepts: isStickerAsset, what: 'an image, spritesheet or video' }, ctx),
          by: pickMode(d.head),
          owner: head.scene,
        })

  const uInput: { value: Texture | null } = { value: null }
  const copy = new RawShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: FULLSCREEN_VERTEX,
    fragmentShader: COPY_FRAGMENT,
    uniforms: { uInput },
    depthTest: false,
    depthWrite: false,
  })

  // Per-frame scratch, allocated once.
  const slots = new Int32Array(Math.max(1, ctx.maxFaces))
  const ids = new Int32Array(Math.max(1, ctx.maxFaces))
  const sizes = new Float64Array(Math.max(1, ctx.maxFaces))
  const num = new Float64Array(1)
  const scratch = new Matrix4()
  // The canvas layer of `{ canvas }`, found at the first frame (every layer exists then); null when missing.
  const canvasSource = (value: TFaceTextureLayer['src'], name: string): (() => StickerAsset | undefined) => {
    const id = typeof value === 'object' && 'canvas' in value ? value.canvas : undefined
    let canvas: CanvasLayerInstance | null | undefined
    return () => {
      if (id === undefined) return undefined
      if (canvas === undefined) {
        const found = ctx.layer?.(id)
        canvas = isCanvasLayer(found) ? found : null
        if (!canvas) ctx.warn(`${path(name)}: no canvas layer "${id}", nothing is painted.`)
      }
      return canvas && canvas.draws > 0 ? canvas.image : undefined
    }
  }
  const canvasImage = canvasSource(d.src, 'src')
  const headCanvasImage = d.head === undefined ? undefined : canvasSource(d.head, 'head')
  let side: Side = FrontSide
  let active = false
  let hadFace = false

  /**
   * Shows the head part of instance `i` on face slot `face` this frame; false when it is not shown. `num[0]`: the
   * opacity of the face, 0 when it is not visible.
   */
  const placeHead = (i: number, face: number, faceId: number, frame: FrameContext): boolean => {
    const asset = headSource!.choose(i, face, faceId) ?? headCanvasImage!()
    const alpha = num[0]!
    if (!asset || !(alpha > 0)) return false
    const material = head!.place(i, face, frame)
    if (!material) return false
    material.setAsset(asset)
    if (asset.frames) material.setFrame(headSource!.frameOf(asset))
    material.params.x = alpha < 1 ? alpha : 1
    headSource!.shown(asset)
    return true
  }

  /**
   * Shows instance `i` on face slot `face` (stable id `faceId`) this frame; false when it is not shown. `num[0]`: the
   * opacity of the face, 0 when it is not visible.
   */
  const place = (inst: Instance, i: number, face: number, faceId: number, frame: FrameContext): boolean => {
    // Chosen first, as for a sticker: a face gets its pick when it appears, shown or not.
    const asset = source.choose(i, face, faceId) ?? canvasImage()
    const alpha = num[0]!
    if (!asset || !(alpha > 0)) return false
    const out = inst.positions.array as Float32Array
    if (!writeFaceMesh(frame.faces, face, out)) return false
    if (frame.mirrored) for (let v = 0; v < FACE_MESH_VERTICES; v++) out[v * 3] = -out[v * 3]!
    if (margin) writeMargin(out)
    inst.positions.needsUpdate = true
    const material = inst.mesh.material
    material.setAsset(asset)
    if (asset.frames) material.setFrame(source.frameOf(asset))
    material.params.x = alpha < 1 ? alpha : 1
    if (material.side !== side) material.side = side
    source.shown(asset)
    return true
  }

  return {
    kind: 'pass',
    stage: 'face',
    scene,
    ...(head ? { headScene: head.scene, afterMorphs: head.pass } : {}),
    get active() {
      return active
    },
    prepare(gpu) {
      const camera = ctx.view.camera
      void gpu.fullscreen(copy)
      void gpu.scene(scene, camera)
      source.prepare(gpu)
      // The head's meshes show no image until a face is placed: its images are uploaded here, a large one included.
      head?.prepare(gpu, camera)
      headSource?.prepare(gpu)
    },
    update(frame) {
      // The `face` stage paints on the tracked face (spec §5.5); the morphs then carry the paint.
      const anchors = frame.trackedAnchors
      const tracked = Math.min(frame.faces.count, ids.length)
      let selected = 0
      if (tracked > 0) {
        for (let i = 0; i < tracked; i++) {
          ids[i] = anchors.id(i)
          if (faces === 'largest') apparentSize(anchors, i, scratch, sizes)
        }
        selected = selectFaces(faces, tracked, ids, sizes, slots)
      }
      // Mirroring flips the winding of the mesh.
      side = frame.mirrored ? BackSide : FrontSide
      if (depthMaterial.side !== side) depthMaterial.side = side
      const lead = selected > 0 ? slots[0]! : NO_FACE
      source.begin(frame, lead, selected > 0 && !hadFace)
      headSource?.begin(frame, lead, selected > 0 && !hadFace)
      head?.begin(frame)
      active = false
      for (let i = 0; i < instances.length; i++) {
        const inst = instances[i]!
        const face = i < selected ? slots[i]! : -1
        // `visible` and `opacity`, once for both parts; the assets are chosen whatever they give.
        num[0] = 0
        if (face >= 0 && visible.evaluate(face)) opacity.write(face, num, 0)
        const shown = face >= 0 && place(inst, i, face, ids[face]!, frame)
        inst.mesh.visible = shown
        inst.depth.visible = shown
        if (shown) active = true
        if (head && !(face >= 0 && placeHead(i, face, ids[face]!, frame))) head.hide(i)
      }
      source.end(frame)
      headSource?.end(frame)
      hadFace = selected > 0
    },
    render(pass: PassContext) {
      uInput.value = pass.input
      pass.drawFullscreen(copy) // the image unchanged, into the output
      const renderer = pass.renderer
      renderer.clearDepth()
      renderer.render(scene, ctx.view.camera)
      uInput.value = null
    },
    suspend() {
      source.suspend()
      headSource?.suspend()
    },
    dispose() {
      source.dispose()
      headSource?.dispose()
      head?.dispose()
      for (const inst of instances) {
        inst.mesh.material.dispose()
        inst.geometry.dispose()
      }
      depthMaterial.dispose()
      copy.dispose()
    },
  }
}

export const faceTextureLayerType: LayerTypeImpl = {
  type: 'faceTexture',
  assets: faceTextureRefs,
  create: (decl, ctx) => createFaceTexture(decl, ctx),
}
