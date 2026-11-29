/**
 * The engine's frame measures (#34, #233): the main-thread time of each frame, gathered over windows of about a
 * second for `engine.on('stats')`, and the heavy-stack warning they feed.
 */

/** Length of a stats window (ms): `stats` is emitted about this often while frames are rendered. */
export const STATS_WINDOW_MS = 1000
/**
 * Heavy stack (#34): the engine's main-thread time per frame above this share of the frame interval, for
 * `HEAVY_STACK_WINDOWS` stats windows in a row, gives one warning per stack change.
 */
export const HEAVY_STACK_LOAD = 0.5
export const HEAVY_STACK_WINDOWS = 3

/** The measures of one closed window. */
export interface StatsWindow {
  /** Frames rendered per second over the window. */
  fps: number
  /** Mean main-thread time of a frame (ms). */
  frameMs: number
  /** Longest frame of the window (ms). */
  frameMsMax: number
  /** Mean time of the tracker calls made on the main thread, per frame (ms). */
  trackMs: number
}

/** Frame measures over windows of `STATS_WINDOW_MS`. */
export class FrameStats {
  #start = 0
  #frames = 0
  #ms = 0
  #maxMs = 0
  #trackMs = 0
  /** `frameMs` of the last closed window, for the device governor; `NaN` before the first. */
  frameMs = Number.NaN

  /** Starts over (a new source): the next window does not average in the previous frames. */
  reset(): void {
    this.#start = 0
    this.#frames = 0
    this.#ms = 0
    this.#maxMs = 0
    this.#trackMs = 0
    this.frameMs = Number.NaN
  }

  /**
   * Records a frame that ended at `now` and took `ms` on the main thread, `trackMs` of it in the tracker. Returns the
   * window's measures when it closes (`STATS_WINDOW_MS` since its first frame), and starts the next one from `now`.
   */
  record(now: number, ms: number, trackMs: number): StatsWindow | undefined {
    this.#frames++
    this.#ms += ms
    if (ms > this.#maxMs) this.#maxMs = ms
    this.#trackMs += trackMs
    if (this.#start === 0) this.#start = now
    const elapsed = now - this.#start
    if (elapsed < STATS_WINDOW_MS) return undefined
    const window: StatsWindow = {
      fps: (this.#frames * 1000) / elapsed,
      frameMs: this.#ms / this.#frames,
      frameMsMax: this.#maxMs,
      trackMs: this.#trackMs / this.#frames,
    }
    this.frameMs = window.frameMs
    this.#start = now
    this.#frames = 0
    this.#ms = 0
    this.#maxMs = 0
    this.#trackMs = 0
    return window
  }
}

/**
 * Frame budget (#34): tells once per stack change (`reset`) when the engine's own work takes more than
 * `HEAVY_STACK_LOAD` of the frame interval for `HEAVY_STACK_WINDOWS` windows in a row (tracking is not counted: the
 * governor handles it).
 */
export class HeavyStackCheck {
  #windows = 0
  #warned = false

  /** The stack changed: it is judged afresh. */
  reset(): void {
    this.#windows = 0
    this.#warned = false
  }

  /** A closed window's measures; true when the stack is to be warned about now. */
  check(frameMs: number, fps: number): boolean {
    if (this.#warned || !(fps > 0)) return false
    this.#windows = frameMs > HEAVY_STACK_LOAD * (1000 / fps) ? this.#windows + 1 : 0
    if (this.#windows < HEAVY_STACK_WINDOWS) return false
    this.#warned = true
    return true
  }
}

/** The `heavy-stack` warning: the active filters (manifest ids) and the measures of the window. */
export function heavyStackMessage(ids: readonly string[], frameMs: number, fps: number): string {
  const budget = 1000 / fps
  const stack = ids.length ? ` (${ids.map((id) => `"${id}"`).join(', ')})` : ''
  return (
    `The filter stack${stack} takes ${frameMs.toFixed(1)} ms per frame on the main thread, ` +
    `${Math.round((100 * frameMs) / budget)} % of the ${budget.toFixed(1)} ms between frames at ${fps.toFixed(0)} fps: it may not keep up on this device.`
  )
}
