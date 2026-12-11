/**
 * The head beyond the face mesh: a skirt from the contour of the face (`FACE_OVAL`) to the back of an ellipsoid of an
 * average adult head in the `head` anchor frame (`HEAD_CENTER`, `HEAD_RADII`; about 15 cm wide, 23 cm high, 19 cm
 * deep). From each contour vertex, rings of points follow the meridian of the ellipsoid through it, down to the back
 * pole.
 *
 * Shared by the head occluder of `occlusion: "head"` (`layers/model/occluder.ts`) and the head part of a face texture
 * (`faceTexture.head`, `layers/face-texture/head.ts`, #264), so a model hidden behind the head sits on the head a
 * filter paints.
 *
 * Pure math, allocation-free.
 */
import { FACE_OVAL } from './face-mesh.ts'

/** Centre of the head ellipsoid in the `head` frame (face units). */
export const HEAD_CENTER: readonly [number, number, number] = [0, 0.1, -0.1]
/** Semi-axes of the head ellipsoid (face units): half width, half height, half depth. */
export const HEAD_RADII: readonly [number, number, number] = [1.15, 1.75, 1.4]

const [CX, CY, CZ] = HEAD_CENTER
const [RX, RY, RZ] = HEAD_RADII
const CONTOUR = FACE_OVAL.length

/**
 * Writes the rings of the skirt of one face into `out`, and returns true: `rings` rings of `FACE_OVAL.length` points
 * (3 floats each, ring after ring from `offset` × 3 floats, each in the order of `FACE_OVAL`). Ring `j` (1 to `rings`)
 * is at the fraction `j / steps` of each meridian, from the contour vertex (0) to the back pole (1).
 *
 * `mesh`: the positions of the face mesh (3 floats per vertex; only the contour is read) in the objects camera space,
 * as displayed. `head`: the face's `head` anchor matrix as displayed (column-major: its axes times the face unit, its
 * origin). `mesh` and `out` may be the same array when the rings are written after the mesh.
 *
 * `eased`: the contour of a face is not on the ellipsoid (the forehead stands 13 % outside it, the chin 60 %). When
 * false, every ring is on the ellipsoid, and the skirt steps in from the contour to its first ring (the occluder: it
 * must stay inside the head). When true, the distance to the ellipsoid's centre eases from the contour's to the
 * ellipsoid's along the meridian, (1 − t)², so the surface leaves the face without a ledge (a painted head).
 *
 * Returns false, with `out` untouched, when the head frame is degenerate.
 */
export function writeHeadSkirt(
  mesh: ArrayLike<number>,
  head: ArrayLike<number>,
  rings: number,
  steps: number,
  eased: boolean,
  out: Float32Array,
  offset: number,
): boolean {
  return writeSkirt(mesh, FACE_OVAL, 0, CONTOUR, head, rings, steps, eased, out, offset)
}

/**
 * The skirt from any line of points round the face (`writeHeadSkirt` reads the contour vertices of the face mesh):
 * `count` points read from `start`, point `i` at vertex `indices[i]` or, without `indices`, at vertex `first + i` (3
 * floats each, in the objects camera space, as displayed). Rings of `count` points, as `writeHeadSkirt` writes them.
 */
export function writeSkirt(
  start: ArrayLike<number>,
  indices: ArrayLike<number> | null,
  first: number,
  count: number,
  head: ArrayLike<number>,
  rings: number,
  steps: number,
  eased: boolean,
  out: Float32Array,
  offset: number,
): boolean {
  // The head frame: columns 0–2 are its axes times the face unit (cm), column 3 its origin.
  const ax = head[0]!, ay = head[1]!, az = head[2]!
  const bx = head[4]!, by = head[5]!, bz = head[6]!
  const cx = head[8]!, cy = head[9]!, cz = head[10]!
  const tx = head[12]!, ty = head[13]!, tz = head[14]!
  const unit2 = ax * ax + ay * ay + az * az
  if (!(unit2 > 1e-12)) return false
  // Ellipsoid coordinates: polar angle α from the front pole, longitude θ around the head's z axis.
  for (let i = 0; i < count; i++) {
    const o = (indices ? indices[i]! : first + i) * 3
    const dx = start[o]! - tx, dy = start[o + 1]! - ty, dz = start[o + 2]! - tz
    // Head frame (face units), then the ellipsoid's unit sphere.
    const qx = ((ax * dx + ay * dy + az * dz) / unit2 - CX) / RX
    const qy = ((bx * dx + by * dy + bz * dz) / unit2 - CY) / RY
    const qz = ((cx * dx + cy * dy + cz * dz) / unit2 - CZ) / RZ
    const r = Math.sqrt(qx * qx + qy * qy + qz * qz)
    const alpha = r > 1e-6 ? Math.acos(Math.max(-1, Math.min(1, qz / r))) : 0
    const theta = Math.atan2(qy, qx)
    const cosT = Math.cos(theta)
    const sinT = Math.sin(theta)
    const extra = eased && r > 1e-6 ? r - 1 : 0
    for (let j = 1; j <= rings; j++) {
      const t = j / steps
      const a = alpha + (Math.PI - alpha) * t
      const rho = 1 + extra * (1 - t) * (1 - t)
      const s = Math.sin(a) * rho
      const lx = CX + RX * s * cosT
      const ly = CY + RY * s * sinT
      const lz = CZ + RZ * Math.cos(a) * rho
      const v = (offset + (j - 1) * count + i) * 3
      out[v] = tx + ax * lx + bx * ly + cx * lz
      out[v + 1] = ty + ay * lx + by * ly + cy * lz
      out[v + 2] = tz + az * lx + bz * ly + cz * lz
    }
  }
  return true
}
