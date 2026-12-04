/**
 * The shape of each face of a frame, tracked and as drawn (#50): where the face mesh is, and where face morphs move
 * it. The tracked face is never changed: a morph is a displacement field kept next to it.
 *
 * Per face, in the objects camera space (cm, mirrored like the anchors):
 * - `tracked`: the 468 vertices of the face mesh on the landmarks (`writeFaceMesh`), computed once per frame;
 * - `field`: the displacement of each vertex, in face units, in the head frame as seen on screen (spec §5.1): the sum
 *   of what the morph layers add (`add`), limited to `MAX_MORPH_DISPLACEMENT` (`finish`);
 * - `drawn`: tracked + head frame × field;
 * - `local`: the tracked vertices in the head frame (face units, pose removed), computed when first asked for.
 *
 * From them, what is placed on the drawn face (spec §5.5): the move of an anchor (`anchorMove`) and the landmarks of
 * the drawn face (`writeLandmarks`).
 *
 * The limit is one factor per face: the whole field is scaled so that its largest vertex is at the limit. Clamping
 * each vertex on its own would put a crease in the field where the clamp starts.
 *
 * Pure math, allocation-free once constructed.
 */
import { LANDMARK_COUNT, LANDMARKS_STRIDE, type FaceFrame } from '../face.ts'
import { computeAnchorMatrix } from './anchor-matrix.ts'
import { FACE_MESH_VERTICES, writeFaceMesh } from './face-mesh.ts'
import { FACE_CAMERA_FOV_Y_DEG } from './face-pose.ts'
import { FACE_HOLES } from './face-uv.ts'

/** Largest displacement of a vertex once the morphs are summed, in face units (provisional, #50). */
export const MAX_MORPH_DISPLACEMENT = 1

/** Floats per face in the arrays of a `FaceShape`: x, y, z for each mesh vertex. */
export const SHAPE_STRIDE = FACE_MESH_VERTICES * 3

const TAN_HALF_FOV = Math.tan((FACE_CAMERA_FOV_Y_DEG * Math.PI) / 360)
/** The iris landmarks (468–477, not mesh vertices) and the eye contour whose mean move they take (Appendix D). */
const IRISES: readonly (readonly [number, readonly number[]])[] = [
  [FACE_MESH_VERTICES, FACE_HOLES.rightEye],
  [FACE_MESH_VERTICES + 5, FACE_HOLES.leftEye],
]
const IRIS_POINTS = 5

const UNKNOWN = 0
const USABLE = 1
const UNUSABLE = 2

export class FaceShape {
  readonly maxFaces: number
  #faces: Readonly<FaceFrame> | undefined
  #mirrored = false
  #state: Uint8Array
  #hasLocal: Uint8Array
  #morphed: Uint8Array
  #tracked: Float32Array[] = []
  #drawn: Float32Array[] = []
  #field: Float32Array[] = []
  #local: Float32Array[] = []
  #head: Float32Array[] = []

  constructor(maxFaces: number) {
    this.maxFaces = maxFaces
    this.#state = new Uint8Array(maxFaces)
    this.#hasLocal = new Uint8Array(maxFaces)
    this.#morphed = new Uint8Array(maxFaces)
    for (let i = 0; i < maxFaces; i++) {
      this.#tracked.push(new Float32Array(SHAPE_STRIDE))
      this.#drawn.push(new Float32Array(SHAPE_STRIDE))
      this.#field.push(new Float32Array(SHAPE_STRIDE))
      this.#local.push(new Float32Array(SHAPE_STRIDE))
      this.#head.push(new Float32Array(16))
    }
  }

  /** Starts a frame: the faces as displayed (smoothed, predicted). Every field is zero until `add`. */
  begin(faces: Readonly<FaceFrame>, mirrored: boolean): void {
    this.#faces = faces
    this.#mirrored = mirrored
    this.#state.fill(UNKNOWN)
    this.#hasLocal.fill(0)
    this.#morphed.fill(0)
  }

  get mirrored(): boolean {
    return this.#mirrored
  }

  /**
   * Whether face slot `face` has a usable mesh and pose this frame. The first call of a frame computes its tracked
   * positions and its head frame, and clears its field.
   */
  usable(face: number): boolean {
    const faces = this.#faces
    if (!faces || face < 0 || face >= this.maxFaces || face >= faces.count) return false
    const state = this.#state[face]!
    if (state !== UNKNOWN) return state === USABLE
    const tracked = this.#tracked[face]!
    let ok = computeAnchorMatrix(faces, face, 'head', 'rigid', this.#mirrored, this.#head[face]!) && writeFaceMesh(faces, face, tracked)
    if (ok && this.#mirrored) for (let i = 0; i < SHAPE_STRIDE; i += 3) tracked[i] = -tracked[i]!
    if (ok) {
      // A head frame that cannot be inverted (a zero axis) has no local positions.
      const h = this.#head[face]!
      ok = h[0]! * h[0]! + h[1]! * h[1]! + h[2]! * h[2]! > 1e-12
    }
    this.#state[face] = ok ? USABLE : UNUSABLE
    if (ok) this.#field[face]!.fill(0)
    return ok
  }

  /** Tracked positions of a usable face: camera space, cm, as displayed. Valid until the next `begin`. */
  tracked(face: number): Readonly<Float32Array> {
    return this.#tracked[face]!
  }

  /** Drawn positions of a face after `finish`: camera space, cm. */
  drawn(face: number): Readonly<Float32Array> {
    return this.#drawn[face]!
  }

  /** The summed displacement of a face: face units, head frame as seen on screen. */
  field(face: number): Readonly<Float32Array> {
    return this.#field[face]!
  }

  /** The `head` anchor matrix of a usable face (rigid, as displayed): head frame, face units → camera space. */
  head(face: number): Readonly<Float32Array> {
    return this.#head[face]!
  }

  /**
   * The tracked vertices of a usable face in its head frame: face units, axes as seen on screen (on a mirrored
   * display +x is the person's right), pose removed. Computed on the first call of a frame.
   */
  local(face: number): Readonly<Float32Array> {
    const out = this.#local[face]!
    if (this.#hasLocal[face]) return out
    this.#hasLocal[face] = 1
    const h = this.#head[face]!
    const p = this.#tracked[face]!
    // The head matrix is a similarity: its inverse is its transpose over the squared length of an axis.
    const inv = 1 / (h[0]! * h[0]! + h[1]! * h[1]! + h[2]! * h[2]!)
    const ox = h[12]!
    const oy = h[13]!
    const oz = h[14]!
    for (let i = 0; i < SHAPE_STRIDE; i += 3) {
      const x = p[i]! - ox
      const y = p[i + 1]! - oy
      const z = p[i + 2]! - oz
      out[i] = (h[0]! * x + h[1]! * y + h[2]! * z) * inv
      out[i + 1] = (h[4]! * x + h[5]! * y + h[6]! * z) * inv
      out[i + 2] = (h[8]! * x + h[9]! * y + h[10]! * z) * inv
    }
    return out
  }

  /**
   * Adds `opacity[0]` × `contribution` (468 × 3 floats, face units, head frame as seen on screen) to the field of a
   * usable face; the opacity is limited to 1, and nothing is added for 0 or less. Components that are not finite are
   * dropped, so one layer cannot corrupt the sum. (The opacity comes in an array: a fraction passed as an argument
   * would be boxed.)
   */
  add(face: number, contribution: ArrayLike<number>, opacity: ArrayLike<number>): void {
    const weight = opacity[0]!
    if (!(weight > 0) || !this.usable(face)) return
    const w = weight < 1 ? weight : 1
    const field = this.#field[face]!
    let any = this.#morphed[face]!
    for (let i = 0; i < SHAPE_STRIDE; i++) {
      const v = contribution[i]! * w
      // v - v is 0 for a finite number, NaN otherwise.
      if (v !== 0 && v - v === 0) {
        field[i] = field[i]! + v
        any = 1
      }
    }
    this.#morphed[face] = any
  }

  /**
   * Ends the sum of a face: limits its field and computes its drawn positions. Returns whether the face is morphed
   * (its drawn positions differ from the tracked ones).
   */
  finish(face: number): boolean {
    if (!this.#morphed[face] || !this.usable(face)) {
      this.#morphed[face] = 0
      return false
    }
    const field = this.#field[face]!
    let max = 0
    for (let i = 0; i < SHAPE_STRIDE; i += 3) {
      const n = field[i]! * field[i]! + field[i + 1]! * field[i + 1]! + field[i + 2]! * field[i + 2]!
      if (n > max) max = n
    }
    if (!(max > 0)) {
      this.#morphed[face] = 0
      return false
    }
    if (max > MAX_MORPH_DISPLACEMENT * MAX_MORPH_DISPLACEMENT) {
      const k = MAX_MORPH_DISPLACEMENT / Math.sqrt(max)
      for (let i = 0; i < SHAPE_STRIDE; i++) field[i] = field[i]! * k
    }
    const h = this.#head[face]!
    const p = this.#tracked[face]!
    const out = this.#drawn[face]!
    for (let i = 0; i < SHAPE_STRIDE; i += 3) {
      const x = field[i]!
      const y = field[i + 1]!
      const z = field[i + 2]!
      out[i] = p[i]! + h[0]! * x + h[4]! * y + h[8]! * z
      out[i + 1] = p[i + 1]! + h[1]! * x + h[5]! * y + h[9]! * z
      out[i + 2] = p[i + 2]! + h[2]! * x + h[6]! * y + h[10]! * z
    }
    return true
  }

  /**
   * Writes into `out` (3 floats) the move of the anchor whose landmarks are `landmarks` (mesh vertices), in camera
   * space (cm, as displayed): the mean field of those vertices, turned into camera space by the head frame (spec
   * §5.5, Appendix D). Zero when the face is not morphed. Allocation-free.
   */
  anchorMove(face: number, landmarks: readonly number[], out: Float32Array | Float64Array): void {
    out[0] = 0
    out[1] = 0
    out[2] = 0
    if (!this.morphed(face) || landmarks.length === 0) return
    const field = this.#field[face]!
    let x = 0
    let y = 0
    let z = 0
    for (let i = 0; i < landmarks.length; i++) {
      const v = landmarks[i]! * 3
      x += field[v]!
      y += field[v + 1]!
      z += field[v + 2]!
    }
    x /= landmarks.length
    y /= landmarks.length
    z /= landmarks.length
    const h = this.#head[face]!
    out[0] = h[0]! * x + h[4]! * y + h[8]! * z
    out[1] = h[1]! * x + h[5]! * y + h[9]! * z
    out[2] = h[2]! * x + h[6]! * y + h[10]! * z
  }

  /**
   * Moves the landmarks of a morphed face to the drawn face (spec §5.5): `out` holds the landmarks of `faces` (the
   * tracked faces given to `begin`, `LANDMARKS_STRIDE` floats per face, copied there before), and the slice of face
   * `face` is changed in place. Each mesh vertex moves by the change of its projection (x, y normalized in the video
   * frame, not mirrored) and of its relative depth (z, at the scale the tracker gives it); each iris landmark by the
   * mean move of its eye's contour. Does nothing for a face that is not morphed. Allocation-free.
   */
  writeLandmarks(face: number, out: Float32Array): void {
    const faces = this.#faces
    if (!faces || !this.morphed(face)) return
    const L = faces.landmarks
    const base = face * LANDMARKS_STRIDE
    if (L.length < base + LANDMARKS_STRIDE || out.length < base + LANDMARKS_STRIDE) return
    const p = this.#tracked[face]!
    const q = this.#drawn[face]!
    const flip = this.#mirrored ? -1 : 1
    const aspect = faces.width > 0 && faces.height > 0 ? faces.width / faces.height : 1
    // Camera depth per unit of the landmarks' relative z: the depths of the mesh are linear in it (`writeFaceMesh`),
    // so the two vertices farthest apart in z give the slope exactly.
    let near = 0
    let far = 0
    for (let i = 1; i < FACE_MESH_VERTICES; i++) {
      const z = L[base + i * 3 + 2]!
      if (z < L[base + near * 3 + 2]!) near = i
      if (z > L[base + far * 3 + 2]!) far = i
    }
    const dz = L[base + far * 3 + 2]! - L[base + near * 3 + 2]!
    let depthPerZ = dz > 1e-6 ? (p[far * 3 + 2]! - p[near * 3 + 2]!) / dz : 0
    // A flat face (no spread in z): MediaPipe's z is at the scale of x, which at the face's depth is that slope.
    if (!(depthPerZ < 0)) depthPerZ = 2 * TAN_HALF_FOV * aspect * p[2]!
    for (let i = 0; i < FACE_MESH_VERTICES; i++) {
      const v = i * 3
      const z0 = p[v + 2]!
      const z1 = q[v + 2]!
      // Video x = 0.5 + x / (2 · d · aspect), y = 0.5 − y / (2 · d), d = −z · tan(fov / 2) (`cameraToVideo`).
      const k0 = 1 / (-2 * z0 * TAN_HALF_FOV)
      const k1 = 1 / (-2 * z1 * TAN_HALF_FOV)
      const l = base + v
      out[l] = L[l]! + (flip * (q[v]! * k1 - p[v]! * k0)) / aspect
      out[l + 1] = L[l + 1]! - (q[v + 1]! * k1 - p[v + 1]! * k0)
      out[l + 2] = L[l + 2]! + (z1 - z0) / depthPerZ
    }
    for (let e = 0; e < IRISES.length; e++) {
      const [first, contour] = IRISES[e]!
      if (first + IRIS_POINTS > LANDMARK_COUNT) continue
      let x = 0
      let y = 0
      let z = 0
      for (let c = 0; c < contour.length; c++) {
        const l = base + contour[c]! * 3
        x += out[l]! - L[l]!
        y += out[l + 1]! - L[l + 1]!
        z += out[l + 2]! - L[l + 2]!
      }
      x /= contour.length
      y /= contour.length
      z /= contour.length
      for (let k = 0; k < IRIS_POINTS; k++) {
        const l = base + (first + k) * 3
        out[l] = L[l]! + x
        out[l + 1] = L[l + 1]! + y
        out[l + 2] = L[l + 2]! + z
      }
    }
  }

  /** Whether `finish` found the face morphed this frame. */
  morphed(face: number): boolean {
    return face >= 0 && face < this.maxFaces && this.#morphed[face] === 1 && this.#state[face] === USABLE
  }
}
