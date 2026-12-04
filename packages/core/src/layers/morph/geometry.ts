/**
 * Geometry of the morph pass (#50): for one face, what is drawn so that the image follows the morphed face mesh
 * without a seam, a hole or a ghost of the original face.
 *
 * Vertices carry two positions on screen: where they are **drawn**, and their **source**, where the image they show
 * is in the input. The source is homogeneous: the shader divides its interpolated x, y by its w (projective
 * texturing), so the image follows the surface in perspective, and a vertex that does not move shows exactly the
 * pixels it covers, inside triangles too.
 *
 * Positions are divided by their depth here, not by the GPU (drawn: x, y, z in normalized device coordinates, w = 1;
 * source: x, y times the ratio of the tracked depth to the drawn one, and that ratio as w). The result is the same
 * as interpolating clip-space positions, but for a triangle that does not move the ratio is exactly 1 and the texture
 * coordinates are the fragment's own, to the last bit: interpolating coordinates of the size of the depth loses a
 * few hundredths of a pixel, enough to change sharp edges by several levels.
 *
 * - **Mesh**: the 468 vertices of the face mesh, drawn at their morphed positions, their source at the tracked ones.
 * - **Silhouette**: the convex hull, on screen, of the tracked mesh. Its vertices are mesh vertices.
 * - **Skirt**: a ring around the hull, at `width` from it, away from its centre. Ring vertices never move (drawn =
 *   source), so the outer edge matches the input pixel for pixel. The triangles between the hull and the ring stretch
 *   or compress the surroundings of the face when the silhouette moves, as a 2D warp does. The width grows with the
 *   largest move of the silhouette.
 * - **Fill**: a fan from the hull's centre to its vertices, at their drawn positions. It covers whatever the morphed
 *   mesh no longer does inside the silhouette (a nose pulled in, seen in profile), so the original face never shows.
 *
 * The skirt and the fill are drawn first, without depth; the mesh over them with a depth test (`pass.ts`).
 *
 * The hull is taken on screen rather than on the face's own contour (`FACE_OVAL`): turned, the silhouette of a face
 * is made of inner vertices (nose ridge, lips, brow), and a ring in the face plane is seen edge-on.
 *
 * Pure math, allocation-free once constructed.
 */
import { FACE_MESH_VERTICES } from '../../anchoring/face-mesh.ts'

/** Most vertices of a silhouette: a hull with more is thinned (the hull of a face has about 40). */
export const MAX_HULL = 96
/** Vertices of one face: the mesh, the ring, the centre of the fill. */
export const MORPH_VERTICES = FACE_MESH_VERTICES + MAX_HULL + 1
/** Most indices of the skirt and fill of one face: two skirt triangles and one fill triangle per hull edge. */
export const MAX_SKIRT_INDICES = MAX_HULL * 9
/** Least width of the skirt, in face units (provisional, #50). */
export const SKIRT_MIN_WIDTH = 0.5
/** Width of the skirt relative to the largest move of a silhouette vertex on screen (provisional, #50). */
export const SKIRT_GROWTH = 1.5

const RING = FACE_MESH_VERTICES
const CENTRE = FACE_MESH_VERTICES + MAX_HULL

export class MorphGeometry {
  /** Where the vertices are drawn: `MORPH_VERTICES` × 4 (normalized device coordinates, w = 1). */
  readonly drawn = new Float32Array(MORPH_VERTICES * 4)
  /** Where the image the vertices show is: `MORPH_VERTICES` × 4 (x, y homogeneous, z unused, w). */
  readonly source = new Float32Array(MORPH_VERTICES * 4)
  /** Triangles of the skirt and the fill; `indexCount` of them are valid. */
  readonly index = new Uint16Array(MAX_SKIRT_INDICES)
  indexCount = 0
  /** Mesh vertices of the silhouette, counter-clockwise on screen (y up); `hullCount` of them are valid. */
  readonly hull = new Uint16Array(MAX_HULL)
  hullCount = 0
  // In a typed array: a fraction stored in a field of the object would be boxed.
  #width = new Float64Array(1)

  // Tracked and drawn positions on screen, in pixels from the centre (x right, y up).
  #tx = new Float64Array(FACE_MESH_VERTICES)
  #ty = new Float64Array(FACE_MESH_VERTICES)
  #dx = new Float64Array(FACE_MESH_VERTICES)
  #dy = new Float64Array(FACE_MESH_VERTICES)
  #walk = new Uint16Array(FACE_MESH_VERTICES + 1)
  #candidates = new Uint16Array(FACE_MESH_VERTICES)

  /**
   * Packs one face. `tracked` and `drawn`: its mesh in camera space (468 × 3, `FaceShape`); `head`: its head anchor
   * matrix, whose axes give the face unit; `projection`: the objects camera's projection matrix (column-major);
   * `width`, `height`: the render size in pixels. Returns false, with nothing to draw, when a vertex is not in front
   * of the camera or not finite.
   */
  pack(
    tracked: ArrayLike<number>,
    drawn: ArrayLike<number>,
    head: ArrayLike<number>,
    projection: ArrayLike<number>,
    width: number,
    height: number,
  ): boolean {
    this.indexCount = 0
    this.hullCount = 0
    const e = projection
    const halfW = width / 2
    const halfH = height / 2
    const tx = this.#tx
    const ty = this.#ty
    const dx = this.#dx
    const dy = this.#dy
    const outD = this.drawn
    const outS = this.source
    let sum = 0
    for (let i = 0; i < FACE_MESH_VERTICES; i++) {
      const p = i * 3
      const o = i * 4
      // Tracked position, through the camera.
      let x = tracked[p]!
      let y = tracked[p + 1]!
      let z = tracked[p + 2]!
      const sw = e[3]! * x + e[7]! * y + e[11]! * z + e[15]!
      if (!(sw > 1e-6)) return false
      const sx = (e[0]! * x + e[4]! * y + e[8]! * z + e[12]!) / sw
      const sy = (e[1]! * x + e[5]! * y + e[9]! * z + e[13]!) / sw
      // Drawn position.
      x = drawn[p]!
      y = drawn[p + 1]!
      z = drawn[p + 2]!
      const cw = e[3]! * x + e[7]! * y + e[11]! * z + e[15]!
      if (!(cw > 1e-6)) return false
      const cx = (e[0]! * x + e[4]! * y + e[8]! * z + e[12]!) / cw
      const cy = (e[1]! * x + e[5]! * y + e[9]! * z + e[13]!) / cw
      outD[o] = cx
      outD[o + 1] = cy
      outD[o + 2] = (e[2]! * x + e[6]! * y + e[10]! * z + e[14]!) / cw
      outD[o + 3] = 1
      // The source in homogeneous coordinates relative to the drawn depth: interpolated across the screen then
      // divided, it is the perspective-correct image of the tracked surface.
      const ratio = sw / cw
      outS[o] = sx * ratio
      outS[o + 1] = sy * ratio
      outS[o + 2] = 0
      outS[o + 3] = ratio
      tx[i] = sx * halfW
      ty[i] = sy * halfH
      dx[i] = cx * halfW
      dy[i] = cy * halfH
      sum += sx + sy + cx + cy + outD[o + 2]! + ratio
    }
    if (!(sum - sum === 0) || !(halfW > 0 && halfH > 0)) return false

    const n = this.#hull()
    if (n < 3) return false

    // Centre of the silhouette, tracked and drawn.
    const hull = this.hull
    let mx = 0
    let my = 0
    let ex = 0
    let ey = 0
    for (let j = 0; j < n; j++) {
      const v = hull[j]!
      mx += tx[v]!
      my += ty[v]!
      ex += dx[v]!
      ey += dy[v]!
    }
    mx /= n
    my /= n
    ex /= n
    ey /= n

    // The ring is placed around the silhouette half-way between its tracked and its drawn place, at a width that
    // grows with its largest move: it then stays clear of both, whatever the direction of the move (a face that slides
    // sideways as much as one that grows), and no skirt triangle flips.
    let move = 0
    for (let j = 0; j < n; j++) {
      const v = hull[j]!
      const sx = dx[v]! - tx[v]!
      const sy = dy[v]! - ty[v]!
      const m = sx * sx + sy * sy
      if (m > move) move = m
    }
    // Size of a face unit on screen at the face: the length of a head axis (cm), through the projection, at the depth
    // of the nose tip. (Computed here: a fraction passed as an argument may be boxed.)
    const axis = Math.sqrt(head[0]! * head[0]! + head[1]! * head[1]! + head[2]! * head[2]!)
    const depth = -tracked[5]!
    const unit = depth > 0 ? ((axis * e[5]!) / depth) * halfH : 0
    const min = SKIRT_MIN_WIDTH * unit
    const grown = SKIRT_GROWTH * Math.sqrt(move)
    const skirt = grown > min ? grown : min
    this.#width[0] = skirt
    const cx = (mx + ex) / 2
    const cy = (my + ey) / 2

    const index = this.index
    let k = 0
    for (let j = 0; j < n; j++) {
      const v = hull[j]!
      const px = (tx[v]! + dx[v]!) / 2
      const py = (ty[v]! + dy[v]!) / 2
      const rx = px - cx
      const ry = py - cy
      const r = Math.sqrt(rx * rx + ry * ry)
      const s = r > 0 ? skirt / r : 0
      const o = (RING + j) * 4
      const x = (px + rx * s) / halfW
      const y = (py + ry * s) / halfH
      outD[o] = outS[o] = x
      outD[o + 1] = outS[o + 1] = y
      outD[o + 2] = outS[o + 2] = 0
      outD[o + 3] = outS[o + 3] = 1
      const next = j + 1 < n ? j + 1 : 0
      const vn = hull[next]!
      // Skirt: the quad between the hull edge and the ring.
      index[k++] = v
      index[k++] = RING + next
      index[k++] = vn
      index[k++] = v
      index[k++] = RING + j
      index[k++] = RING + next
      // Fill: the fan from the centre.
      index[k++] = CENTRE
      index[k++] = v
      index[k++] = vn
    }
    const c = CENTRE * 4
    outS[c] = mx / halfW
    outS[c + 1] = my / halfH
    outD[c] = ex / halfW
    outD[c + 1] = ey / halfH
    outD[c + 2] = outS[c + 2] = 0
    outD[c + 3] = outS[c + 3] = 1
    this.indexCount = k
    this.hullCount = n
    return true
  }

  /** Width of the skirt of the last face packed, in pixels. */
  get width(): number {
    return this.#width[0]!
  }

  /** Convex hull of the tracked vertices on screen (gift wrapping), counter-clockwise; returns its size. */
  #hull(): number {
    const tx = this.#tx
    const ty = this.#ty
    const walk = this.#walk
    const candidates = this.#candidates
    // The extreme vertices are on the hull; a vertex strictly inside their quadrilateral cannot be (Akl–Toussaint).
    // That leaves about a third of the vertices to wrap.
    let left = 0
    let right = 0
    let low = 0
    let high = 0
    for (let i = 1; i < FACE_MESH_VERTICES; i++) {
      if (tx[i]! < tx[left]! || (tx[i] === tx[left] && ty[i]! < ty[left]!)) left = i
      if (tx[i]! > tx[right]!) right = i
      if (ty[i]! < ty[low]!) low = i
      if (ty[i]! > ty[high]!) high = i
    }
    const lx = tx[left]!
    const ly = ty[left]!
    const bx = tx[low]!
    const by = ty[low]!
    const rx = tx[right]!
    const ry = ty[right]!
    const hx = tx[high]!
    const hy = ty[high]!
    let count = 0
    for (let i = 0; i < FACE_MESH_VERTICES; i++) {
      const x = tx[i]!
      const y = ty[i]!
      // Counter-clockwise quadrilateral left → low → right → high: inside is on the left of each side.
      const inside =
        (bx - lx) * (y - ly) - (by - ly) * (x - lx) > 0 &&
        (rx - bx) * (y - by) - (ry - by) * (x - bx) > 0 &&
        (hx - rx) * (y - ry) - (hy - ry) * (x - rx) > 0 &&
        (lx - hx) * (y - hy) - (ly - hy) * (x - hx) > 0
      if (!inside) candidates[count++] = i
    }
    // Start: the leftmost vertex (the lowest on a tie), which is on the hull.
    const start = left
    let n = 0
    let current = start
    do {
      walk[n++] = current
      // The next vertex has every other one on its left; among aligned ones, the farthest.
      let next = candidates[0] === current ? candidates[1]! : candidates[0]!
      for (let c = 0; c < count; c++) {
        const i = candidates[c]!
        if (i === current || i === next) continue
        const ax = tx[next]! - tx[current]!
        const ay = ty[next]! - ty[current]!
        const px = tx[i]! - tx[current]!
        const py = ty[i]! - ty[current]!
        const cross = ax * py - ay * px
        if (cross < 0 || (cross === 0 && px * px + py * py > ax * ax + ay * ay)) next = i
      }
      current = next
    } while (current !== start && n < FACE_MESH_VERTICES)
    if (current !== start) return 0 // degenerate input (every vertex at one point): no silhouette
    // Thinned evenly when it has more vertices than the ring holds: still a convex polygon.
    const hull = this.hull
    if (n <= MAX_HULL) {
      for (let j = 0; j < n; j++) hull[j] = walk[j]!
      return n
    }
    for (let j = 0; j < MAX_HULL; j++) hull[j] = walk[Math.floor((j * n) / MAX_HULL)]!
    return MAX_HULL
  }
}
