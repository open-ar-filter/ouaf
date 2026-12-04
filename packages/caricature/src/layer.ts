/**
 * The `caricature` layer (a face morph, spec §14): moves each selected face by `amount` × the person's mean difference
 * from the neutral face (`mean-face.ts`), so that what makes the face recognisable is exaggerated, while expressions
 * and tracking noise are not. The engine applies `faces`, `visible` and `opacity`, sums the move with the stack's
 * other morphs and limits it (spec §6.3).
 */
import { compileNumberBinding, type LayerContext, type LayerDecl, type MorphLayer } from '@ouaf/core'
import { MeanFaces } from './mean-face.ts'

export function createCaricatureLayer(decl: LayerDecl, ctx: LayerContext): MorphLayer {
  const path = typeof decl.id === 'string' ? `layer "${decl.id}".amount` : 'caricature.amount'
  const amount = compileNumberBinding(decl.amount ?? 1, { fallback: 1, path, name: 'amount' }, ctx.bindings)
  const means = new MeanFaces(ctx.maxFaces)
  const values = new Float64Array(2)
  return {
    kind: 'morph',
    stage: 'warp',
    update() {},
    displace(face, out) {
      // Learnt whatever the amount, so that raising it shows a face already known.
      const slot = means.learn(face, values)
      // Nothing learnt yet (the face has only been seen turned away): no mean to exaggerate.
      if (!(values[0]! > 0)) return false
      amount.write(face.slot, values, 1)
      const gain = values[1]!
      if (!(gain !== 0)) return false
      means.writeMove(slot, gain, face.mirrored, out)
      return true
    },
    reset() {
      means.reset()
    },
    dispose() {},
  }
}
