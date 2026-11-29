/**
 * The engine's orchestration in Node (#233), on a fake compositor (`engine-harness.ts`): the stack, the sources and
 * their regimes, the frames, tracking, events, GPU context loss, stats, dispose. The pixels are the browser tests'.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memorySource } from '../src/engine/assets.ts'
import { Engine, createEngine } from '../src/engine/engine.ts'
import { GpuContextLostError, IncompatibleSourceError, OuafError } from '../src/engine/errors.ts'
import type { OuafPlugin } from '../src/engine/plugin.ts'
import { FakeCanvas, FakeView, fakeFences, fakeTrackerPlugin, frameImage, installBrowserGlobals, manifest, nodeEngine, testLayersPlugin } from './engine-harness.ts'
import { runtime, tick } from './script-helpers.ts'

let browser: ReturnType<typeof installBrowserGlobals>

beforeEach(() => {
  browser = installBrowserGlobals()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const filter = (id: string, extra: Record<string, unknown> = {}) => memorySource({ manifest: manifest(id, extra) })
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('Engine in Node: construction and plugins', () => {
  it('builds its compositor through EngineInternals and renders into the canvas given', () => {
    const { engine, view, canvas } = nodeEngine()
    expect(view.options.canvas).toBe(canvas)
    expect(engine.canvas).toBe(canvas)
    expect(engine.assetsBaseUrl).toBe('https://engine.test/ouaf/')
    expect([...engine.plugins]).toEqual([['test', '1.0.0']])
    expect(engine.regime).toBe('live')
    expect(engine.faceCount).toBe(0)
    expect(engine.performance).toEqual({ state: 'ok', dropped: [], trackingHz: 0 })
    expect(engine.contextLost).toBe(false)
  })

  it('needs WebGL without internals: createEngine fails in Node', () => {
    expect(() => createEngine({ canvas: new FakeCanvas() as unknown as HTMLCanvasElement, assetsBaseUrl: '/', builtins: false })).toThrow()
  })

  it('checks maxFaces, takes the governor tuning, and resolves assetsBaseUrl as a folder', () => {
    expect(() => nodeEngine({ maxFaces: 0 })).toThrow(RangeError)
    expect(() => nodeEngine({ maxFaces: 17 })).toThrow(RangeError)
    expect(() => nodeEngine({ maxFaces: 1.5 })).toThrow(/maxFaces must be an integer from 1 to 16, got 1.5/)
    expect(() => nodeEngine({ adaptation: { floorHz: 10 } }).engine.dispose()).not.toThrow()
    expect(nodeEngine({ assetsBaseUrl: 'https://engine.test/files' }).engine.assetsBaseUrl).toBe('https://engine.test/files/')
  })

  it('refuses plugins that conflict, and trackers after creation', () => {
    const { engine } = nodeEngine()
    expect(() => engine.use({ name: 'Bad Name', version: '1.0.0' })).toThrow(/Invalid plugin name/)
    expect(() => engine.use({ name: 'test', version: '1.0.0' })).toThrow(/already installed/)
    expect(() => engine.use({ name: 'acme', version: '1.0.0', vocabulary: { layers: [{ type: 'test:pass', schema: {} as never, stage: 'color', since: '1.0', anchored: false }] } })).toThrow(OuafError)
    const undeclared: OuafPlugin = { name: 'ghost', version: '1.0.0', setup: (api) => api.registerLayerType({ type: 'ghost:x', create: () => ({}) as never }) }
    expect(() => engine.use(undeclared)).toThrow(/without declaring it/)
    const tracker: OuafPlugin = { name: 'late', version: '1.0.0', setup: (api) => api.registerTracker({ id: 'late', create: async () => ({}) as never }) }
    expect(() => engine.use(tracker)).toThrow(/installed when the engine is created/)
    const dup: OuafPlugin = { name: 'dup', version: '1.0.0', setup: (api) => api.registerLayerType({ type: 'test:pass', create: () => ({}) as never }) }
    expect(() => engine.use(dup)).toThrow(/already registered/)
    // A third-party plugin prefixes what it adds to the vocabulary with its name.
    const unprefixed: OuafPlugin = { name: 'acme', version: '1.0.0', vocabulary: { layers: [{ type: 'glow', schema: {} as never, stage: 'color', since: '1.0', anchored: false }] } }
    expect(() => engine.use(unprefixed)).toThrow(/must prefix layer type "glow": "acme:glow"/)
    // Refused plugins leave nothing installed.
    expect([...engine.plugins.keys()]).toEqual(['test'])
  })
})

describe('Engine in Node: the filter stack', () => {
  it('adds filters on top, draws their passes and objects in stack order, and moves and removes them', async () => {
    const { engine, view, layers } = nodeEngine()
    const a = await engine.addFilter(filter('a'))
    const b = await engine.addFilter(filter('b', { layers: [{ type: 'test:object' }, { type: 'test:overlay' }] }))
    expect(engine.filters.map((f) => f.id)).toEqual(['a', 'b'])
    expect([a.index, b.index]).toEqual([0, 1])
    expect(view.objects.children).toHaveLength(1)
    expect(view.overlay.children).toHaveLength(1)

    await engine.pushFrame(frameImage(), 0)
    expect(view.rendered.at(-1)!.color).toHaveLength(1)
    expect(layers.created.every((l) => l.instance.updates === 1)).toBe(true)

    a.moveTo(5)
    expect(engine.filters.map((f) => f.id)).toEqual(['b', 'a'])
    b.enabled = false
    expect(view.objects.children).toHaveLength(0)
    await engine.pushFrame(frameImage(), 1 / 30)
    // A disabled filter is not updated, and its layers are suspended once.
    const bObject = layers.created.find((l) => l.decl.type === 'test:object')!.instance
    expect(bObject.updates).toBe(1)
    expect(bObject.suspended).toBe(1)

    a.remove()
    expect(a.removed).toBe(true)
    expect(engine.filters.map((f) => f.id)).toEqual(['b'])
    expect(layers.created[0]!.instance.disposed).toBe(true)
  })

  it('keeps the stack as it was when a filter fails to load or a param is refused', async () => {
    const { engine } = nodeEngine()
    const kept = await engine.addFilter(filter('kept', { params: { tint: { type: 'number', default: 0, min: 0, max: 1 } } }))
    const code = (p: Promise<unknown>) => p.then(() => 'loaded', (e: unknown) => (e as OuafError).code)
    expect(await code(engine.addFilter(filter('bad', { layers: [{ type: 'test:pass', anchor: 'nose' }] })))).toBe('invalid-manifest')
    expect(await code(engine.addFilter(filter('mood', { requires: { plugins: ['mood@^1'] } })))).toBe('missing-plugin')
    expect(await code(engine.addFilter(filter('future', { engine: '^2' })))).toBe('incompatible-engine')
    expect(await code(engine.addFilter(filter('param', { params: { tint: { type: 'number', default: 0, min: 0, max: 1 } } }), { tint: 5 }))).toBe('invalid-param')
    expect(() => kept.setParam('tint', 5)).toThrow(expect.objectContaining({ code: 'invalid-param' }))
    expect(engine.filters.map((f) => f.id)).toEqual(['kept'])
    expect(kept.params).toEqual({ tint: 0 })
  })

  it('swaps the whole stack at once, and keeps the old one when a filter fails to load', async () => {
    const { engine, layers } = nodeEngine()
    await engine.setFilters([filter('a'), filter('b')])
    const kept = layers.created.map((l) => l.instance)
    await expect(engine.setFilters([filter('c'), filter('bad', { layers: [{ type: 'test:nope' }] })])).rejects.toThrow(OuafError)
    expect(engine.filters.map((f) => f.id)).toEqual(['a', 'b'])
    expect(kept.every((l) => !l.disposed)).toBe(true)
    // The filter that did load is freed.
    expect(layers.created.find((l) => !kept.includes(l.instance))!.instance.disposed).toBe(true)

    const handles = await engine.setFilters([{ src: filter('c'), params: {} }])
    expect(handles.map((h) => h.id)).toEqual(['c'])
    expect(kept.every((l) => l.disposed)).toBe(true)
  })

  it('warns when several filters draw a background, and shows only the last one', async () => {
    const { engine, view, warnings } = nodeEngine()
    await engine.addFilter(filter('first', { layers: [{ type: 'test:background' }] }))
    await engine.addFilter(filter('second', { layers: [{ type: 'test:background' }] }))
    expect(warnings.map((w) => w.code)).toEqual(['background-conflict'])
    expect(warnings[0]!.message).toContain('"second"')
    await engine.pushFrame(frameImage(), 0)
    expect(view.rendered.at(-1)!.background).toHaveLength(1)
  })

  it('sends messages to every script, and refuses invalid ones', async () => {
    const { engine } = nodeEngine()
    await engine.addFilter(filter('a'))
    expect(() => engine.send('hello', { n: 1 })).not.toThrow()
    expect(() => engine.send('1bad')).toThrow(OuafError)
    expect(() => engine.send('fn', { f: () => 1 })).toThrow(OuafError)
  })

  it('creates the render passes of plugins, drawn after the filters', async () => {
    const created: string[] = []
    const pass: OuafPlugin = {
      name: 'grade',
      version: '1.0.0',
      setup: (api) =>
        api.registerRenderPass({
          id: 'grade',
          create: async (ctx) => {
            created.push(ctx.filterId)
            ctx.warn('a pass warning')
            return { kind: 'pass', stage: 'color', active: true, update() {}, render() {}, dispose() {} }
          },
        }),
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // Created with the engine, before any listener: the warning goes to the console.
    const { engine, view } = nodeEngine({ plugins: [pass] })
    await flush()
    expect(created).toEqual(['pass:grade'])
    expect(warn).toHaveBeenCalledWith('[ouaf] Render pass "grade": a pass warning (render-pass)')
    await engine.pushFrame(frameImage(), 0)
    expect(view.rendered.at(-1)!.color).toHaveLength(1)
  })
})

describe('Engine in Node: frames given by the host (file regime)', () => {
  it('tracks each frame at its media time, then draws it with the faces found', async () => {
    const tracker = fakeTrackerPlugin({ faces: 2 })
    const { engine, view } = nodeEngine({ plugins: [tracker.plugin], maxFaces: 2 })
    await engine.addFilter(filter('face', { requires: { face: true, plugins: ['test@^1'] } }))
    await engine.pushFrame(frameImage(), 0.5)
    await engine.pushFrame(frameImage(), 0.6)
    expect(engine.regime).toBe('file')
    expect(tracker.state.tracked).toEqual([0.5, 0.6])
    expect(engine.faceCount).toBe(2)
    expect(view.begun).toBe(2)
    expect(view.rendered).toHaveLength(2)
    // A time earlier than the previous one starts a new run: the tracker's temporal state is reset.
    const resets = tracker.state.resets
    await engine.pushFrame(frameImage(), 0)
    expect(tracker.state.resets).toBe(resets + 1)
  })

  it('does not track for a stack without face filters', async () => {
    const tracker = fakeTrackerPlugin()
    const { engine } = nodeEngine({ plugins: [tracker.plugin] })
    await engine.addFilter(filter('flat'))
    await engine.pushFrame(frameImage(), 0)
    expect(tracker.state.tracked).toEqual([])
    expect(engine.faceCount).toBe(0)
  })

  it('emits expression events from the tracking results (faceEnter on a new face)', async () => {
    const tracker = fakeTrackerPlugin({ faces: 1 })
    const { engine } = nodeEngine({ plugins: [tracker.plugin] })
    const face = await engine.addFilter(filter('face', { requires: { face: true, plugins: ['test@^1'] } }))
    const events: string[] = []
    face.on('expression', (e) => void events.push(e.name))
    await engine.pushFrame(frameImage(), 0)
    expect(events).toContain('faceEnter')
  })

  it('rejects what it cannot read', async () => {
    const { engine } = nodeEngine()
    await expect(engine.pushFrame({} as never, 0)).rejects.toThrow(IncompatibleSourceError)
    await expect(engine.pushFrame(frameImage(), Number.NaN)).rejects.toThrow(RangeError)
    await expect(engine.pushFrame(engine.canvas as never, 0)).rejects.toThrow(/its own output/)
    await expect(engine.pushFrame(frameImage(0, 0), 0)).rejects.toThrow(/no pixels/)
    const tainted = new FakeCanvas()
    tainted.tainted = true
    await expect(engine.pushFrame(tainted as never, 0)).rejects.toThrow(/tainted/)
  })
})

describe('Engine in Node: sources', () => {
  it('reads a canvas on every animation frame (live regime), and stops with clearSource', async () => {
    const tracker = fakeTrackerPlugin()
    const { engine, view } = nodeEngine({ plugins: [tracker.plugin] })
    await engine.addFilter(filter('face', { requires: { face: true, plugins: ['test@^1'] } }))
    const canvas = frameImage()
    await engine.setSource(canvas, { mirror: true })
    expect(engine.regime).toBe('live')
    expect(view.source).toBe(canvas)
    expect(view.mirrored).toBe(true)
    await flush()
    browser.animationFrame(1000)
    browser.animationFrame(1033)
    expect(view.rendered).toHaveLength(2)
    expect(view.frame).toBe(canvas)
    expect(tracker.state.tracked).toEqual([1, 1.033])
    engine.clearSource()
    browser.animationFrame(1066)
    expect(view.rendered).toHaveLength(2)
  })

  it('reports a canvas that becomes unreadable, and stops reading it', async () => {
    const { engine, errors } = nodeEngine()
    const canvas = new FakeCanvas()
    await engine.setSource(canvas as never)
    canvas.tainted = true
    for (let i = 0; i < 60; i++) browser.animationFrame(i * 16)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(IncompatibleSourceError)
    // The source is cleared: the frame already requested does nothing, and asks for no other.
    browser.animationFrame(2000)
    expect(browser.pending).toBe(0)
    expect(errors).toHaveLength(1)
  })

  it('tracks a still image once and draws it on every animation frame (file regime)', async () => {
    class FakeBitmap {
      width = 32
      height = 32
    }
    vi.stubGlobal('ImageBitmap', FakeBitmap)
    const tracker = fakeTrackerPlugin()
    const { engine, view } = nodeEngine({ plugins: [tracker.plugin] })
    await engine.addFilter(filter('face', { requires: { face: true, plugins: ['test@^1'] } }))
    await engine.setSource(new FakeBitmap() as never)
    expect(engine.regime).toBe('file')
    for (let i = 0; i < 3; i++) {
      await flush()
      browser.animationFrame(100 + i * 16)
      await flush()
    }
    expect(view.rendered.length).toBeGreaterThanOrEqual(2)
    expect(tracker.state.tracked).toEqual([0])
  })

  it('refuses what is not a source', async () => {
    const { engine } = nodeEngine()
    await expect(engine.setSource({ kind: 'rtsp' })).rejects.toThrow(/Unsupported source: Object/)
    await expect(engine.setSource(engine.canvas as never)).rejects.toThrow(IncompatibleSourceError)
  })

  it('opens the sources of source plugins, and disposes them when they stop', async () => {
    const disposed: string[] = []
    const video = Object.assign(new EventTarget(), { videoWidth: 64, videoHeight: 48, requestVideoFrameCallback: () => 1, cancelVideoFrameCallback() {} })
    const plugin: OuafPlugin = {
      name: 'rtsp',
      version: '1.0.0',
      setup: (api) =>
        api.registerSource({
          id: 'rtsp',
          accepts: (input) => (input as { kind?: string }).kind === 'rtsp',
          create: async () => ({ video: video as never, mirrored: false, width: 64, height: 48, disposed: false, dispose: () => void disposed.push('rtsp') }),
        }),
    }
    const { engine } = nodeEngine({ plugins: [plugin] })
    await engine.setSource({ kind: 'rtsp' })
    expect(engine.regime).toBe('live')
    engine.clearSource()
    expect(disposed).toEqual(['rtsp'])
  })
})

describe('Engine in Node: GPU context loss (spec §11, §15.5)', () => {
  it('disables the filters whose shader was drawing, reports them, and resumes once restored', async () => {
    const { engine, canvas, view, warnings, errors } = nodeEngine()
    const shader = await engine.addFilter(filter('shader', { layers: [{ type: 'test:shader' }] }))
    const plain = await engine.addFilter(filter('plain'))
    await engine.pushFrame(frameImage(), 0)
    const lost = new Event('webglcontextlost', { cancelable: true })
    canvas.dispatchEvent(lost)
    expect(lost.defaultPrevented).toBe(true)
    expect(engine.contextLost).toBe(true)
    expect(shader.enabled).toBe(false)
    expect(plain.enabled).toBe(true)
    expect(warnings.map((w) => w.code)).toEqual(['gpu-context-lost'])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(GpuContextLostError)
    // Nothing is drawn while lost.
    const rendered = view.rendered.length
    await engine.pushFrame(frameImage(), 1 / 30)
    expect(view.rendered).toHaveLength(rendered)
    canvas.dispatchEvent(new Event('webglcontextrestored'))
    expect(engine.contextLost).toBe(false)
    await engine.pushFrame(frameImage(), 2 / 30)
    expect(view.rendered).toHaveLength(rendered + 1)
  })

  it('blames no filter for a loss while the page is hidden', async () => {
    const { engine, canvas, errors, warnings } = nodeEngine({ hidden: () => true })
    const shader = await engine.addFilter(filter('shader', { layers: [{ type: 'test:shader' }] }))
    await engine.pushFrame(frameImage(), 0)
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
    expect(shader.enabled).toBe(true)
    expect(errors).toEqual([])
    expect(warnings[0]!.message).not.toContain('disabled')
  })
})

describe('Engine in Node: stats (#34)', () => {
  /** A layer type whose update takes `ms` of the (mocked) clock. */
  function slowPlugin(clock: { now: number }, ms: number): OuafPlugin {
    return {
      name: 'slow',
      version: '1.0.0',
      vocabulary: { layers: [{ type: 'slow:layer', schema: { type: 'object' } as never, stage: 'color', since: '1.0', anchored: false }] },
      setup: (api) =>
        api.registerLayerType({
          type: 'slow:layer',
          create: () => ({ kind: 'pass', stage: 'color', active: true, update: () => void (clock.now += ms), render() {}, dispose() {} }),
        }),
    }
  }

  async function run(ms: number) {
    const clock = { now: 10_000 }
    vi.spyOn(performance, 'now').mockImplementation(() => clock.now)
    const { engine, warnings } = nodeEngine({ plugins: [slowPlugin(clock, ms)] })
    await engine.addFilter(memorySource({ manifest: manifest('slow', { requires: { plugins: ['slow@^1'] }, layers: [{ type: 'slow:layer' }] }) }))
    const stats: Array<{ fps: number; frameMs: number; frameMsMax: number; faces: number; width: number }> = []
    engine.on('stats', (s) => void stats.push(s))
    // A frame every 100 ms of the clock.
    for (let t = 10_000; t <= 14_000; t += 100) {
      clock.now = Math.max(clock.now, t)
      await engine.pushFrame(frameImage(), t / 1000)
    }
    return { stats, warnings }
  }

  it('emits stats about once a second, with the frame time measured', async () => {
    const { stats, warnings } = await run(10)
    expect(stats.length).toBeGreaterThanOrEqual(3)
    expect(stats[1]!.fps).toBeGreaterThan(8)
    expect(stats[1]!.fps).toBeLessThan(12)
    expect(stats[1]!.frameMs).toBeCloseTo(10)
    expect(stats[1]!.frameMsMax).toBeCloseTo(10)
    expect(stats[1]!.width).toBe(64)
    expect(warnings).toEqual([])
  })

  it('warns once when the stack takes over half of the frame interval for three windows in a row', async () => {
    const { warnings } = await run(80)
    const heavy = warnings.filter((w) => w.code === 'heavy-stack')
    expect(heavy).toHaveLength(1)
    expect(heavy[0]!.message).toContain('("slow")')
  })
})

describe('Engine in Node: dispose', () => {
  it('frees everything once, and refuses every later call', async () => {
    const tracker = fakeTrackerPlugin()
    const { engine, view, layers } = nodeEngine({ plugins: [tracker.plugin] })
    await engine.addFilter(filter('face', { requires: { face: true, plugins: ['test@^1'] } }))
    await engine.pushFrame(frameImage(), 0)
    const listener = vi.fn()
    engine.on('stats', listener)
    engine.dispose()
    engine.dispose()
    expect(engine.disposed).toBe(true)
    expect(view.disposed).toBe(true)
    expect(view.contextLost).toBe(1)
    expect(layers.created.every((l) => l.instance.disposed)).toBe(true)
    expect(tracker.state.disposed).toBe(1)
    expect(engine.filters).toEqual([])
    expect(engine.on('stats', listener)).toBeTypeOf('function')
    await expect(engine.addFilter(filter('late'))).rejects.toThrow(/disposed/)
    await expect(engine.setSource(frameImage())).rejects.toThrow(/disposed/)
    expect(() => engine.send('x')).toThrow(/disposed/)
    expect(() => engine.snapshot()).toThrow(/disposed/)
    expect(() => engine.use({ name: 'later', version: '1.0.0' })).toThrow(/disposed/)
  })

  it('rejects an addFilter still loading when the engine is disposed', async () => {
    const { engine, layers } = nodeEngine()
    const pending = engine.addFilter(filter('slow'))
    engine.dispose()
    await expect(pending).rejects.toThrow(/disposed/)
    expect(layers.created.every((l) => l.instance.disposed)).toBe(true)
  })
})

/** A `<video>`: frames are presented by hand (`requestVideoFrameCallback`). */
class FakeVideo extends EventTarget {
  videoWidth = 64
  videoHeight = 48
  srcObject: unknown = null
  readonly callbacks: Array<(now: number, meta: Record<string, number>) => void> = []
  requestVideoFrameCallback(cb: (now: number, meta: Record<string, number>) => void) {
    this.callbacks.push(cb)
    return this.callbacks.length
  }
  cancelVideoFrameCallback() {}
  present(now: number, mediaTime: number, presentedFrames: number) {
    for (const cb of this.callbacks.splice(0)) cb(now, { mediaTime, presentedFrames, width: 64, height: 48 })
  }
}

describe('Engine in Node: video sources (live)', () => {
  it('renders each presented frame of a <video>, tracked at its media time', async () => {
    vi.stubGlobal('HTMLVideoElement', FakeVideo)
    const tracker = fakeTrackerPlugin()
    const { engine, view } = nodeEngine({ plugins: [tracker.plugin] })
    await engine.addFilter(filter('face', { requires: { face: true, plugins: ['test@^1'] } }))
    const video = new FakeVideo()
    await engine.setSource(video as never)
    expect(engine.regime).toBe('live')
    for (let i = 1; i <= 3; i++) video.present(1000 + i * 33, i / 30, i)
    expect(view.rendered).toHaveLength(3)
    expect(tracker.state.tracked).toEqual([1 / 30, 2 / 30, 3 / 30])
  })

  it('lowers the rendering resolution while frames of the video are missed, and restores it for a new source', async () => {
    vi.stubGlobal('HTMLVideoElement', FakeVideo)
    const { engine, view } = nodeEngine({ adaptation: true })
    await engine.addFilter(filter('flat'))
    const video = new FakeVideo()
    await engine.setSource(video as never)
    const scales: number[] = []
    const set = view.setRenderScale.bind(view)
    view.setRenderScale = (scale) => (scales.push(scale), set(scale))
    // Every other frame of the video is not rendered (the drop does not help here: it is tried, then undone).
    for (let i = 1; i <= 200; i++) video.present(i * 33, i / 30, i * 2)
    expect(Math.min(...scales)).toBeLessThan(1)
    await engine.setSource(new FakeVideo() as never)
    expect(view.renderScale).toBe(1)
  })

  it('gives up a source plugin\'s source still opening when another source is set', async () => {
    const disposed: number[] = []
    let open!: () => void
    const plugin: OuafPlugin = {
      name: 'slow',
      version: '1.0.0',
      setup: (api) =>
        api.registerSource({
          id: 'slow',
          accepts: (input) => (input as { kind?: string }).kind === 'slow',
          create: () =>
            new Promise((resolve) => {
              open = () => resolve({ video: new FakeVideo() as never, mirrored: false, width: 64, height: 48, disposed: false, dispose: () => void disposed.push(1) })
            }),
        }),
    }
    const { engine } = nodeEngine({ plugins: [plugin] })
    const first = engine.setSource({ kind: 'slow' })
    await engine.pushFrame(frameImage(), 0)
    open()
    await first
    expect(disposed).toEqual([1])
    expect(engine.regime).toBe('file')
  })
})

describe('Engine in Node: scripts (spec §12)', () => {
  it('runs a filter\'s script and delivers what it emits to the handle and to the engine', async () => {
    const tracker = fakeTrackerPlugin()
    const { engine } = nodeEngine({ plugins: [tracker.plugin], openSandbox: async () => runtime() })
    const source = memorySource({
      manifest: manifest('game', { requires: { face: true, plugins: ['test@^1'] }, script: { entry: 'script.js', on: ['message:go'] } }),
      files: { 'script.js': `export default { on: { 'message:go'(f, { data }) { f.emit('went', data) } } }` },
    })
    const handle = await engine.addFilter(source)
    const own: unknown[] = []
    const all: unknown[] = []
    handle.on('filter:went', (data) => void own.push(data))
    engine.on('filter:went', (e) => void all.push([e.filter.id, e.data]))
    engine.send('go', 7)
    for (let i = 0; i < 4; i++) {
      await engine.pushFrame(frameImage(), i / 30)
      await tick()
    }
    expect(own).toEqual([7])
    expect(all).toEqual([['game', 7]])
    handle.send('go', 8)
    for (let i = 4; i < 8; i++) {
      await engine.pushFrame(frameImage(), i / 30)
      await tick()
    }
    expect(own).toEqual([7, 8])
  })
})

describe('Engine in Node: listeners and reports', () => {
  it('turns a throwing listener into a warning, and logs a throwing warning listener', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { engine, warnings } = nodeEngine()
    engine.on('sourceEnd', () => {
      throw new Error('host bug')
    })
    const onStats = vi.fn()
    engine.on('stats', onStats)
    engine.off('stats', onStats)
    engine.on('warning', () => {
      throw new Error('warning bug')
    })
    await engine.addFilter(filter('a', { layers: [{ type: 'test:background' }] }))
    await engine.addFilter(filter('b', { layers: [{ type: 'test:background' }] }))
    expect(warnings.map((w) => w.code)).toEqual(['background-conflict'])
    expect(error).toHaveBeenCalledWith('[ouaf] A warning listener threw:', expect.any(Error))
  })

  it('reports a throwing listener once as a "listener" warning, and goes on rendering', async () => {
    const clock = { now: 10_000 }
    vi.spyOn(performance, 'now').mockImplementation(() => clock.now)
    const { engine, view, warnings } = nodeEngine()
    await engine.addFilter(filter('a'))
    const off = engine.on('stats', () => {
      off()
      throw new Error('stats listener')
    })
    for (let t = 10_000; t <= 13_000; t += 100) {
      clock.now = t
      await engine.pushFrame(frameImage(), t / 1000)
    }
    expect(warnings).toEqual([{ code: 'listener', message: 'An event listener threw: Error: stats listener' }])
    expect(view.rendered).toHaveLength(31)
  })

  it('logs warnings and errors to the console without listeners', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failing: OuafPlugin = {
      name: 'broken',
      version: '1.0.0',
      setup: (api) => api.registerRenderPass({ id: 'broken', create: async () => { throw new Error('no GPU') } }),
    }
    const engine = new Engine(
      { canvas: new FakeCanvas() as never, assetsBaseUrl: 'https://engine.test/', builtins: false, plugins: [testLayersPlugin(), failing] },
      { compositor: (o) => new FakeView(o), gpu: fakeFences().gl },
    )
    await flush()
    expect(error).toHaveBeenCalledWith('[ouaf]', expect.objectContaining({ message: 'no GPU' }))
    await engine.addFilter(filter('a', { layers: [{ type: 'test:background' }] }))
    await engine.addFilter(filter('b', { layers: [{ type: 'test:background' }] }))
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[ouaf\] Several filters draw a background .* \(background-conflict\)$/))
    engine.dispose()
  })
})

describe('Engine in Node: inputs it refuses', () => {
  it('loads filters only from URLs, packages and filter sources', async () => {
    const { engine } = nodeEngine()
    await expect(engine.addFilter(42 as never)).rejects.toThrow(/Cannot load a filter from number/)
    await expect(engine.addFilter('https://filters.test/hat/')).rejects.toThrow()
    await expect(engine.addFilter(new Uint8Array([1, 2, 3]))).rejects.toThrow(OuafError)
  })

  it('cannot record or stream without the browser APIs, nor export anything but an OfflineVideoSource', () => {
    const { engine } = nodeEngine()
    expect(() => engine.record()).toThrow(OuafError)
    expect(() => engine.outputStream()).toThrow()
    expect(() => engine.export({} as never)).toThrow(IncompatibleSourceError)
  })

  it('refuses a pass layer outside the pass stages', async () => {
    const odd: OuafPlugin = {
      name: 'odd',
      version: '1.0.0',
      vocabulary: { layers: [{ type: 'odd:pass', schema: { type: 'object' } as never, stage: 'color', since: '1.0', anchored: false }] },
      setup: (api) => api.registerLayerType({ type: 'odd:pass', create: () => ({ kind: 'pass', stage: 'objects', active: true, update() {}, render() {}, dispose() {} }) as never }),
    }
    const { engine } = nodeEngine({ plugins: [odd] })
    await expect(engine.addFilter(memorySource({ manifest: manifest('odd', { requires: { plugins: ['odd@^1'] }, layers: [{ type: 'odd:pass' }] }) }))).rejects.toThrow(/cannot be in stage "objects"/)
  })
})

describe('Engine class', () => {
  it('is what createEngine builds', () => {
    expect(Engine.name).toBe('Engine')
  })
})
