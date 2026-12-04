/**
 * The displacement field of a region morph (#50): the vertices of the face mesh around an anchor are translated
 * (`offset`) and scaled around the region's centre (`scale`), with the falloff of the `warp` layer.
 *
 * For a vertex at canonical position C (neutral face, head frame, face units), an anchor at A and
 * q = (C − A − center) / radius, component by component, the weight is w = (1 − |q|²)² inside the region and 0
 * outside, and the displacement w · (offset + (scale − 1) ⊙ (C − A − center)) (spec §6.3). Both are computed on the
 * **neutral** face: the region does not slide when the mouth opens, and the field is the same for every person and
 * expression (#50, amendment A4 decided on the neutral face).
 *
 * Everything is in the head frame as seen on screen: on a mirrored display the canonical face is mirrored, so an
 * `offset` towards +x moves to the right of the screen either way.
 */
import { CANONICAL_ANCHOR_ORIGINS, CANONICAL_EYE_DISTANCE, type FaceAnchor } from '../../anchoring/anchor-matrix.ts'
import { CANONICAL_MESH } from '../../anchoring/canonical-mesh.ts'
import { FACE_MESH_VERTICES } from '../../anchoring/face-mesh.ts'

/** An anchor as a region morph uses it. */
export interface MorphAnchor {
  /** Its origin on the canonical face: head frame, face units, not mirrored. */
  readonly origin: readonly [number, number, number]
}

/** The morph anchor of a face anchor (spec §5.1). */
export function morphAnchor(name: FaceAnchor): MorphAnchor {
  const head = CANONICAL_ANCHOR_ORIGINS.head
  const p = CANONICAL_ANCHOR_ORIGINS[name]
  const k = CANONICAL_EYE_DISTANCE
  return { origin: [(p[0] - head[0]) / k, (p[1] - head[1]) / k, (p[2] - head[2]) / k] }
}

/** Offset of `center` in the values of a region morph (3 floats: x, y, z). */
export const MORPH_CENTER = 0
/** Offset of `radius` in the values of a region morph (3 floats: an ellipsoid). */
export const MORPH_RADIUS = 3
/** Offset of `offset` in the values of a region morph (3 floats). */
export const MORPH_OFFSET = 6
/** Offset of `scale` in the values of a region morph (3 floats). */
export const MORPH_SCALE = 9
/** Length of the values of a region morph. */
export const MORPH_VALUES = 12

/**
 * Adds to `out` (468 × 3 floats) the displacement of one region around `anchor`. `values`: center, radius, offset and
 * scale, 3 floats each (`MORPH_*`). Returns false, adding nothing, when the region is empty (a radius that is not
 * positive). Allocation-free.
 */
export function addRegionMorph(out: Float32Array, anchor: MorphAnchor, mirrored: boolean, values: ArrayLike<number>): boolean {
  const rx = values[MORPH_RADIUS]!
  const ry = values[MORPH_RADIUS + 1]!
  const rz = values[MORPH_RADIUS + 2]!
  if (!(rx > 0 && ry > 0 && rz > 0)) return false
  const flip = mirrored ? -1 : 1
  // Centre of the region on the neutral face.
  const cx = flip * anchor.origin[0] + values[MORPH_CENTER]!
  const cy = anchor.origin[1] + values[MORPH_CENTER + 1]!
  const cz = anchor.origin[2] + values[MORPH_CENTER + 2]!
  const ox = values[MORPH_OFFSET]!
  const oy = values[MORPH_OFFSET + 1]!
  const oz = values[MORPH_OFFSET + 2]!
  const sx = values[MORPH_SCALE]! - 1
  const sy = values[MORPH_SCALE + 1]! - 1
  const sz = values[MORPH_SCALE + 2]! - 1
  const C = CANONICAL_MESH
  for (let i = 0; i < FACE_MESH_VERTICES; i++) {
    const v = i * 3
    const dx = flip * C[v]! - cx
    const dy = C[v + 1]! - cy
    const dz = C[v + 2]! - cz
    const qx = dx / rx
    const qy = dy / ry
    const qz = dz / rz
    const r2 = qx * qx + qy * qy + qz * qz
    if (!(r2 < 1)) continue
    // The falloff of `warp` (`warp-math.ts`), written out: a call returning a fraction may box it.
    const f = 1 - r2
    const w = f * f
    out[v] = out[v]! + w * (ox + sx * dx)
    out[v + 1] = out[v + 1]! + w * (oy + sy * dy)
    out[v + 2] = out[v + 2]! + w * (oz + sz * dz)
  }
  return true
}
