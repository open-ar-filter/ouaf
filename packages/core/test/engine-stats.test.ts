import { describe, expect, it } from 'vitest'
import { FrameStats, HEAVY_STACK_WINDOWS, HeavyStackCheck, STATS_WINDOW_MS, heavyStackMessage } from '../src/engine/stats.ts'

describe('FrameStats (#34)', () => {
  it('closes a window once a second has passed since its first frame, with the means and the maximum', () => {
    const stats = new FrameStats()
    expect(stats.frameMs).toBeNaN()
    expect(stats.record(100, 4, 1)).toBeUndefined()
    expect(stats.record(600, 8, 1)).toBeUndefined()
    const w = stats.record(100 + STATS_WINDOW_MS, 6, 4)!
    expect(w.fps).toBeCloseTo(3)
    expect(w.frameMs).toBeCloseTo(6)
    expect(w.frameMsMax).toBe(8)
    expect(w.trackMs).toBeCloseTo(2)
    expect(stats.frameMs).toBeCloseTo(6)
    // The next window starts from that frame.
    expect(stats.record(1600, 2, 0)).toBeUndefined()
    expect(stats.record(2100, 2, 0)!.fps).toBeCloseTo(2)
  })

  it('starts over on reset', () => {
    const stats = new FrameStats()
    stats.record(100, 4, 0)
    stats.record(1100, 4, 0)
    stats.record(1500, 50, 0)
    stats.reset()
    expect(stats.frameMs).toBeNaN()
    expect(stats.record(5000, 1, 0)).toBeUndefined()
    const w = stats.record(6000, 3, 0)!
    expect(w.frameMs).toBe(2)
    expect(w.frameMsMax).toBe(3)
  })
})

describe('HeavyStackCheck (#34)', () => {
  it('tells once, after enough heavy windows in a row, until the stack changes', () => {
    const check = new HeavyStackCheck()
    // 30 fps: a 33 ms interval, heavy above 16.7 ms.
    for (let i = 1; i < HEAVY_STACK_WINDOWS; i++) expect(check.check(20, 30)).toBe(false)
    expect(check.check(10, 30)).toBe(false) // a light window breaks the series
    for (let i = 1; i < HEAVY_STACK_WINDOWS; i++) expect(check.check(20, 30)).toBe(false)
    expect(check.check(20, 30)).toBe(true)
    expect(check.check(20, 30)).toBe(false)
    check.reset()
    for (let i = 1; i < HEAVY_STACK_WINDOWS; i++) check.check(20, 30)
    expect(check.check(20, 30)).toBe(true)
  })

  it('ignores windows without frames', () => {
    const check = new HeavyStackCheck()
    for (let i = 0; i < 5; i++) expect(check.check(50, 0)).toBe(false)
    for (let i = 0; i < 5; i++) expect(check.check(50, Number.NaN)).toBe(false)
  })

  it('says which filters, how long and what share of the interval', () => {
    expect(heavyStackMessage(['a', 'b'], 25, 20)).toBe(
      'The filter stack ("a", "b") takes 25.0 ms per frame on the main thread, 50 % of the 50.0 ms between frames at 20 fps: it may not keep up on this device.',
    )
    expect(heavyStackMessage([], 25, 20)).toMatch(/^The filter stack takes 25.0 ms/)
  })
})
