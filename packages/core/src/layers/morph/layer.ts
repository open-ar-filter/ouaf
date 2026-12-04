/**
 * The `morph` layer type (spec §6.3): changes the shape of each selected face, a region around each of its anchors
 * moved by `offset` and scaled by `scale` (`field.ts`). The engine sums the moves of the stack's morphs, redraws the
 * image on the moved faces at the start of the `warp` stage (`pass.ts`) and places what follows on the drawn face
 * (spec §5.5).
 *
 * Bindable properties (`center`, `radius`, `offset`, `scale`) are evaluated per face, so a binding to that face's data
 * (a blendshape) or a script's per-face value applies to it alone; a radius or scale that is not positive removes the
 * move. The engine applies `faces`, `visible` and `opacity` (`engine/morph-host.ts`), as for every face morph.
 */
import type { TMorphLayer } from '@ouaf/spec'
import { compileBinding } from '../../bindings/compile.ts'
import { CANONICAL_ANCHOR_ORIGINS, type FaceAnchor } from '../../anchoring/anchor-matrix.ts'
import type { LayerContext, LayerDecl, MorphLayer } from '../../engine/layer-type.ts'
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

  const env = ctx.bindings
  const center = compileBinding(decl.center ?? ZERO, { type: 'vec3', fallback: ZERO, path: path('center'), name: 'center' }, env)
  const offset = compileBinding(decl.offset ?? ZERO, { type: 'vec3', fallback: ZERO, path: path('offset'), name: 'offset' }, env)
  const radius = compileFactors(decl.radius ?? 1, path('radius'), 'radius', 1, ctx)
  const scale = compileFactors(decl.scale ?? 1, path('scale'), 'scale', 1, ctx)

  // Preallocated per-frame state.
  const values = new Float64Array(MORPH_VALUES)

  return {
    kind: 'morph',
    stage: 'warp',
    update() {},
    displace(face, out) {
      const slot = face.slot
      if (anchors.length === 0) return false
      if (!radius.write(slot, values, MORPH_RADIUS) || !scale.write(slot, values, MORPH_SCALE)) return false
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
