/**
 * Device adaptation of the engine (spec §16; #233): what tracking the stack needs, less the optional capabilities the
 * device governor dropped (§16.2), the face filters hidden below the tracking floor (§16.3), and the rendering
 * resolution lowered while frames are missed (§16.5). `DeviceGovernor` and `ResolutionGovernor` decide; this module
 * feeds them the engine's measures and applies their decisions.
 */
import type { VideoFrameInfo } from '../scheduler.ts'
import type { PerformanceEvent } from './engine.ts'
import type { FilterInstance } from './filter.ts'
import { DeviceGovernor, type Capability, type GovernorMeasures, type GovernorTuning } from './governor.ts'
import { ResolutionGovernor, type ResolutionTuning } from './resolution-governor.ts'
import type { TrackingHub } from './tracking.ts'

/** Analysis resolution while the governor has dropped it (spec §16.2), relative to the frame. */
export const REDUCED_ANALYSIS_SCALE = 0.5
/** A pause between frames longer than this (ms) restarts the measure of the tracking rate (background tab…). */
export const GOVERNOR_PAUSE_MS = 1500
/**
 * The first results of a tracker are slow (model warm-up: a worker tracker gave 7.4 Hz for its first results on the
 * Redmi Note 11S): when the governor starts, the results of this first period (ms) are not counted (spec §16.3).
 */
export const TRACKER_WARMUP_MS = 1000
/** The governor is consulted at most this often (ms). */
export const GOVERNOR_PERIOD_MS = 100

/** What adaptation reads and changes of a filter of the stack. */
export type AdaptedFilter = Pick<FilterInstance, 'enabled' | 'needsFace' | 'requiresBlendshapes' | 'suspended'>

/** What adaptation reads and changes of the tracking hub. */
export type AdaptedTracking = Pick<
  TrackingHub,
  'active' | 'measuring' | 'rateHz' | 'sheds' | 'pipelineMs' | 'faces' | 'offMainThread' | 'rateWithFaces' | 'restartRate' | 'setNeeds'
>

/** Options of `Adaptation`. */
export interface AdaptationOptions {
  /** `EngineOptions.adaptation`: `false` turns both governors off. Default: true. */
  adaptation?: boolean | Partial<GovernorTuning> | undefined
  /** `EngineOptions.adaptiveResolution`. Default: true, unless `adaptation` is `false`. */
  adaptiveResolution?: boolean | Partial<ResolutionTuning> | undefined
  /** The engine's `maxFaces`. */
  maxFaces: number
  tracking: AdaptedTracking
  /** The filter stack, in order. */
  stack: () => readonly AdaptedFilter[]
  /** The face filters are to be hidden or shown (`hidden`): the engine rebuilds the stack (`suspended`). */
  stackChanged: () => void
  /** The performance state changed (`engine.on('performance')`). */
  performance: (event: PerformanceEvent) => void
  /** Sets the rendering scale of the compositor (spec §16.5). */
  setRenderScale: (scale: number) => void
  /** A tracker reconfiguration failed. */
  error: (error: unknown) => void
  now?: () => number
}

export class Adaptation {
  readonly #o: AdaptationOptions
  readonly #now: () => number
  /** Device governor (spec §16); undefined when `adaptation` is off. */
  readonly #governor: DeviceGovernor | undefined
  /** Adaptive rendering resolution (spec §16.5); undefined when off. */
  readonly #resolution: ResolutionGovernor | undefined
  #performance: PerformanceEvent = { state: 'ok', dropped: [], trackingHz: 0 }
  /** Capabilities the enabled stack may lose (recomputed on stack changes). */
  readonly #droppable = new Set<Capability>()
  /** `#droppable` less what the tracker cannot shed (`FrameTracker.sheds`): what the governor may drop. */
  readonly #governable = new Set<Capability>()
  /** Faces looked for while the extra faces are dropped: the faces tracked when they were. */
  #reducedFaces = 1
  #governedAt = Number.NaN
  readonly #measures: GovernorMeasures = {}
  readonly #recovery = new Float64Array(2)
  /** End of the tracker's warm-up when the governor (re)starts (NaN: none). */
  #warmupUntil = Number.NaN

  constructor(options: AdaptationOptions) {
    this.#o = options
    this.#now = options.now ?? (() => performance.now())
    const adaptation = options.adaptation ?? true
    if (adaptation !== false) this.#governor = new DeviceGovernor(adaptation === true ? {} : adaptation)
    const resolution = adaptation === false ? false : (options.adaptiveResolution ?? true)
    if (resolution !== false) this.#resolution = new ResolutionGovernor(resolution === true ? {} : resolution)
  }

  /** The state last reported (`engine.performance`), with the current tracking rate. */
  get performance(): PerformanceEvent {
    return { ...this.#performance, trackingHz: this.#o.tracking.rateHz }
  }

  /** The face filters are hidden: the device tracks too slowly (spec §16.3). */
  get hidden(): boolean {
    return this.#governor?.hidden ?? false
  }

  /** Share of the live video's frames not rendered over the last measure (`EngineStats.missedFrames`); NaN when off. */
  get missedFrames(): number {
    return this.#resolution ? this.#resolution.missed : Number.NaN
  }

  /**
   * Starts or reconfigures tracking for the enabled filters (suspended ones included: tracking keeps measuring,
   * spec §16.3), less what the governor dropped. Blendshapes are computed for every face filter, since expression
   * events read them (spec §13), unless dropped (§16.2).
   */
  async updateTracking(): Promise<void> {
    const enabled = this.#o.stack().filter((f) => f.enabled)
    const face = enabled.some((f) => f.needsFace)
    const droppable = this.#droppable
    droppable.clear()
    if (face) {
      if (!enabled.some((f) => f.requiresBlendshapes)) droppable.add('blendshapes')
      if (this.#o.maxFaces > 1) droppable.add('extraFaces')
      droppable.add('resolution')
    }
    const dropped = (c: Capability) => droppable.has(c) && (this.#governor?.isDropped(c) ?? false)
    try {
      await this.#o.tracking.setNeeds({
        face,
        blendshapes: face && !dropped('blendshapes'),
        maxFaces: dropped('extraFaces') ? this.#reducedFaces : this.#o.maxFaces,
        analysisScale: dropped('resolution') ? REDUCED_ANALYSIS_SCALE : 1,
      })
    } catch (error) {
      this.#o.error(error)
    }
  }

  /**
   * One step of the device governor (spec §16), after a frame of a live source drawn at `now`, `frameMs` being the
   * engine's main-thread time per frame of the last stats window: consults the governor with the tracking rate
   * measured since its last change, and applies its decision.
   */
  govern(now: number, frameMs: number): void {
    const g = this.#governor
    if (!g) return
    const tracking = this.#o.tracking
    if (!tracking.active || this.#droppable.size === 0) {
      // No face filter, or tracking not running yet: nothing to govern, everything back on.
      if (g.state !== 'ok' || this.#performance.state !== 'ok') this.reset()
      this.#governedAt = Number.NaN
      return
    }
    if (tracking.measuring) {
      // The tracker compares its backends (spec §16.4): rates are mixed; the measure starts once it is done.
      this.#governedAt = Number.NaN
      return
    }
    const last = this.#governedAt
    if (now - last < GOVERNOR_PERIOD_MS) return
    this.#governedAt = now
    // The first step, or a pause of frames (hidden tab): the measure restarts from now; on the first step, once the
    // tracker's warm-up is over.
    if (Number.isNaN(last) || now - last > GOVERNOR_PAUSE_MS) {
      g.restart(now)
      tracking.restartRate(now)
      this.#warmupUntil = Number.isNaN(last) ? now + TRACKER_WARMUP_MS : Number.NaN
      return
    }
    if (!Number.isNaN(this.#warmupUntil)) {
      if (now < this.#warmupUntil) return
      this.#warmupUntil = Number.NaN
      g.restart(now)
      tracking.restartRate(now)
      return
    }
    const rate = tracking.rateHz
    const governable = this.#governable
    governable.clear()
    const sheds = tracking.sheds
    for (const c of this.#droppable) if (!sheds || sheds.includes(c)) governable.add(c)
    // Showing and restoring judge the results with the faces of the decision (none in view is no recovery).
    const reference = g.referenceFaces
    const measures = this.#measures
    measures.pipelineMs = tracking.pipelineMs
    measures.faces = tracking.faces.count
    measures.offMainThread = tracking.offMainThread
    measures.frameMs = frameMs
    if (reference > 0) {
      tracking.rateWithFaces(reference, this.#recovery)
      measures.recoveryHz = this.#recovery[0]!
      measures.recoveryPipelineMs = this.#recovery[1]!
    } else {
      measures.recoveryHz = rate
      measures.recoveryPipelineMs = measures.pipelineMs
    }
    const change = g.update(now, rate, governable, measures)
    if (!change) return
    if (change.kind === 'drop' && change.capability === 'extraFaces') this.#reducedFaces = Math.max(1, tracking.faces.count)
    tracking.restartRate(now)
    this.#apply(rate)
  }

  /** Everything back on and shown (new source, no face filter); the governor starts over. */
  reset(): void {
    const g = this.#governor
    if (!g) return
    const rate = this.#o.tracking.rateHz
    g.reset(this.#now())
    this.#governedAt = Number.NaN
    this.#apply(rate)
  }

  /**
   * Adaptive rendering resolution (spec §16.5), after each frame of a live video source: the share of its frames the
   * engine could not render. `drawing`: a filter or a render pass is drawn (else back to full resolution); `paused`:
   * an output records (a recording keeps its size) or the GPU context is lost.
   */
  frame(info: VideoFrameInfo, drawing: boolean, paused: boolean): void {
    const g = this.#resolution
    if (!g) return
    if (!drawing) {
      this.resetResolution()
      return
    }
    if (paused) {
      g.pause()
      return
    }
    const change = g.frame(info.now, info.presentedFrames)
    if (change) this.#o.setRenderScale(change.scale)
  }

  /** Back to full resolution (a new source); the measure starts over. */
  resetResolution(): void {
    const g = this.#resolution
    if (!g) return
    g.reset()
    this.#o.setRenderScale(1)
  }

  /** Applies the governor's state: suspended filters, tracker configuration, `performance` event on a change. */
  #apply(rate: number): void {
    const g = this.#governor
    const hidden = g?.hidden ?? false
    if (this.#o.stack().some((f) => f.needsFace && f.suspended !== hidden)) this.#o.stackChanged()
    void this.updateTracking()
    const state = g?.state ?? 'ok'
    const dropped = g ? [...g.dropped] : []
    const previous = this.#performance
    if (state === previous.state && dropped.join() === previous.dropped.join()) return
    this.#performance = { state, dropped, trackingHz: rate }
    this.#o.performance({ state, dropped: [...dropped], trackingHz: rate })
  }
}
