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
import { FACE_MESH_VERTICES, writeFaceMesh } from '../../anchoring/face-mesh.ts'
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

/**
 * Texture coordinates of the mesh as `StickerMaterial` reads them: it flips v for the plane geometry of stickers
 * (v up), and the template's v already runs down like the textures, so v is flipped here once more.
 */
const UVS: Float32Array = FACE_MESH_UVS.map((value, i) => (i % 2 === 1 ? 1 - value : value))

/** The depth-only pass draws the meshes this much deeper (polygon offset), so the textured pass passes `LessEqual`. */
const DEPTH_PUSH = 1

const DEPTH_VERTEX = /* glsl */ `
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
in vec3 position;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const DEPTH_FRAGMENT = /* glsl */ `
precision highp float;
out vec4 fragColor;
void main() {
  fragColor = vec4(0.0);
}
`

const COPY_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uInput;
in vec2 vUv;
out vec4 fragColor;
void main() {
  fragColor = texture(uInput, vUv);
}
`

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
}

export function createFaceTexture(decl: LayerDecl, ctx: LayerContext): FaceTextureLayer {
  const d = decl as unknown as TFaceTextureLayer
  const path = (name: string) => `${decl.id ? `layer "${decl.id}"` : 'faceTexture'}.${name}`

  const assets: readonly StickerAsset[] = stickerRefs(decl).map((ref) => {
    const value = ctx.assets.get(ref)
    if (!isStickerAsset(value)) throw new OuafError('asset', `Filter "${ctx.filterId}": asset "${ref}" is not an image, spritesheet or video, so a face texture cannot show it.`)
    return value
  })
  const content = compileContent(d.src, { name: 'src', path: path('src'), accepts: isStickerAsset, what: 'an image, spritesheet or video' }, ctx)
  const canvasId = typeof d.src === 'object' && 'canvas' in d.src ? d.src.canvas : undefined
  const by: PickMode = typeof d.src === 'object' && 'pick' in d.src && d.src.by === 'random' ? 'random' : 'face'
  const faces: FacesSelector = d.faces ?? 'all'
  const blend: BlendMode = (d.blend as BlendMode | undefined) ?? 'normal'

  const env = ctx.bindings
  const visible: CompiledBinding<boolean> = compileBinding(d.visible ?? true, { type: 'boolean', fallback: true, path: path('visible'), name: 'visible' }, env)
  const opacity: NumberBinding = compileNumberBinding(d.opacity ?? 1, { fallback: 1, path: path('opacity'), name: 'opacity' }, env)
  const rate: NumberBinding = compileNumberBinding(d.rate ?? 1, { fallback: 1, path: path('rate'), name: 'rate' }, env)

  // Meshes: one per instance, drawn in the objects camera space (positions written every frame).
  const scene = new Scene()
  const uv = new BufferAttribute(UVS, 2)
  const index = new BufferAttribute(FACE_TEXTURE_TRIANGLES, 1)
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
    const positions = new BufferAttribute(new Float32Array(FACE_MESH_VERTICES * 3), 3).setUsage(DynamicDrawUsage)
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
  const source = new StickerSource({
    assets,
    content,
    by,
    random: ctx.random,
    loop: d.loop ?? true,
    autoplay: d.autoplay ?? true,
    rate,
    instances: count,
    owner: scene,
    warn: ctx.warn,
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
  // The canvas layer of `src: { canvas }`, found at the first frame (every layer exists then); null when missing.
  let canvas: CanvasLayerInstance | null | undefined
  const canvasImage = (): StickerAsset | undefined => {
    if (canvasId === undefined) return undefined
    if (canvas === undefined) {
      const found = ctx.layer?.(canvasId)
      canvas = isCanvasLayer(found) ? found : null
      if (!canvas) ctx.warn(`${path('src')}: no canvas layer "${canvasId}", nothing is painted.`)
    }
    return canvas && canvas.draws > 0 ? canvas.image : undefined
  }
  let side: Side = FrontSide
  let active = false
  let hadFace = false

  /** Shows instance `i` on face slot `face` (stable id `faceId`) this frame; false when it is not shown. */
  const place = (inst: Instance, i: number, face: number, faceId: number, frame: FrameContext): boolean => {
    // Chosen first, as for a sticker: a face gets its pick when it appears, shown or not.
    const asset = source.choose(i, face, faceId) ?? canvasImage()
    if (!asset || !visible.evaluate(face)) return false
    opacity.write(face, num, 0)
    const alpha = num[0]!
    if (!(alpha > 0)) return false
    const out = inst.positions.array as Float32Array
    if (!writeFaceMesh(frame.faces, face, out)) return false
    if (frame.mirrored) for (let v = 0; v < FACE_MESH_VERTICES; v++) out[v * 3] = -out[v * 3]!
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
    get active() {
      return active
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
      source.begin(frame, selected > 0 ? slots[0]! : NO_FACE, selected > 0 && !hadFace)
      active = false
      for (let i = 0; i < instances.length; i++) {
        const inst = instances[i]!
        const face = i < selected ? slots[i]! : -1
        const shown = face >= 0 && place(inst, i, face, ids[face]!, frame)
        inst.mesh.visible = shown
        inst.depth.visible = shown
        if (shown) active = true
      }
      source.end(frame)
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
    },
    dispose() {
      source.dispose()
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
  assets: stickerRefs,
  create: (decl, ctx) => createFaceTexture(decl, ctx),
}
