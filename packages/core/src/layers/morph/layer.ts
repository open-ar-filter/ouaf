/**
 * The `morph` layer type (spec §6.3): changes the shape of each selected face, a region around each of its anchors
 * moved by `offset` and scaled by `scale` (`field.ts`). The engine sums the moves of the stack's morphs, redraws the
 * image on the moved faces at the start of the `warp` stage (`pass.ts`) and places what follows on the drawn face
 * (spec §5.5).
 *
 * Bindable properties (`visible`, `opacity`, `center`, `radius`, `offset`, `scale`) are evaluated per face, so a
 * binding to that face's data (a blendshape) or a script's per-face value applies to it alone. `opacity` fades the
 * move (the engine multiplies it); `visible: false`, a radius or scale that is not positive, remove it.
 */
import type { TMorphLayer } from '@ouaf/spec'
import { Matrix4 } from 'three'
import { compileBinding, compileNumberBinding } from '../../bindings/compile.ts'
import { CANONICAL_ANCHOR_ORIGINS, type FaceAnchor } from '../../anchoring/anchor-matrix.ts'
import type { LayerContext, LayerDecl, MorphLayer } from '../../engine/layer-type.ts'
import { parseFacesSelector, selectFaces } from '../faces.ts'
import { compileFactors } from '../scale.ts'
import { MORPH_CENTER, MORPH_OFFSET, MORPH_RADIUS, MORPH_SCALE, MORPH_VALUES, addRegionMorph, morphAnchor, type MorphAnchor } from './field.ts'

type Vec3 = [number, number, number]
const ZERO: Vec3 = [0, 0, 0]

export function createMorphLayer(layer: LayerDecl, ctx: LayerContext): MorphLayer {
  const decl = layer as unknown as TMorphLayer
  const path = (name: string) => `${decl.id ? `layer "${decl.id}"` : 'morph'}.${name}`
  const names: readonly string[] = decl.anchor === undefined ? ['head'] : typeof decl.anchor === 'string' ? [decl.anchor] : decl.anchor
  const anchors: MorphAnchor[] = []
  for (const name of names) {
    // The validator refuses `screen`; an anchor a plugin adds has no place on the neutral face.
    if (Object.hasOwn(CANONICAL_ANCHOR_ORIGINS, name)) anchors.push(morphAnchor(name as FaceAnchor))
    else ctx.warn(`${ctx.filterId}: ${path('anchor')} "${name}" is not a face anchor of the face mesh: no region is placed on it.`)
  }
  const facesSelector = parseFacesSelector(decl.faces)

  const env = ctx.bindings
  const visible = compileBinding(decl.visible ?? true, { type: 'boolean', fallback: true, path: path('visible'), name: 'visible' }, env)
  const opacity = compileNumberBinding(decl.opacity ?? 1, { fallback: 1, path: path('opacity'), name: 'opacity' }, env)
  const center = compileBinding(decl.center ?? ZERO, { type: 'vec3', fallback: ZERO, path: path('center'), name: 'center' }, env)
  const offset = compileBinding(decl.offset ?? ZERO, { type: 'vec3', fallback: ZERO, path: path('offset'), name: 'offset' }, env)
  const radius = compileFactors(decl.radius ?? 1, path('radius'), 'radius', 1, ctx)
  const scale = compileFactors(decl.scale ?? 1, path('scale'), 'scale', 1, ctx)

  // Preallocated per-frame state.
  const values = new Float64Array(MORPH_VALUES)
  const ids = new Int32Array(ctx.maxFaces)
  const sizes = new Float64Array(ctx.maxFaces)
  const slots = new Int32Array(ctx.maxFaces)
  const selected = new Uint8Array(ctx.maxFaces)
  const matrix = new Matrix4()

  return {
    kind: 'morph',
    stage: 'warp',
    update(frame) {
      selected.fill(0)
      const count = Math.min(frame.faces.count, ctx.maxFaces)
      for (let i = 0; i < count; i++) {
        ids[i] = frame.anchors.id(i)
        sizes[i] = 0
        if (facesSelector === 'largest' && frame.anchors.face(i, 'head', 'rigid', matrix)) {
          // Apparent size: the face unit over the depth.
          const e = matrix.elements
          sizes[i] = Math.sqrt(e[0]! * e[0]! + e[1]! * e[1]! + e[2]! * e[2]!) / -e[14]!
        }
      }
      const n = selectFaces(facesSelector, count, ids, sizes, slots)
      for (let s = 0; s < n; s++) selected[slots[s]!] = 1
    },
    displace(face, out, weight) {
      const slot = face.slot
      if (anchors.length === 0 || selected[slot] !== 1 || !visible.evaluate(slot)) return false
      if (!radius.write(slot, values, MORPH_RADIUS) || !scale.write(slot, values, MORPH_SCALE)) return false
      opacity.write(slot, weight, 0)
      const c = center.evaluate(slot)
      values[MORPH_CENTER] = c[0]
      values[MORPH_CENTER + 1] = c[1]
      values[MORPH_CENTER + 2] = c[2]
      const o = offset.evaluate(slot)
      values[MORPH_OFFSET] = o[0]
      values[MORPH_OFFSET + 1] = o[1]
      values[MORPH_OFFSET + 2] = o[2]
      for (let a = 0; a < anchors.length; a++) addRegionMorph(out, anchors[a]!, face.mirrored, values)
      return true
    },
    dispose() {},
  }
}
