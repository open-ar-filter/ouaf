import { describe, expect, it } from 'vitest'
import { Adaptation, GOVERNOR_PAUSE_MS, GOVERNOR_PERIOD_MS, REDUCED_ANALYSIS_SCALE, TRACKER_WARMUP_MS, type AdaptedFilter, type AdaptedTracking } from '../src/engine/adaptation.ts'
import type { PerformanceEvent } from '../src/engine/engine.ts'
import type { TrackingNeeds } from '../src/engine/tracking.ts'
import type { VideoFrameInfo } from '../src/scheduler.ts'

function filter(needsFace = true, requiresBlendshapes = false): AdaptedFilter {
  return { enabled: true, needsFace, requiresBlendshapes, suspended: false }
}

/** A tracking hub whose rate is set by hand. */
function tracking(rateHz = 30) {
  const needs: TrackingNeeds[] = []
  const restarts: number[] = []
  const t = {
    active: true,
    measuring: false,
    rateHz,
    sheds: undefined as readonly ('blendshapes' | 'extraFaces' | 'resolution')[] | undefined,
    pipelineMs: 1000 / rateHz,
    faces: { count: 2 },
    offMainThread: false,
    rateWithFaces(_faces: number, out: Float64Array) {
      out[0] = t.rateHz
      out[1] = t.pipelineMs
    },
    restartRate: (now: number) => void restarts.push(now),
    setNeeds: async (n: TrackingNeeds) => void needs.push(n),
  }
  return { tracking: t as unknown as AdaptedTracking & typeof t, needs, restarts }
}

function setup(options: { stack?: AdaptedFilter[]; rateHz?: number; maxFaces?: number; adaptation?: boolean; adaptiveResolution?: boolean } = {}) {
  const stack = options.stack ?? [filter()]
  const t = tracking(options.rateHz)
  const events: PerformanceEvent[] = []
  const scales: number[] = []
  let changes = 0
  const clock = { now: 0 }
  const a = new Adaptation({
    adaptation: options.adaptation ?? true,
    adaptiveResolution: options.adaptiveResolution,
    maxFaces: options.maxFaces ?? 2,
    tracking: t.tracking,
    stack: () => stack,
    stackChanged: () => {
      changes++
      for (const f of stack) f.suspended = a.hidden && f.needsFace
    },
    performance: (e) => void events.push(e),
    setRenderScale: (s) => void scales.push(s),
    error: () => {},
    now: () => clock.now,
  })
  return { a, stack, ...t, events, scales, clock, changes: () => changes }
}

/** Steps the governor every `period` ms from `from` to `to`. */
function govern(a: Adaptation, from: number, to: number, period = GOVERNOR_PERIOD_MS) {
  for (let now = from; now <= to; now += period) a.govern(now, 5)
}

describe('Adaptation: tracking needs (spec §16.2)', () => {
  it('asks for face tracking with blendshapes for the enabled face filters', async () => {
    const { a, needs } = setup({ maxFaces: 3 })
    await a.updateTracking()
    expect(needs).toEqual([{ face: true, blendshapes: true, maxFaces: 3, analysisScale: 1 }])
  })

  it('asks for nothing without an enabled face filter', async () => {
    const off = filter()
    off.enabled = false
    const { a, needs } = setup({ stack: [off, filter(false)] })
    await a.updateTracking()
    expect(needs).toEqual([{ face: false, blendshapes: false, maxFaces: 2, analysisScale: 1 }])
  })

  it('reports a tracker that cannot be reconfigured', async () => {
    const errors: unknown[] = []
    const t = tracking()
    const a = new Adaptation({
      maxFaces: 1,
      tracking: { ...t.tracking, setNeeds: () => Promise.reject(new Error('no')) } as unknown as AdaptedTracking,
      stack: () => [filter()],
      stackChanged: () => {},
      performance: () => {},
      setRenderScale: () => {},
      error: (e) => void errors.push(e),
    })
    await a.updateTracking()
    expect(errors).toHaveLength(1)
  })
})

describe('Adaptation: the device governor (spec §16.3)', () => {
  it('waits for the warm-up, then drops capabilities while tracking is slow, and hides the face filters below the floor', async () => {
    const s = setup({ rateHz: 5 })
    await s.a.updateTracking() // the droppable capabilities of this stack
    s.a.govern(0, 5) // first step: the measure starts after the warm-up
    expect(s.restarts).toEqual([0])
    govern(s.a, GOVERNOR_PERIOD_MS, TRACKER_WARMUP_MS)
    expect(s.restarts).toEqual([0, TRACKER_WARMUP_MS])
    govern(s.a, TRACKER_WARMUP_MS + GOVERNOR_PERIOD_MS, 60_000)
    expect(s.events.length).toBeGreaterThan(0)
    const last = s.events.at(-1)!
    expect(last.state).toBe('unsupported')
    expect(last.dropped).toEqual(['blendshapes', 'extraFaces', 'resolution'])
    expect(s.a.hidden).toBe(true)
    expect(s.stack[0]!.suspended).toBe(true)
    expect(s.a.performance.state).toBe('unsupported')
    // What tracking runs with now: the dropped capabilities.
    expect(s.needs.at(-1)).toEqual({ face: true, blendshapes: false, maxFaces: 2, analysisScale: REDUCED_ANALYSIS_SCALE })
    // A new source: everything back on.
    s.a.reset()
    expect(s.a.hidden).toBe(false)
    expect(s.events.at(-1)).toMatchObject({ state: 'ok', dropped: [] })
  })

  it('keeps blendshapes a filter requires, and drops only what the tracker can shed', async () => {
    const s = setup({ rateHz: 5, stack: [filter(true, true)] })
    s.tracking.sheds = ['resolution']
    await s.a.updateTracking()
    govern(s.a, 0, 60_000)
    expect(s.events.some((e) => e.dropped.includes('blendshapes'))).toBe(false)
    expect(s.events.some((e) => e.dropped.includes('extraFaces'))).toBe(false)
  })

  it('restarts the measure after a pause of frames, and waits while the tracker measures its backends', async () => {
    const s = setup({ rateHz: 30 })
    await s.a.updateTracking()
    s.a.govern(0, 5)
    s.a.govern(GOVERNOR_PERIOD_MS + GOVERNOR_PAUSE_MS + 1, 5)
    expect(s.restarts).toEqual([0, GOVERNOR_PERIOD_MS + GOVERNOR_PAUSE_MS + 1])
    s.tracking.measuring = true
    s.a.govern(10_000, 5)
    expect(s.restarts).toHaveLength(2)
  })

  it('does nothing without a face filter, and nothing at all when adaptation is off', async () => {
    const flat = setup({ stack: [filter(false)], rateHz: 1 })
    await flat.a.updateTracking()
    govern(flat.a, 0, 30_000)
    expect(flat.events).toEqual([])
    const off = setup({ adaptation: false, rateHz: 1 })
    await off.a.updateTracking()
    govern(off.a, 0, 30_000)
    off.a.reset()
    expect(off.events).toEqual([])
    expect(off.a.hidden).toBe(false)
    expect(off.a.missedFrames).toBeNaN()
  })
})

describe('Adaptation: rendering resolution (spec §16.5)', () => {
  const info = (now: number, presentedFrames: number): VideoFrameInfo => ({ now, mediaTime: now / 1000, width: 64, height: 48, presentedFrames })

  it('lowers the scale while frames are missed, and goes back to full resolution when nothing is drawn', () => {
    const s = setup()
    // Every other frame of the video is not rendered.
    for (let i = 0; i < 300; i++) s.a.frame(info(i * 33, i * 2), true, false)
    expect(s.scales.length).toBeGreaterThan(0)
    expect(Math.min(...s.scales)).toBeLessThan(1)
    expect(s.a.missedFrames).toBeGreaterThan(0)
    s.a.frame(info(10_000, 600), false, false)
    expect(s.scales.at(-1)).toBe(1)
  })

  it('pauses while an output records or the context is lost, and is off when asked', () => {
    const s = setup()
    for (let i = 0; i < 300; i++) s.a.frame(info(i * 33, i * 2), true, true)
    expect(s.scales).toEqual([])
    const off = setup({ adaptiveResolution: false })
    for (let i = 0; i < 300; i++) off.a.frame(info(i * 33, i * 2), true, false)
    off.a.resetResolution()
    expect(off.scales).toEqual([])
  })
})
