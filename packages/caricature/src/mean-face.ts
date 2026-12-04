/**
 * The person's own face shape, learned from the frames: per face id, a running mean of how the tracked face mesh
 * differs from the neutral face (`CANONICAL_MESH`), over media time. A caricature that exaggerated each frame's
 * difference would also exaggerate the tracker's noise (5 mm on most poses, `docs/decisions/face-morph.md`) and the
 * expressions (an open mouth opening wider); the mean averages them out.
 *
 * - **Weighted**: each frame counts for its duration (capped at `MAX_STEP`) times how neutral the face is
 *   (`neutralWeight`): a smile or a blink teach 20 times less than a neutral face (real footage may have no neutral
 *   frame: a person talking and smiling), a head turned beyond `TURN_NONE_DEG` nothing.
 * - **Running**: the mean forgets with a time constant of `MEAN_SECONDS`, so that it follows a change of light or of
 *   distance; the first frames count fully (a cumulative mean until `MEAN_SECONDS` of weight are reached), so that a
 *   single frame (a photo) is enough: the caricature applies from the first frame that taught something.
 * - **Deterministic**: it depends on the sequence of frames in media time only (spec §12.5); `reset` forgets every
 *   face (a new source, a seek, a loop), and a face id seen for the first time starts empty.
 *
 * The mean is kept in the person's frame (+x towards the person's left), so a mirrored display does not change it.
 * The move it gives fades out towards the outline of the face (`FEATURE_WEIGHTS`): the tracker guesses the outline
 * (the top of the forehead, the jaw) more than it sees it, and a moved outline stretches what surrounds the face.
 * Allocation-free per frame.
 */
import { BLENDSHAPE_NAMES, BLENDSHAPES_STRIDE, CANONICAL_MESH, FACE_MESH_VERTICES, MATRIX_STRIDE, type MorphFace } from '@ouaf/core'

/** Time constant of the running mean, in seconds of neutral face. */
export const MEAN_SECONDS = 2
/** Longest step a frame counts for, in seconds: a pause or a gap in the frames does not count as neutral time. */
export const MAX_STEP = 0.1
/** Step of a face's first frame. */
export const FIRST_STEP = 1 / 30
/** Expression (largest blendshape) from which a frame counts the least, `EXPRESSION_FLOOR`. */
export const EXPRESSION_LIMIT = 0.6
/** Weight of a frame with a strong expression. */
export const EXPRESSION_FLOOR = 0.05
/** Head turn, from the camera axis, below which a frame counts fully, and above which it no longer counts. */
export const TURN_FULL_DEG = 20
export const TURN_NONE_DEG = 45

const FLOATS = FACE_MESH_VERTICES * 3

/**
 * The share of the mean each vertex of the face mesh moves by: 1 on the features (eyes, nose, mouth), fading out to 0
 * on the outline. An ellipse around the canonical face (`FEATURE_FULL` and `FEATURE_NONE` of its radius).
 */
export const FEATURE_FULL = 0.55
export const FEATURE_NONE = 0.9
export const FEATURE_WEIGHTS: Readonly<Float32Array> = (() => {
  let ax = 0
  let y0 = Infinity
  let y1 = -Infinity
  for (let v = 0; v < FLOATS; v += 3) {
    ax = Math.max(ax, Math.abs(CANONICAL_MESH[v]!))
    y0 = Math.min(y0, CANONICAL_MESH[v + 1]!)
    y1 = Math.max(y1, CANONICAL_MESH[v + 1]!)
  }
  const cy = (y0 + y1) / 2
  const ay = (y1 - y0) / 2
  const out = new Float32Array(FACE_MESH_VERTICES)
  for (let i = 0; i < FACE_MESH_VERTICES; i++) {
    const r = Math.hypot(CANONICAL_MESH[i * 3]! / ax, (CANONICAL_MESH[i * 3 + 1]! - cy) / ay)
    const t = Math.min(1, Math.max(0, (FEATURE_NONE - r) / (FEATURE_NONE - FEATURE_FULL)))
    out[i] = t * t * (3 - 2 * t)
  }
  return out
})()
const COS_FULL = Math.cos((TURN_FULL_DEG * Math.PI) / 180)
const COS_NONE = Math.cos((TURN_NONE_DEG * Math.PI) / 180)
/** The blendshapes of an expression: not `_neutral`, nor where the eyes look (gaze barely moves the mesh). */
const EXPRESSIONS = Int32Array.from(
  BLENDSHAPE_NAMES.flatMap((name, i) => (name === '_neutral' || name.startsWith('eyeLook') ? [] : [i])),
)

/**
 * How much a frame of a face counts in its mean, from 0 to 1: 1 for a neutral face towards the camera,
 * `EXPRESSION_FLOOR` from an expression of `EXPRESSION_LIMIT`, 0 from a turn of `TURN_NONE_DEG`. Without blendshapes
 * (all zero) or a pose, only the other one counts. The result is written into `out[0]` (no number is returned, for
 * V8).
 */
export function neutralWeight(face: MorphFace, out: Float64Array): void {
  const { blendshapes, matrices } = face.faces
  const b = face.slot * BLENDSHAPES_STRIDE
  let expression = 0
  for (let i = 0; i < EXPRESSIONS.length; i++) {
    const v = blendshapes[b + EXPRESSIONS[i]!]!
    if (v > expression) expression = v
  }
  const e = Math.max(0, 1 - expression / EXPRESSION_LIMIT)
  // The head's +z axis (third column of the pose matrix) towards the camera (+z in camera space).
  const m = face.slot * MATRIX_STRIDE
  const zx = matrices[m + 8]!
  const zy = matrices[m + 9]!
  const zz = matrices[m + 10]!
  const length = Math.sqrt(zx * zx + zy * zy + zz * zz)
  const turn = length > 0 ? Math.min(1, Math.max(0, (zz / length - COS_NONE) / (COS_FULL - COS_NONE))) : 1
  out[0] = Math.max(EXPRESSION_FLOOR, e * e) * turn
}

export class MeanFaces {
  readonly capacity: number
  /** Face id of each slot of the store, -1 when free. */
  readonly #ids: Int32Array
  /** The slot has had a frame since it was given to its face (1), and its media time. */
  readonly #seen: Uint8Array
  readonly #times: Float64Array
  /** Neutral seconds learned (the sum of the weighted steps). */
  readonly #learned: Float64Array
  /** Order of the last use, to give the least recently used slot to a new face. */
  readonly #used: Float64Array
  readonly #means: Float32Array
  #clock = 0
  readonly #weight = new Float64Array(1)

  constructor(capacity: number) {
    this.capacity = capacity
    this.#ids = new Int32Array(capacity).fill(-1)
    this.#seen = new Uint8Array(capacity)
    this.#times = new Float64Array(capacity)
    this.#learned = new Float64Array(capacity)
    this.#used = new Float64Array(capacity)
    this.#means = new Float32Array(capacity * FLOATS)
  }

  /** Forgets every face. */
  reset(): void {
    this.#ids.fill(-1)
    this.#seen.fill(0)
    this.#learned.fill(0)
    this.#means.fill(0)
    this.#clock = 0
  }

  /**
   * Learns this frame of `face` and writes into `out[0]` the neutral seconds learned for it so far (0: nothing yet,
   * no mean to exaggerate). Returns the store slot of the face, whose mean `writeMove` reads.
   */
  learn(face: MorphFace, out: Float64Array): number {
    const s = this.#slotOf(face.id)
    const time = face.time
    let step = FIRST_STEP
    if (this.#seen[s] === 1) {
      const dt = time - this.#times[s]!
      // A time going back (a seek the engine did not report): start over.
      if (dt < 0) this.#forget(s)
      else step = Math.min(dt, MAX_STEP)
    }
    this.#seen[s] = 1
    this.#times[s] = time
    neutralWeight(face, this.#weight)
    const w = this.#weight[0]! * step
    if (w > 0) {
      const learned = (this.#learned[s] = this.#learned[s]! + w)
      // A cumulative mean at first, then a running one.
      const a = Math.max(w / learned, 1 - Math.exp(-w / MEAN_SECONDS))
      const local = face.local
      const flip = face.mirrored ? -1 : 1
      const mean = this.#means
      const o = s * FLOATS
      for (let v = 0; v < FLOATS; v += 3) {
        mean[o + v] = mean[o + v]! + a * (flip * local[v]! - CANONICAL_MESH[v]! - mean[o + v]!)
        mean[o + v + 1] = mean[o + v + 1]! + a * (local[v + 1]! - CANONICAL_MESH[v + 1]! - mean[o + v + 1]!)
        mean[o + v + 2] = mean[o + v + 2]! + a * (local[v + 2]! - CANONICAL_MESH[v + 2]! - mean[o + v + 2]!)
      }
    }
    out[0] = this.#learned[s]!
    return s
  }

  /**
   * Writes `gain` × the mean difference of store slot `slot`, faded out towards the outline (`FEATURE_WEIGHTS`), into
   * `out`, in the head frame as seen on screen.
   */
  writeMove(slot: number, gain: number, mirrored: boolean, out: Float32Array): void {
    const mean = this.#means
    const o = slot * FLOATS
    const sx = mirrored ? -1 : 1
    for (let i = 0, v = 0; i < FACE_MESH_VERTICES; i++, v += 3) {
      const g = gain * FEATURE_WEIGHTS[i]!
      out[v] = sx * g * mean[o + v]!
      out[v + 1] = g * mean[o + v + 1]!
      out[v + 2] = g * mean[o + v + 2]!
    }
  }

  #slotOf(id: number): number {
    const ids = this.#ids
    let free = -1
    let oldest = 0
    for (let s = 0; s < this.capacity; s++) {
      if (ids[s] === id) {
        this.#used[s] = ++this.#clock
        return s
      }
      if (free < 0 && ids[s] === -1) free = s
      if (this.#used[s]! < this.#used[oldest]!) oldest = s
    }
    const s = free >= 0 ? free : oldest
    this.#forget(s)
    ids[s] = id
    this.#used[s] = ++this.#clock
    return s
  }

  #forget(s: number): void {
    this.#seen[s] = 0
    this.#learned[s] = 0
    this.#means.fill(0, s * FLOATS, (s + 1) * FLOATS)
  }
}
