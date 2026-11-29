/**
 * What the engine does about the GPU (spec §11, §15.5; #233): which filters draw author shaders in each frame, the
 * watchdog that disables a filter whose shaders keep the GPU busy for seconds, and the filters blamed when the GPU
 * context is lost.
 */
import { GpuContextLostError, GpuStalledError, type OuafWarningCode } from './errors.ts'
import { GpuWatchdog, type GpuFences } from './gpu-watchdog.ts'
import type { LayerInstance } from './layer-type.ts'

/**
 * When the GPU context is lost, filters whose author shader was drawn within this delay (ms) are disabled (spec §11).
 * A GPU hang is detected by the browser's watchdog seconds after the draw that caused it.
 */
export const CONTEXT_LOSS_WINDOW_MS = 5000

/** What the guard reads and changes of a filter of the stack (`FilterInstance`). */
export interface GuardedFilter {
  readonly manifest: { readonly id: string }
  readonly active: boolean
  enabled: boolean
  /** The filter has author shader code (a `shader` layer). */
  readonly authorShader: boolean
  /** When its author shaders were last drawn (`performance.now()` clock). */
  lastAuthorDraw: number
  readonly layers: ReadonlyArray<{ readonly instance: LayerInstance }>
}

/** Options of `GpuGuard`. */
export interface GpuGuardOptions<F extends GuardedFilter> {
  /** The WebGL2 context of the canvas, for the watchdog's fences. */
  gl: GpuFences
  /** The filter stack, in order. */
  stack: () => readonly F[]
  /** Disables `filters` (never empty): each gets `enabled = false`, then the engine applies the stack change. */
  disable: (filters: readonly F[]) => void
  warn: (code: OuafWarningCode, message: string) => void
  error: (error: Error) => void
  now?: () => number
  /** True while the page is hidden (default: `document.visibilityState`): a loss then is the system's. */
  hidden?: () => boolean
  /** Options of the watchdog's clock and timers (tests). */
  watchdog?: { setTimeout?: (fn: () => void, ms: number) => unknown; clearTimeout?: (id: unknown) => void }
}

export class GpuGuard<F extends GuardedFilter> {
  readonly #o: GpuGuardOptions<F>
  readonly #watchdog: GpuWatchdog<F>
  readonly #now: () => number
  /** Filters whose author shaders draw in the frame being rendered (reused from frame to frame). */
  readonly #draws: F[] = []
  #lost = false
  #disposed = false

  constructor(options: GpuGuardOptions<F>) {
    this.#o = options
    this.#now = options.now ?? (() => performance.now())
    this.#watchdog = new GpuWatchdog<F>({
      gl: options.gl,
      stalled: (filters, ms) => this.#stalled(filters, ms),
      now: this.#now,
      ...options.watchdog,
      ...(options.hidden ? { hidden: options.hidden } : {}),
    })
  }

  /** The GPU context is lost: nothing is drawn until the browser restores it. */
  get lost(): boolean {
    return this.#lost
  }

  /** The watchdog, for tests (`poll`, `pending`). */
  get watchdog(): GpuWatchdog<F> {
    return this.#watchdog
  }

  /**
   * Before rendering a frame started at `start`: notes the active filters whose author shaders draw in it (spec §11:
   * the suspects of a context loss), and returns them.
   */
  markDraws(start: number): readonly F[] {
    const draws = this.#draws
    draws.length = 0
    const stack = this.#o.stack()
    for (let i = 0; i < stack.length; i++) {
      const filter = stack[i]!
      if (!filter.authorShader || !filter.active) continue
      const layers = filter.layers
      for (let l = 0; l < layers.length; l++) {
        const instance = layers[l]!.instance
        if (instance.authorShader && instance.kind === 'pass' && instance.active) {
          filter.lastAuthorDraw = start
          draws.push(filter)
          break
        }
      }
    }
    return draws
  }

  /** The frame started at `start` was submitted: the watchdog measures it when author shaders drew in it. */
  submitted(start: number): void {
    this.#watchdog.submitted(this.#draws, start)
  }

  /**
   * The GPU context was lost (spec §11, §15.5): disables the filters whose author shader was drawn within
   * `CONTEXT_LOSS_WINDOW_MS`, the likely cause, and reports each one (`GpuContextLostError`). A loss while the page is
   * hidden is the system's (mobile browsers drop background contexts): no filter is blamed then.
   */
  contextLost(): void {
    if (this.#lost || this.#disposed) return
    this.#lost = true
    this.#watchdog.reset()
    const hidden = this.#o.hidden ? this.#o.hidden() : typeof document !== 'undefined' && document.visibilityState === 'hidden'
    const since = this.#now() - CONTEXT_LOSS_WINDOW_MS
    const suspects = hidden ? [] : this.#o.stack().filter((f) => f.active && f.authorShader && f.lastAuthorDraw >= since)
    if (suspects.length) this.#disable(suspects)
    this.#o.warn(
      'gpu-context-lost',
      `The GPU context was lost${suspects.length ? `; disabled ${suspects.map((f) => `"${f.manifest.id}"`).join(', ')}, whose shader was drawing` : ''}. Rendering resumes when the browser restores the context.`,
    )
    for (const f of suspects) this.#o.error(new GpuContextLostError(f.manifest.id))
  }

  /** The browser restored the context: rendering resumes. */
  contextRestored(): void {
    if (this.#disposed) return
    this.#lost = false
  }

  /** Forgets the frames being measured, and stops (the engine is disposed). */
  dispose(): void {
    this.#disposed = true
    this.#watchdog.reset()
  }

  /**
   * The watchdog's verdict: `filters` drew author shaders in frames that each kept the GPU busy for more than
   * `GPU_STALL_MS`. Those still enabled in the stack are disabled, as after a context loss, and reported
   * (`GpuStalledError`).
   */
  #stalled(filters: readonly F[], ms: number): void {
    if (this.#disposed) return
    const stack = this.#o.stack()
    const suspects = filters.filter((f) => f.enabled && stack.includes(f))
    if (suspects.length === 0) return
    this.#disable(suspects)
    for (const f of suspects) this.#o.error(new GpuStalledError(f.manifest.id, ms))
  }

  #disable(filters: readonly F[]): void {
    for (const f of filters) f.enabled = false
    this.#o.disable(filters)
  }
}
