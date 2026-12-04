/**
 * What the engine adds to every face morph (spec §14), the built-in `morph` and the plugins' alike: the common
 * properties of its declaration. `faces` (spec §5.4) selects the faces each frame, `visible` and `opacity` (spec §6.1)
 * are evaluated per face; `opacity` fades the move. The layer itself only writes its move (`MorphLayer.displace`).
 *
 * Allocation-free per frame.
 */
import { Matrix4 } from 'three'
import { compileBinding, compileNumberBinding } from '../bindings/compile.ts'
import { parseFacesSelector, selectFaces } from '../layers/faces.ts'
import type { FrameContext, LayerContext, LayerDecl, MorphFace, MorphLayer } from './layer-type.ts'

/** A morph layer as the engine sums it: its move for a face, and the opacity of that face in `opacity[0]`. */
export interface HostedMorph {
  readonly layer: MorphLayer
  update(frame: FrameContext): void
  /**
   * Writes the layer's move of face `face` into `out` (zeroed by the caller) and its opacity into `opacity[0]`.
   * False when the face is not selected, hidden, at opacity 0, or when the layer adds nothing to it.
   */
  displace(face: MorphFace, out: Float32Array, opacity: Float64Array): boolean
}

export function hostMorph(layer: MorphLayer, decl: LayerDecl, ctx: LayerContext): HostedMorph {
  const path = (name: string) => `${typeof decl.id === 'string' ? `layer "${decl.id}"` : decl.type}.${name}`
  const env = ctx.bindings
  const visible = compileBinding(decl.visible ?? true, { type: 'boolean', fallback: true, path: path('visible'), name: 'visible' }, env)
  const opacity = compileNumberBinding(decl.opacity ?? 1, { fallback: 1, path: path('opacity'), name: 'opacity' }, env)
  const selector = parseFacesSelector(decl.faces)
  const ids = new Int32Array(ctx.maxFaces)
  const sizes = new Float64Array(ctx.maxFaces)
  const slots = new Int32Array(ctx.maxFaces)
  const selected = new Uint8Array(ctx.maxFaces)
  const matrix = new Matrix4()
  return {
    layer,
    update(frame) {
      selected.fill(0)
      const count = Math.min(frame.faces.count, ctx.maxFaces)
      for (let i = 0; i < count; i++) {
        ids[i] = frame.anchors.id(i)
        sizes[i] = 0
        if (selector === 'largest' && frame.anchors.face(i, 'head', 'rigid', matrix)) {
          // Apparent size: the face unit over the depth.
          const e = matrix.elements
          sizes[i] = Math.sqrt(e[0]! * e[0]! + e[1]! * e[1]! + e[2]! * e[2]!) / -e[14]!
        }
      }
      const n = selectFaces(selector, count, ids, sizes, slots)
      for (let s = 0; s < n; s++) selected[slots[s]!] = 1
      layer.update(frame)
    },
    displace(face, out, weight) {
      const slot = face.slot
      if (selected[slot] !== 1 || !visible.evaluate(slot)) return false
      opacity.write(slot, weight, 0)
      if (!(weight[0]! > 0)) return false
      return layer.displace(face, out)
    },
  }
}
