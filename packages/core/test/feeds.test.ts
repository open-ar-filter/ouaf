import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OuafError } from '../src/engine/errors.ts'
import { CANVAS_CHECK_FRAMES, OFFLINE_LATE_MS, runCanvas, runExport, runOffline, runStill, scriptsSettled, type Feed, type FeedHost } from '../src/engine/feeds.ts'
import type { FrameImage } from '../src/frame-image.ts'
import type { OfflineVideoSource } from '../src/offline-video.ts'
import { FakeCanvas, installBrowserGlobals } from './engine-harness.ts'
import { fakeEnv } from './fake-webcodecs.ts'

let browser: ReturnType<typeof installBrowserGlobals>

beforeEach(() => {
  browser = installBrowserGlobals()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** A host that records what the loops ask of it; `feed` is the current feed. */
function host(feed: Feed | undefined) {
  const log: string[] = []
  const h = {
    feed,
    disposed: false,
    tracking: {
      starting: undefined as Promise<unknown> | undefined,
      active: true,
      configVersion: 1,
      submit: (_input: unknown, now: number) => void log.push(`submit ${now}`),
      track: async (_input: unknown, _now: number, time: number, still?: boolean) => void log.push(`track ${time}${still ? ' still' : ''}`),
    },
    view: { setFrame: () => void log.push('setFrame'), beginFrame: () => void log.push('begin') },
    outputs: { hold: () => ({ canvas: { width: 64, height: 48 } as HTMLCanvasElement, release: () => void log.push('release') }) },
    draw: (time: number) => void log.push(`draw ${time}`),
    trackedIn: () => {},
    fileFrame: async (_feed: Feed, _image: FrameImage, time: number) => void log.push(`frame ${time}`),
    scriptsSettled: () => undefined as Promise<unknown> | undefined,
    failed: (_feed: Feed, error: unknown) => void log.push(`failed ${error instanceof Error ? error.message : String(error)}`),
    ended: (frames: number, time: number) => void log.push(`ended ${frames} ${time}`),
    clearSource: () => {
      log.push('clear')
      h.feed = undefined
    },
    scratch: () => new FakeCanvas().getContext('2d') as OffscreenCanvasRenderingContext2D,
    warn: (code: string, message: string) => void log.push(`warn ${code}: ${message}`),
  }
  return { host: h as FeedHost & typeof h, log }
}

/** An offline clip of `times` (s); `failAt` makes that read throw. */
function clip(times: number[], options: { loop?: boolean; rate?: number; failAt?: number; audioError?: string } = {}) {
  let i = 0
  const closed: number[] = []
  const c = {
    label: 'clip.mp4',
    loop: options.loop ?? false,
    rate: options.rate ?? Infinity,
    disposed: false,
    duration: times.length / 30,
    frameCount: times.length,
    audioError: options.audioError,
    audioSamples: () => undefined,
    restarts: 0,
    restart() {
      i = 0
      c.restarts++
    },
    async read() {
      if (i === options.failAt) throw new Error('decode failed')
      const time = times[i++]
      if (time === undefined) return undefined
      return { time, image: {} as FrameImage, close: () => void closed.push(time) }
    },
  }
  return { clip: c as unknown as OfflineVideoSource & typeof c, closed }
}

describe('runCanvas (live)', () => {
  it('submits and draws the canvas on every animation frame while it is the feed', () => {
    const canvas = new FakeCanvas() as unknown as OffscreenCanvas
    const feed: Feed = { kind: 'canvas', canvas, raf: 0 }
    const { host: h, log } = host(feed)
    runCanvas(h, feed)
    browser.animationFrame(1000)
    expect(log).toEqual(['setFrame', 'submit 1000', 'begin', 'draw 1'])
    h.feed = undefined
    browser.animationFrame(1016)
    expect(log).toHaveLength(4)
  })

  it('checks every so often that the canvas can still be read', () => {
    const canvas = new FakeCanvas()
    const feed: Feed = { kind: 'canvas', canvas: canvas as unknown as OffscreenCanvas, raf: 0 }
    const { host: h, log } = host(feed)
    runCanvas(h, feed)
    canvas.tainted = true
    for (let i = 1; i <= CANVAS_CHECK_FRAMES; i++) browser.animationFrame(i * 16)
    expect(log.filter((l) => l.startsWith('failed'))).toHaveLength(1)
    expect(log.filter((l) => l.startsWith('draw'))).toHaveLength(CANVAS_CHECK_FRAMES - 1)
  })
})

describe('runStill (file)', () => {
  it('tracks the image once per tracking configuration, and draws it on every animation frame', async () => {
    const feed: Feed = { kind: 'still', image: {} as FrameImage, raf: 0 }
    const { host: h, log } = host(feed)
    let settled = 0
    h.scriptsSettled = () => (++settled === 2 ? Promise.resolve() : undefined)
    const done = runStill(h, feed)
    const frame = async (now: number) => {
      await Promise.resolve()
      browser.animationFrame(now)
      for (let i = 0; i < 5; i++) await Promise.resolve()
    }
    vi.spyOn(performance, 'now').mockReturnValue(1000)
    await frame(1000)
    await frame(1016)
    h.tracking.configVersion = 2 // reconfigured (another stack)
    await frame(1500)
    h.feed = undefined
    await frame(1516)
    await done
    expect(log.filter((l) => l.startsWith('track'))).toEqual(['track 0 still', 'track 0.5 still'])
    expect(log.filter((l) => l.startsWith('draw'))).toEqual(['draw 0', 'draw 0.016', 'draw 0.5'])
  })
})

describe('runOffline (file)', () => {
  it('renders every frame, then reports the end', async () => {
    const { clip: c, closed } = clip([0, 1 / 30, 2 / 30])
    const feed: Feed = { kind: 'offline', source: c }
    const { host: h, log } = host(feed)
    await runOffline(h, feed, c)
    expect(log).toEqual(['frame 0', `frame ${1 / 30}`, `frame ${2 / 30}`, `ended 3 ${2 / 30}`])
    expect(closed).toEqual([0, 1 / 30, 2 / 30])
  })

  it('loops a clip until another source is set', async () => {
    const { clip: c } = clip([0, 0.1], { loop: true })
    const feed: Feed = { kind: 'offline', source: c }
    const { host: h, log } = host(feed)
    h.fileFrame = async (_f, _i, time) => {
      log.push(`frame ${time}`)
      if (log.length === 5) h.feed = undefined
    }
    await runOffline(h, feed, c)
    expect(log).toEqual(['frame 0', 'frame 0.1', 'frame 0', 'frame 0.1', 'frame 0'])
    expect(c.restarts).toBe(2)
  })

  it('paces the frames at the clip rate, and runs late frames without catching up', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
    const { clip: c } = clip([0, 0.05, 0.1, 1], { rate: 1 })
    const feed: Feed = { kind: 'offline', source: c }
    const { host: h, log } = host(feed)
    const at: number[] = []
    h.fileFrame = async (_f, _i, time) => {
      at.push(performance.now())
      log.push(`frame ${time}`)
      // The third frame takes long: the fourth is late.
      if (time === 0.1) vi.advanceTimersByTime(OFFLINE_LATE_MS + 900)
    }
    const done = runOffline(h, feed, c)
    await vi.runAllTimersAsync()
    await done
    expect(log.at(-1)).toBe('ended 4 1')
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(49)
    expect(at[2]! - at[1]!).toBeGreaterThanOrEqual(49)
  })

  it('reports a frame that cannot be decoded', async () => {
    const { clip: c } = clip([0, 0.1], { failAt: 1 })
    const feed: Feed = { kind: 'offline', source: c }
    const { host: h, log } = host(feed)
    await runOffline(h, feed, c)
    expect(log).toEqual(['frame 0', 'failed decode failed'])
  })

  it('stops, closing the frame read, once another source is set', async () => {
    const { clip: c, closed } = clip([0, 0.1])
    const feed: Feed = { kind: 'offline', source: c }
    const { host: h, log } = host(feed)
    h.feed = { kind: 'push' }
    await runOffline(h, feed, c)
    expect(log).toEqual([])
    expect(closed).toEqual([0])
  })
})

describe('runExport (#137)', () => {
  beforeEach(() => {
    const { env } = fakeEnv(() => true, true)
    vi.stubGlobal('VideoEncoder', env.VideoEncoder)
    vi.stubGlobal('VideoFrame', env.VideoFrame)
  })

  it('renders and encodes every frame into an MP4, with progress, and reports the end', async () => {
    const { clip: c } = clip([0, 1 / 30, 2 / 30], { audioError: 'no AAC' })
    const feed: Feed = { kind: 'offline', source: c }
    const { host: h, log } = host(feed)
    const progress: number[] = []
    const blob = await runExport(h, feed, c, { onProgress: (p) => void progress.push(p.frame) }, () => false)
    expect(blob.type).toBe('video/mp4')
    expect(progress).toEqual([1, 2, 3])
    expect(log[0]).toBe('warn export-no-audio: clip.mp4: the audio track cannot be copied (no AAC); the export has no sound.')
    expect(log.slice(-2)).toEqual([`ended 3 ${2 / 30}`, 'release'])
  })

  it('reports a throwing progress callback and goes on', async () => {
    const { clip: c } = clip([0])
    const feed: Feed = { kind: 'offline', source: c }
    const { host: h, log } = host(feed)
    await runExport(h, feed, c, { onProgress: () => { throw new Error('ui') } }, () => false)
    expect(log).toContain('warn listener: An export progress callback threw: Error: ui')
  })

  it('stops with "aborted" when another source is set or it is cancelled, and "disposed" with the engine', async () => {
    const run = async (stop: (h: FeedHost & { feed: Feed | undefined; disposed: boolean }) => void, cancelled = false) => {
      const { clip: c } = clip([0, 0.1, 0.2])
      const feed: Feed = { kind: 'offline', source: c }
      const { host: h } = host(feed)
      h.fileFrame = async () => void stop(h)
      return (await runExport(h, feed, c, {}, () => cancelled).catch((e: unknown) => e)) as OuafError
    }
    expect((await run((h) => void (h.feed = undefined))).message).toBe('The export stopped: another source was set.')
    expect((await run((h) => void (h.feed = undefined), true)).message).toBe('The export was cancelled.')
    const disposed = await run((h) => {
      h.disposed = true
      h.feed = undefined
    })
    expect(disposed.code).toBe('disposed')
  })

  it('fails for a clip without frames, and clears the source', async () => {
    const { clip: c } = clip([])
    const feed: Feed = { kind: 'offline', source: c }
    const { host: h, log } = host(feed)
    await expect(runExport(h, feed, c, { audio: false }, () => false)).rejects.toThrow(/gave no frame/)
    expect(log).toEqual(['clear', 'release'])
  })
})

describe('scriptsSettled', () => {
  it('waits for the busy scripts only', async () => {
    expect(scriptsSettled([{ host: undefined }, { host: { settled: () => undefined } as never }])).toBeUndefined()
    let resolve!: () => void
    const busy = new Promise<void>((r) => (resolve = r))
    const waiting = scriptsSettled([{ host: { settled: () => busy } as never }, { host: undefined }])
    expect(waiting).toBeInstanceOf(Promise)
    resolve()
    await expect(waiting).resolves.toEqual([undefined])
  })
})
