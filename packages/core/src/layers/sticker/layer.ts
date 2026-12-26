/**
 * The `sticker` layer type (spec §6.2, §6.3): an image, spritesheet or video on a quad attached to an anchor.
 *
 * One quad per selected face (`faces`), or a single one for `anchor: "screen"`. Each quad shows the layer's asset, or
 * with `{ pick }` the asset chosen for its face, kept while the face keeps its stable id: `(id − 1) mod n` with
 * `by: "face"`, a random draw when the face appears with `by: "random"`; a screen sticker picks for its first
 * selected face (id 0 while there is none). A `src` bound to a param (spec §8.1), or set by the script, gives the
 * asset instead (`compileContent`): none hides the quad. `size` is the
 * height in anchor units, the width follows the asset's aspect ratio; `scale` multiplies it (per axis with `[x, y, z]`).
 * Bindable properties (`visible`, `opacity`, `size`, `scale`, `offset`, `rotation`) are evaluated per face; `rate`
 * once per layer, for the first selected face.
 *
 * The choice of each quad's asset and the playback of spritesheets and videos are those of `source.ts`, shared with
 * `faceTexture`: playback starts from the first frame when the layer is activated and, for a face sticker, when the
 * first selected face appears after none was; a screen sticker only restarts at activation.
 *
 * `update` allocates nothing in the steady state.
 */
import type { TStickerLayer } from '@ouaf/spec'
import { Euler, Group, Matrix4, Mesh, PlaneGeometry, Quaternion, Vector3 } from 'three'
import type { AnchorFollow } from '../../anchors.ts'
import { NO_FACE, compileBinding, compileNumberBinding, type CompiledBinding, type NumberBinding } from '../../bindings/index.ts'
import { compileContent, type ContentBinding } from '../../engine/content.ts'
import { createPlacement } from '../../engine/draw-order.ts'
import { OuafError } from '../../engine/errors.ts'
import type { FrameContext, LayerContext, LayerDecl, LayerTypeImpl, ObjectLayer, ObjectPlacement } from '../../engine/layer-type.ts'
import { compileScale } from '../scale.ts'
import { isStickerAsset, type StickerAsset } from './assets.ts'
import { StickerMaterial, type BlendMode } from './material.ts'
import { instanceCount, selectFaces, type FacesSelector } from '../faces.ts'
import type { PickMode } from './select.ts'
import { StickerSource } from './source.ts'

export { VIDEO_IDLE_PAUSE_MS, VIDEO_SYNC_TOLERANCE } from './source.ts'

const DEG = Math.PI / 180

type Vec3 = readonly [number, number, number]

/**
 * The asset references of a sticker declaration: `src`, or every entry of `{ pick }`. A `src` bound to a parameter
 * has none of its own (the engine preloads the `map` values, `contentRefs`).
 */
export function stickerRefs(decl: LayerDecl): string[] {
  const src = (decl as unknown as TStickerLayer).src
  if (typeof src === 'string') return [src]
  return 'pick' in src ? [...src.pick] : []
}

export interface StickerOptions {
  /** Random draws in [0, 1) for `{ pick, by: "random" }`, one per face. Default: the seeded `ctx.random` (spec §12.5). */
  random?: () => number
  /**
   * What the quads show instead of the declaration's `src` (other object layers placed like stickers: `canvas`).
   * Several assets are picked from as with `{ pick, by: "face" }`.
   */
  assets?: readonly StickerAsset[]
}

/** One quad: the sticker shown for one selected face (or the screen). */
interface Instance {
  readonly mesh: Mesh<PlaneGeometry, StickerMaterial>
  /** Its place on the anchor, for the draw order (spec §7). */
  readonly placement: ObjectPlacement
}

export function createSticker(decl: LayerDecl, ctx: LayerContext, options: StickerOptions = {}): ObjectLayer {
  const d = decl as unknown as TStickerLayer
  const path = (name: string) => `${decl.id ? `layer "${decl.id}"` : 'sticker'}.${name}`

  const assets: readonly StickerAsset[] =
    options.assets ??
    stickerRefs(decl).map((ref) => {
      const value = ctx.assets.get(ref)
      if (!isStickerAsset(value)) throw new OuafError('asset', `Filter "${ctx.filterId}": asset "${ref}" is not an image, spritesheet or video, so a sticker cannot show it.`)
      return value
    })
  // `src` bound to a parameter, or set by the script (spec §8, §12.4).
  const content: ContentBinding<StickerAsset> | undefined = options.assets
    ? undefined
    : compileContent(d.src, { name: 'src', path: path('src'), accepts: isStickerAsset, what: 'an image, spritesheet or video' }, ctx)
  const by: PickMode = !options.assets && typeof d.src === 'object' && 'pick' in d.src && d.src.by === 'random' ? 'random' : 'face'

  const anchor = d.anchor ?? 'head'
  const screen = anchor === 'screen'
  const follow: AnchorFollow | 'auto' = d.follow ?? 'auto'
  const orientScreen = d.orient === 'screen'
  const faces: FacesSelector = d.faces ?? 'all'
  const blend: BlendMode = (d.blend as BlendMode | undefined) ?? 'normal'

  const env = ctx.bindings
  const visible: CompiledBinding<boolean> = compileBinding(d.visible ?? true, { type: 'boolean', fallback: true, path: path('visible'), name: 'visible' }, env)
  const opacity: NumberBinding = compileNumberBinding(d.opacity ?? 1, { fallback: 1, path: path('opacity'), name: 'opacity' }, env)
  const size: NumberBinding = compileNumberBinding(d.size ?? 1, { fallback: 1, path: path('size'), name: 'size' }, env)
  const scaleBinding = compileScale(d.scale ?? 1, path('scale'), ctx)
  const rate: NumberBinding = compileNumberBinding(d.rate ?? 1, { fallback: 1, path: path('rate'), name: 'rate' }, env)
  const offset: CompiledBinding<Vec3> = compileBinding(d.offset ?? [0, 0, 0], { type: 'vec3', fallback: [0, 0, 0], path: path('offset'), name: 'offset' }, env)
  const rotation: CompiledBinding<Vec3> = compileBinding(d.rotation ?? [0, 0, 0], { type: 'vec3', fallback: [0, 0, 0], path: path('rotation'), name: 'rotation' }, env)

  const root = new Group()
  root.name = decl.id ?? 'sticker'
  const geometry = new PlaneGeometry(1, 1)
  const count = screen ? 1 : instanceCount(faces, ctx.maxFaces)
  const instances: Instance[] = []
  for (let i = 0; i < count; i++) {
    const material = new StickerMaterial(blend)
    if (assets[0]) material.setAsset(assets[0])
    const mesh = new Mesh(geometry, material)
    mesh.matrixAutoUpdate = false
    mesh.frustumCulled = false
    mesh.visible = false
    root.add(mesh)
    instances.push({ mesh, placement: createPlacement(mesh, anchor) })
  }
  const source = new StickerSource({
    assets,
    content,
    by,
    random: options.random ?? ctx.random,
    loop: d.loop ?? true,
    autoplay: d.autoplay ?? true,
    rate,
    instances: count,
    owner: root,
    warn: ctx.warn,
  })

  // Per-frame scratch, allocated once.
  const slots = new Int32Array(Math.max(1, ctx.maxFaces))
  const ids = new Int32Array(Math.max(1, ctx.maxFaces))
  const sizes = new Float64Array(Math.max(1, ctx.maxFaces))
  const num = new Float64Array(6) // opacity, size, (unused), scale x, y, z
  const anchorMatrix = new Matrix4()
  const local = new Matrix4()
  const position = new Vector3()
  const scale = new Vector3()
  const euler = new Euler()
  const quaternion = new Quaternion()
  const anchorPosition = new Vector3()
  // A face was selected on the previous frame (face stickers): when none was, the first face to appear restarts
  // playback.
  let hadFace = false

  /**
   * Points `inst` (instance `i`) at what it shows for face slot `face`, of stable id `faceId`; false when there is
   * none (an asset parameter without a file, a value `map` does not list).
   */
  const choose = (inst: Instance, i: number, face: number, faceId: number): boolean => {
    const asset = source.choose(i, face, faceId)
    if (!asset) return false
    inst.mesh.material.setAsset(asset)
    return true
  }

  /** Places `inst` for face slot `face` (NO_FACE for the screen); false when it is not shown this frame. */
  const place = (inst: Instance, face: number, frame: FrameContext): boolean => {
    if (!visible.evaluate(face)) return false
    opacity.write(face, num, 0)
    size.write(face, num, 1)
    const alpha = num[0]!
    const height = num[1]!
    if (!(alpha > 0) || !(height > 0)) return false
    if (!scaleBinding.write(face, num, 3)) return false
    if (screen) frame.anchors.screen(anchorMatrix)
    else if (!frame.anchors.face(face, anchor, follow, anchorMatrix)) return false

    const material = inst.mesh.material
    const asset = material.asset!
    const aspect = asset.height > 0 ? asset.width / asset.height : 1
    const o = offset.evaluate(face)
    const r = rotation.evaluate(face)
    inst.placement.face = screen ? 0 : frame.anchors.id(face)
    inst.placement.z = o[2]
    quaternion.setFromEuler(euler.set(r[0] * DEG, r[1] * DEG, r[2] * DEG))
    const m = inst.mesh.matrix
    const sx = height * aspect * num[3]!
    const sy = height * num[4]!
    const sz = num[5]!
    if (orientScreen && !screen) {
      // Position from the anchor frame, orientation from the screen: T(anchor · offset) · S(anchor scale) · R · S(size × scale).
      anchorPosition.set(o[0], o[1], o[2]).applyMatrix4(anchorMatrix)
      const e = anchorMatrix.elements
      const unit = Math.sqrt(e[0]! * e[0]! + e[1]! * e[1]! + e[2]! * e[2]!)
      m.compose(anchorPosition, quaternion, scale.set(unit * sx, unit * sy, unit * sz))
    } else {
      local.compose(position.set(o[0], o[1], o[2]), quaternion, scale.set(sx, sy, sz))
      m.multiplyMatrices(anchorMatrix, local)
    }
    material.params.x = alpha < 1 ? alpha : 1
    if (asset.frames) material.setFrame(source.frameOf(asset))
    return true
  }

  return {
    kind: 'object',
    stage: d.overlay ? 'overlay' : 'objects',
    object: root,
    excludeFromCapture: d.overlay === true && d.excludeFromCapture === true,
    placements: instances.map((inst) => inst.placement),
    prepare(gpu) {
      // The engine compiles the quads (`object`); the images they are not showing yet are uploaded here.
      source.prepare(gpu)
    },
    update(frame) {
      const anchors = frame.anchors
      const tracked = frame.faces.count
      let selected = 0
      if (!screen && tracked > 0) {
        for (let i = 0; i < tracked && i < ids.length; i++) {
          ids[i] = anchors.id(i)
          if (faces === 'largest') apparentSize(anchors, i, anchorMatrix, sizes)
        }
        selected = selectFaces(faces, Math.min(tracked, ids.length), ids, sizes, slots)
      }
      // Bindings of a screen sticker, and the layer's rate, read the first selected face (or the first tracked one).
      const lead = selected > 0 ? slots[0]! : tracked > 0 ? 0 : NO_FACE
      // (Re)start from the first frame at activation, and when the first selected face appears after none was.
      source.begin(frame, lead, !screen && selected > 0 && !hadFace)
      for (let i = 0; i < instances.length; i++) {
        const inst = instances[i]!
        let shown = false
        if (screen) {
          shown = choose(inst, i, lead, lead === NO_FACE ? 0 : anchors.id(lead)) && place(inst, lead, frame)
        } else if (i < selected) {
          const face = slots[i]!
          shown = choose(inst, i, face, ids[face]!) && place(inst, face, frame)
        }
        inst.mesh.visible = shown
        const asset = inst.mesh.material.asset
        if (shown && asset) source.shown(asset)
      }
      source.end(frame)
      hadFace = selected > 0
    },
    suspend() {
      source.suspend()
    },
    dispose() {
      source.dispose()
      for (const inst of instances) inst.mesh.material.dispose()
      geometry.dispose()
      root.removeFromParent()
    },
  }
}

/** Writes `out[face]`, the apparent size of face slot `face`: its face unit over its distance (`faces: "largest"`). */
export function apparentSize(anchors: FrameContext['anchors'], face: number, scratch: Matrix4, out: Float64Array): void {
  out[face] = 0
  if (!anchors.face(face, 'eyes', 'rigid', scratch)) return
  const e = scratch.elements
  out[face] = Math.sqrt(e[0]! * e[0]! + e[1]! * e[1]! + e[2]! * e[2]!) / Math.max(1e-3, -e[14]!)
}

export const stickerLayerType: LayerTypeImpl = {
  type: 'sticker',
  assets: stickerRefs,
  create: (decl, ctx) => createSticker(decl, ctx),
}
