/**
 * The head beyond the face, for layers painted on it: the mesh of the skirt (`head-skirt.ts`) a `faceTexture` paints
 * its `head` image on (#264), and its texture coordinates, the **head UV template**.
 *
 * The mesh: `HEAD_RINGS + 1` rings of `HEAD_COLUMNS` vertices. Ring 0 is the contour of the face mesh, with
 * `HEAD_SUBDIVISIONS - 1` points on each edge between two contour vertices (the edges of the face mesh, so the head
 * meets the face exactly); the last ring is the back pole (its vertices are one point of the head), and ring `j` is
 * at `j / HEAD_RINGS` of the meridians between them, on the eased skirt. The extra meridians and the rings make the
 * outline of the head round: with one meridian per contour vertex, its top was a polygon with a peak above the
 * middle of the forehead.
 *
 * The template shows the head from the front, opened flat around the face, like the face template it continues (u
 * right, v down, the person's right on the left):
 * - the face is the hole in the middle: its contour is the contour of the face template (`FACE_MESH_UVS` of
 *   `FACE_OVAL`), scaled by `HEAD_UV_FACE_SCALE` around `HEAD_UV_FACE_CENTER` and moved to the centre of the image;
 * - from each contour vertex, a straight spoke runs away from the centre of the image to the circle inscribed in it
 *   (radius 0.5): the meridian from that vertex to the back of the head, at a constant pace. The whole circle is the
 *   back pole.
 * So the forehead and the top of the head are above the hole, the temples and the ears on its sides, the jaw and the
 * neck below, the back of the head around them all; nothing is cut by a seam.
 */
import { FACE_OVAL } from './face-mesh.ts'
import { FACE_MESH_UVS } from './face-uv.ts'
import { writeSkirt } from './head-skirt.ts'

/** Rings of the head mesh beyond the contour of the face; the last one is the back pole. */
export const HEAD_RINGS = 24
/** Meridians of the head mesh per edge of the face contour. */
export const HEAD_SUBDIVISIONS = 4
/** Meridians of the head mesh: the vertices of a ring. */
export const HEAD_COLUMNS = FACE_OVAL.length * HEAD_SUBDIVISIONS
/** Vertices of the head mesh: `HEAD_RINGS + 1` rings of `HEAD_COLUMNS` vertices. */
export const HEAD_VERTICES = HEAD_COLUMNS * (HEAD_RINGS + 1)
/** The point of the face template that is the centre of the head template. */
export const HEAD_UV_FACE_CENTER: readonly [number, number] = [0.5, 0.53]
/** Size of the face contour in the head template, relative to the face template. */
export const HEAD_UV_FACE_SCALE = 0.4

const CONTOUR = FACE_OVAL.length

/**
 * Texture coordinates of the head template for contour position `i` (an index in `FACE_OVAL`, or between two: 2.5 is
 * halfway along the edge from contour vertex 2 to 3) at the fraction `t` of its meridian (0 on the contour of the
 * face, 1 at the back pole): u, or v when `axis` is 1.
 */
export function headUv(i: number, t: number, axis: 0 | 1): number {
  const k = Math.floor(i)
  const s = i - k
  const a = FACE_OVAL[k % CONTOUR]! * 2
  const b = FACE_OVAL[(k + 1) % CONTOUR]! * 2
  const dx = FACE_MESH_UVS[a]! + (FACE_MESH_UVS[b]! - FACE_MESH_UVS[a]!) * s - HEAD_UV_FACE_CENTER[0]
  const dy = FACE_MESH_UVS[a + 1]! + (FACE_MESH_UVS[b + 1]! - FACE_MESH_UVS[a + 1]!) * s - HEAD_UV_FACE_CENTER[1]
  const d = axis === 0 ? dx : dy
  const inner = d * HEAD_UV_FACE_SCALE
  const outer = (d / Math.hypot(dx, dy)) * 0.5
  return 0.5 + inner + (outer - inner) * t
}

/** Texture coordinates of the head mesh vertices: u, v (v down, as in the image file) for each, ring after ring. */
export const HEAD_UVS: Readonly<Float32Array> = (() => {
  const out = new Float32Array(HEAD_VERTICES * 2)
  for (let j = 0; j <= HEAD_RINGS; j++) {
    for (let c = 0; c < HEAD_COLUMNS; c++) {
      const o = (j * HEAD_COLUMNS + c) * 2
      out[o] = headUv(c / HEAD_SUBDIVISIONS, j / HEAD_RINGS, 0)
      out[o + 1] = headUv(c / HEAD_SUBDIVISIONS, j / HEAD_RINGS, 1)
    }
  }
  return out
})()

/**
 * Triangles of the head mesh, wound like the face mesh (counter-clockwise seen from outside the head), their vertex
 * indices starting at `base`. The last ring being one point, the triangles that would lie in it are left out.
 */
export function headTriangles(base = 0): Uint16Array {
  const out = new Uint16Array(HEAD_COLUMNS * (2 * HEAD_RINGS - 1) * 3)
  const at = (j: number, c: number) => base + j * HEAD_COLUMNS + c
  let k = 0
  for (let c = 0; c < HEAD_COLUMNS; c++) {
    const n = (c + 1) % HEAD_COLUMNS
    for (let j = 0; j < HEAD_RINGS; j++) {
      out[k++] = at(j, c)
      out[k++] = at(j, n)
      out[k++] = at(j + 1, n)
      if (j + 1 === HEAD_RINGS) continue
      out[k++] = at(j, c)
      out[k++] = at(j + 1, n)
      out[k++] = at(j + 1, c)
    }
  }
  return out
}

/**
 * Writes the positions of the head mesh of one face into `out` (3 floats per vertex from vertex `offset`,
 * `HEAD_VERTICES` vertices), in the objects camera space, and returns true. `mesh`: the face mesh as drawn and as
 * displayed (3 floats per vertex); `head`: the face's `head` anchor matrix as displayed. `mesh` and `out` may be the
 * same array when the head is written after the face. Returns false, with `out` untouched, when the head frame is
 * degenerate. Allocation-free.
 */
export function writeHeadMesh(mesh: ArrayLike<number>, head: ArrayLike<number>, out: Float32Array, offset = 0): boolean {
  if (!(head[0]! * head[0]! + head[1]! * head[1]! + head[2]! * head[2]! > 1e-12)) return false
  // Ring 0: the contour of the face, its edges divided.
  for (let c = 0; c < HEAD_COLUMNS; c++) {
    const i = Math.floor(c / HEAD_SUBDIVISIONS)
    const s = (c - i * HEAD_SUBDIVISIONS) / HEAD_SUBDIVISIONS
    const a = FACE_OVAL[i]! * 3
    const b = FACE_OVAL[(i + 1) % CONTOUR]! * 3
    const to = (offset + c) * 3
    out[to] = mesh[a]! + (mesh[b]! - mesh[a]!) * s
    out[to + 1] = mesh[a + 1]! + (mesh[b + 1]! - mesh[a + 1]!) * s
    out[to + 2] = mesh[a + 2]! + (mesh[b + 2]! - mesh[a + 2]!) * s
  }
  return writeSkirt(out, null, offset, HEAD_COLUMNS, head, HEAD_RINGS, HEAD_RINGS, true, out, offset + HEAD_COLUMNS)
}
