/**
 * The displacement field of a region morph (#50): the vertices of the face mesh around an anchor are translated
 * (`offset`) and scaled around the region's centre (`scale`), with the falloff of the `warp` layer.
 *
 * For a vertex at canonical position C (neutral face, head frame, face units), an anchor at A and
 * q = (C − A − center) / radius, component by component, the weight is w = (1 − |q|²)² inside the region and 0
 * outside, and the displacement w · (offset + (scale − 1) ⊙ B), where B is the vertex's position relative to the
 * centre. The weights are computed on the **neutral** face, so the region does not slide when the mouth opens.
 *
 * B is read on the neutral face too (`canonical`: the same field for every person and expression), or on the tracked
 * face (`live`: the person's own shape and expression are scaled, and landmark noise with them). Which one the format
 * keeps is decided on measurements (#50, amendment A4).
 *
 * Everything is in the head frame as seen on screen: on a mirrored display the canonical face is mirrored, so an
 * `offset` towards +x moves to the right of the screen either way.
 */
import { LANDMARK_ANCHORS, type LandmarkAnchor } from '../../anchors.ts'
import { CANONICAL_ANCHOR_ORIGINS, CANONICAL_EYE_DISTANCE, type FaceAnchor } from '../../anchoring/anchor-matrix.ts'
import { CANONICAL_MESH } from '../../anchoring/canonical-mesh.ts'
import { FACE_MESH_VERTICES } from '../../anchoring/face-mesh.ts'

/** Where the scale term reads a vertex's position: the neutral face, or the tracked one. */
export type MorphScaleOn = 'canonical' | 'live'

/** An anchor as a region morph uses it. */
export interface MorphAnchor {
  /** Its origin on the canonical face: head frame, face units, not mirrored. */
  readonly origin: readonly [number, number, number]
  /** The landmarks whose mean is its live origin; none for `head`. */
  readonly landmarks: readonly number[]
}

/** The morph anchor of a face anchor (spec §5.1). */
export function morphAnchor(name: FaceAnchor): MorphAnchor {
  const head = CANONICAL_ANCHOR_ORIGINS.head
  const p = CANONICAL_ANCHOR_ORIGINS[name]
  const k = CANONICAL_EYE_DISTANCE
  return {
    origin: [(p[0] - head[0]) / k, (p[1] - head[1]) / k, (p[2] - head[2]) / k],
    landmarks: name === 'head' ? [] : LANDMARK_ANCHORS[name as LandmarkAnchor],
  }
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
 * scale, 3 floats each (`MORPH_*`). `local`: the tracked vertices in the head frame (`FaceShape.local`), for a scale
 * on the live face; without it the scale reads the neutral face. Returns false, adding nothing, when the region is
 * empty (a radius that is not positive). Allocation-free.
 */
export function addRegionMorph(
  out: Float32Array,
  anchor: MorphAnchor,
  mirrored: boolean,
  values: ArrayLike<number>,
  local?: ArrayLike<number>,
): boolean {
  const rx = values[MORPH_RADIUS]!
  const ry = values[MORPH_RADIUS + 1]!
  const rz = values[MORPH_RADIUS + 2]!
  if (!(rx > 0 && ry > 0 && rz > 0)) return false
  const flip = mirrored ? -1 : 1
  // Centre of the region on the neutral face.
  const cx = flip * anchor.origin[0] + values[MORPH_CENTER]!
  const cy = anchor.origin[1] + values[MORPH_CENTER + 1]!
  const cz = anchor.origin[2] + values[MORPH_CENTER + 2]!
  // Centre on the live face: the mean of the anchor's landmarks, or the head origin.
  let lx = cx
  let ly = cy
  let lz = cz
  const marks = anchor.landmarks
  if (local && marks.length > 0) {
    lx = ly = lz = 0
    for (let m = 0; m < marks.length; m++) {
      const l = marks[m]! * 3
      lx += local[l]!
      ly += local[l + 1]!
      lz += local[l + 2]!
    }
    lx = lx / marks.length + values[MORPH_CENTER]!
    ly = ly / marks.length + values[MORPH_CENTER + 1]!
    lz = lz / marks.length + values[MORPH_CENTER + 2]!
  }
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
    if (local) {
      out[v] = out[v]! + w * (ox + sx * (local[v]! - lx))
      out[v + 1] = out[v + 1]! + w * (oy + sy * (local[v + 1]! - ly))
      out[v + 2] = out[v + 2]! + w * (oz + sz * (local[v + 2]! - lz))
    } else {
      out[v] = out[v]! + w * (ox + sx * dx)
      out[v + 1] = out[v + 1]! + w * (oy + sy * dy)
      out[v + 2] = out[v + 2]! + w * (oz + sz * dz)
    }
  }
  return true
}
