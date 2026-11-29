/**
 * From tracking results to what a frame draws and what scripts hear (#233): stable face ids (spec §5.4), smoothing
 * and prediction (#13), expression events (spec §13) and the contacts between pairs of faces (§12.4, §13).
 */
import { Matrix4, type Camera } from 'three'
import { BLENDSHAPES_STRIDE, createFaceFrame, type FaceFrame } from '../face.ts'
import { FaceIdentityTracker, FaceSmoother } from '../anchoring/index.ts'
import { GeometrySignals, PairGeometry, blendshapeSignals, createSignals, maxEyeSignals, readExpressionSignals } from '../expressions/index.ts'
import type { VideoToClip } from '../viewport.ts'
import type { AnchorProvider } from './anchor-provider.ts'
import type { FilterInstance } from './filter.ts'
import type { TrackingHub } from './tracking.ts'

/** What face events read of a filter of the stack. */
export type FaceEventFilter = Pick<FilterInstance, 'active' | 'expressions' | 'pairs' | 'host' | 'script' | 'events'>

/** What face events read of the tracking hub: its latest result and its configuration. */
export type TrackingResults = Pick<TrackingHub, 'faces' | 'active' | 'results' | 'config'>

/** The rendered view, for the pairs' screen geometry. */
export interface PairView {
  readonly camera: Camera
  readonly videoToClip: Readonly<VideoToClip>
  readonly width: number
  readonly height: number
}

/** A pair of faces of `frame.pairs` (spec §12.4). */
export interface PairData {
  a: number
  b: number
  distance: number
  contact: boolean
}

export class FaceEvents {
  /** Stable face ids (spec §5.4); the anchors take them for the drawn faces. */
  readonly identity: FaceIdentityTracker
  readonly #smoother: FaceSmoother
  /** Smoothed latest result, and the same predicted to the displayed frame (what layers and bindings read). */
  readonly #smoothed: FaceFrame
  readonly #drawn: FaceFrame
  #seenResults = 0
  /** Expression signals of the latest result, shared by every filter's detector (spec §13). */
  readonly #signals: Float32Array
  /** Expression signals from the landmark geometry while blendshapes are dropped (spec §13, §16.2). */
  readonly #geometry: GeometrySignals
  readonly #geometrySignals: Float32Array
  /** Pairs of faces of the displayed frame (spec §12.4), measured when a filter's script asks for them. */
  readonly #pairs: PairGeometry
  readonly #pairMatrix = new Matrix4()
  /** Where the availability of blendshapes is written (the bindings' data, spec §16.2). */
  readonly #data: { blendshapes: boolean }

  /** `data.blendshapes` is kept up to date: false while the latest result has none (dropped, spec §16.2). */
  constructor(maxFaces: number, data: { blendshapes: boolean }) {
    this.#data = data
    this.identity = new FaceIdentityTracker({ maxFaces })
    this.#smoother = new FaceSmoother(this.identity)
    this.#smoothed = createFaceFrame(maxFaces)
    this.#drawn = createFaceFrame(maxFaces)
    this.#signals = createSignals(maxFaces)
    this.#geometry = new GeometrySignals(maxFaces)
    this.#geometrySignals = createSignals(maxFaces)
    this.#pairs = new PairGeometry(maxFaces)
  }

  /** Faces of the previous source are forgotten: new ids, no smoothing across sources, pair contacts released. */
  reset(stack: readonly FaceEventFilter[]): void {
    this.identity.reset()
    this.#geometry.reset()
    for (const f of stack) f.pairs?.reset()
  }

  /**
   * The faces layers see in a frame at media time `time` (s): each new tracking result goes through face identity and
   * smoothing (on the time of the analysed frame), and runs the expression detectors of `stack`; then the smoothed
   * faces are predicted to `time`, which hides most of the result age of an asynchronous tracker
   * (docs/decisions/tracking-worker.md). Without tracking: the tracker's (empty) frame.
   */
  faces(tracking: TrackingResults, time: number, stack: readonly FaceEventFilter[]): FaceFrame {
    const raw = tracking.faces
    if (!tracking.active) return raw
    if (tracking.results !== this.#seenResults) {
      this.#seenResults = tracking.results
      this.identity.update(raw, raw.mediaTime)
      this.#smoother.update(raw, raw.mediaTime, this.#smoothed)
      // Blendshapes dropped (spec §16.2), or not computed yet after a reconfiguration: bindings take their default,
      // scripts get none, and expression events come from the landmark geometry (§13).
      // A tracker may keep computing them while they are dropped (MediaPipe: no gain, see builtin.ts).
      if (raw.count > 0) this.#data.blendshapes = tracking.config.blendshapes && hasBlendshapes(raw)
      this.#detectExpressions(raw, raw.mediaTime * 1000, stack)
    }
    this.#smoother.predict(this.#smoothed, time, this.#drawn)
    return this.#drawn
  }

  /**
   * Runs every active filter's expression detectors on the new result and delivers the events (spec §13), to its
   * script and to `filter.on('expression')`. `faceEnter` / `faceLeave` come from face identity, which applies the
   * grace delay (spec §5.4).
   */
  #detectExpressions(raw: Readonly<FaceFrame>, timeMs: number, stack: readonly FaceEventFilter[]): void {
    const faces = this.#smoothed
    const identity = this.identity
    // The geometric signals, from the raw result in the same slots as the smoothed one: smoothing would blunt a blink
    // that lasts one or two results (and the mapping was calibrated on raw landmarks). Computed even with blendshapes:
    // blinks and winks read the larger of the two eye values (`maxEyeSignals`), and the eye baselines stay warm.
    this.#geometry.begin(identity.ids, timeMs)
    if (this.#data.blendshapes) {
      readExpressionSignals(faces, this.#signals, blendshapeSignals)
      readExpressionSignals(raw, this.#geometrySignals, this.#geometry.source)
      maxEyeSignals(Math.min(faces.count, raw.count), this.#geometrySignals, this.#signals)
    } else readExpressionSignals(raw, this.#signals, this.#geometry.source)
    for (let i = 0; i < stack.length; i++) {
      const filter = stack[i]!
      const detector = filter.expressions
      if (!detector || !filter.active) continue
      const out = detector.update(timeMs, identity.count, identity.ids, this.#signals)
      const host = filter.host
      if (host) {
        for (let e = 0; e < out.count; e++) {
          const ev = out.items[e]!
          if (ev.name === 'faceEnter' || ev.name === 'faceLeave') continue
          host.queue(ev.side ? { name: ev.name, face: ev.faceId, side: ev.side } : { name: ev.name, face: ev.faceId })
        }
        for (let e = 0; e < identity.enteredCount; e++) host.queue({ name: 'faceEnter', face: identity.entered[e]! })
        for (let e = 0; e < identity.leftCount; e++) host.queue({ name: 'faceLeave', face: identity.left[e]! })
      }
      // A face that left keeps no script values (its id is never reused).
      if (filter.script) for (let e = 0; e < identity.leftCount; e++) filter.script.overrides.dropFace(identity.left[e]!)
      if (!filter.events.has('expression')) continue
      for (let e = 0; e < out.count; e++) {
        const ev = out.items[e]!
        if (ev.name === 'faceEnter' || ev.name === 'faceLeave') continue
        filter.events.emit('expression', { name: ev.name, faceId: ev.faceId, side: ev.side })
      }
      for (let e = 0; e < identity.enteredCount; e++) filter.events.emit('expression', { name: 'faceEnter', faceId: identity.entered[e]!, side: null })
      for (let e = 0; e < identity.leftCount; e++) filter.events.emit('expression', { name: 'faceLeave', faceId: identity.left[e]!, side: null })
    }
  }

  /**
   * Measures the pairs of displayed faces, once, when an active filter's script asks for pair data or events, then
   * steps each such filter's contacts and queues their events (spec §12.4, §13). Media time drives the durations.
   */
  detectPairs(faces: Readonly<FaceFrame>, time: number, stack: readonly FaceEventFilter[], anchors: AnchorProvider, view: PairView): void {
    let measured = false
    for (let i = 0; i < stack.length; i++) {
      const filter = stack[i]!
      const contacts = filter.pairs
      if (!contacts || !filter.active || !filter.host) continue
      if (!measured) {
        measured = true
        const aspect = view.width > 0 && view.height > 0 ? view.width / view.height : 1
        this.#pairs.update(faces, anchors, view.camera.projectionMatrix, view.videoToClip, aspect, this.#pairMatrix)
      }
      const out = contacts.update(time * 1000, this.#pairs)
      for (let e = 0; e < out.count; e++) {
        const ev = out.items[e]!
        filter.host.queue({ name: ev.name, faces: [ev.a, ev.b] })
      }
    }
  }

  /** `frame.pairs` for `filter`'s script: the pairs measured this frame, with its contact states (spec §12.4). */
  pairData(filter: Pick<FaceEventFilter, 'pairs'>): PairData[] {
    const g = this.#pairs
    const contacts = filter.pairs
    const out: PairData[] = []
    if (!contacts) return out
    for (let q = 0; q < g.pairCount; q++) {
      out.push({ a: g.id[g.a[q]!]!, b: g.id[g.b[q]!]!, distance: g.distance[q]!, contact: contacts.contact[q] === 1 })
    }
    return out
  }
}

/** The tracker computed blendshapes for this result: MediaPipe leaves them at 0 when they are off. */
export function hasBlendshapes(faces: Readonly<FaceFrame>): boolean {
  const b = faces.blendshapes
  for (let i = 0; i < BLENDSHAPES_STRIDE; i++) if (b[i] !== 0) return true
  return false
}
