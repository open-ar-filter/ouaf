import { expect, renderedFrames, test, type Page } from './fixtures.ts'

/**
 * Preparing the layers on the GPU when a filter is added (#271): its programs are compiled and its images uploaded
 * before it joins the stack, so neither the first face nor the first showing of a hidden layer does it in a frame.
 *
 * The engine's WebGL context counts the programs it links and the images it uploads (`texSubImage2D` of a decoded
 * image; video frames and the canvases texts are drawn on are not counted: they change while drawn). A filter held in
 * memory has a layer of every kind that draws, all hidden by one parameter, with the assets of other fixtures.
 */

interface GpuWork {
  /** `linkProgram` calls on the engine's canvas. */
  links: number
  /** Decoded images uploaded there (`ImageBitmap`, `<img>`, `ImageData`). */
  images: number
}

declare global {
  interface Window {
    gpuWork?: GpuWork
  }
}

/** Counts the GPU work of the engine's context (the tracker has contexts of its own), before the page's scripts run. */
function countGpuWork(): void {
  const work: GpuWork = { links: 0, images: 0 }
  window.gpuWork = work
  const proto = WebGL2RenderingContext.prototype
  const ours = (gl: WebGL2RenderingContext) => 'id' in gl.canvas && gl.canvas.id === 'canvas'
  const link = proto.linkProgram
  proto.linkProgram = function (program) {
    if (ours(this)) work.links++
    link.call(this, program)
  }
  const isImage = (source: unknown) => source instanceof ImageBitmap || source instanceof HTMLImageElement || source instanceof ImageData
  for (const name of ['texImage2D', 'texSubImage2D'] as const) {
    const upload = proto[name] as (...args: unknown[]) => void
    proto[name] = function (this: WebGL2RenderingContext, ...args: unknown[]) {
      if (ours(this) && isImage(args.at(-1))) work.images++
      upload.apply(this, args)
    } as never
  }
}

const SQUARE = (color: string) => ({ svg: `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><rect width='10' height='10' fill='${color}'/></svg>` })
const SHOWN = { visible: { param: 'show' } }

/** A layer of every kind that draws, hidden until `show`; `look` chooses the sticker's image among two. */
const MANIFEST = {
  ouaf: '1',
  id: 'prepared',
  name: 'Prepared layers (engine test)',
  version: '1.0.0',
  license: 'CC0-1.0',
  requires: { face: true },
  params: {
    show: { type: 'boolean', default: false, label: 'Show' },
    look: { type: 'select', default: 'green', options: { green: 'Green', red: 'Red' }, label: 'Look' },
    fade: { type: 'number', default: 1, min: 0, max: 1, label: 'Fade' },
  },
  assets: {
    red: SQUARE('#ff0000'),
    green: SQUARE('#00ff00'),
    blue: SQUARE('#0000ff'),
    cube: 'assets/lift.glb',
    grade: 'assets/green.cube',
    tint: 'assets/tint.frag',
    halves: 'assets/halves.png',
  },
  layers: [
    { type: 'faceTexture', src: 'blue', head: 'red', ...SHOWN },
    { type: 'morph', anchor: 'noseTip', center: [0, -0.3, 0], radius: 1.1, offset: [0, -0.05, 0.55], ...SHOWN },
    { type: 'shader', src: 'tint', uniforms: { amount: 0.2, tint: '#ff00ff', showTexture: true, offset: [0, 0] }, textures: { halves: 'halves' }, ...SHOWN },
    { type: 'warp', kind: 'bulge', anchor: 'noseTip', radius: 1, strength: 0.4, ...SHOWN },
    { type: 'model', src: 'cube', anchor: 'forehead', offset: [0, 1.2, 0], scale: 0.4, opacity: { param: 'fade' }, ...SHOWN },
    { type: 'model', src: { shape: 'sphere', color: '#ff00ff' }, anchor: 'noseTip', scale: 0.3, occlusion: 'head', ...SHOWN },
    { type: 'text', text: 'OUAF', anchor: 'chin', offset: [0, -0.6, 0], orient: 'screen', ...SHOWN },
    { type: 'color', lut: 'grade', region: 'face', intensity: 0.3, ...SHOWN },
    { type: 'color', saturation: 0.8, ...SHOWN },
    // Above everything, in pure green, which no layer below draws: seen in the image once shown.
    { id: 'mark', type: 'sticker', src: { param: 'look', map: { green: 'green', red: 'red' } }, anchor: 'forehead', size: 0.8, orient: 'screen', overlay: true, ...SHOWN },
  ],
}

/** Files of the filter, from the fixtures that have them. */
const FILES = {
  'assets/lift.glb': '/filters/fixtures/model/assets/lift.glb',
  'assets/green.cube': '/filters/fixtures/color-face/assets/green.cube',
  'assets/tint.frag': '/filters/fixtures/shader-post/assets/tint.frag',
  'assets/halves.png': '/filters/fixtures/shader-post/assets/halves.png',
}

async function open(page: Page, source: string): Promise<void> {
  await page.addInitScript(countGpuWork)
  await page.goto(`/engine.html?source=${source}&autostart`)
  await page.waitForFunction(() => window.ouaf?.stats !== undefined || (window.ouaf?.errors.length ?? 0) > 0, undefined, { timeout: 60_000 })
  expect(await page.evaluate(() => window.ouaf!.errors)).toEqual([])
}

/** Adds the filter of this file with `params`; resolves once it is in the stack. */
async function addPrepared(page: Page, params: Record<string, unknown>): Promise<void> {
  await page.evaluate(
    async ({ manifest, urls, params }) => {
      const files: Record<string, Blob> = {}
      for (const [path, url] of Object.entries(urls)) files[path] = await (await fetch(url)).blob()
      await window.ouaf!.engine.addFilter(window.ouaf!.memorySource({ manifest, files, label: 'prepared' }), params)
    },
    { manifest: MANIFEST, urls: FILES, params },
  )
}

const gpuWork = (page: Page): Promise<GpuWork> => page.evaluate(() => ({ ...window.gpuWork! }))

const facesTracked = (page: Page) =>
  page.waitForFunction(() => (window.ouaf?.stats?.faces ?? 0) > 0 || (window.ouaf?.errors.length ?? 0) > 0, undefined, { timeout: 60_000 })

/** Share of pure-green pixels in the canvas as displayed: the sticker `mark`. */
async function green(page: Page): Promise<number> {
  const png = await page.locator('#canvas').screenshot()
  return page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))]))
    const c = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = c.getContext('2d')!
    ctx.drawImage(bitmap, 0, 0)
    const d = ctx.getImageData(0, 0, c.width, c.height).data
    let n = 0
    for (let p = 0; p < d.length; p += 4) if (d[p]! < 40 && d[p + 1]! > 215 && d[p + 2]! < 40) n++
    return n / (c.width * c.height)
  }, png.toString('base64'))
}

test('the first face links no program and uploads no image: the filters were prepared when added', async ({ page }) => {
  await open(page, 'no-face')
  await renderedFrames(page, 5)
  const empty = await gpuWork(page)
  // Every layer shown, and the dog (#263, where the stall was found): morphs, fur on the head, models, a script.
  await addPrepared(page, { show: true })
  await page.evaluate(() => window.ouaf!.engine.addFilter(new URL('filters/dog/', document.baseURI).href))
  await renderedFrames(page, 5)
  const before = await gpuWork(page)
  // Adding the filters did the work, though no face is there for them to draw on.
  expect(before.links - empty.links).toBeGreaterThan(10)
  expect(before.images - empty.images).toBeGreaterThan(3)

  // The same engine gets a clip with a face.
  await page.evaluate(async () => {
    const video = document.createElement('video')
    video.src = new URL('test-media/pesquet-closeup.mp4', document.baseURI).href
    video.muted = true
    video.loop = true
    await video.play()
    await window.ouaf!.engine.setSource(video)
  })
  await facesTracked(page)
  await renderedFrames(page, 10)
  expect(await page.evaluate(() => window.ouaf!.errors)).toEqual([])
  expect(await green(page)).toBeGreaterThan(0.002)
  expect(await gpuWork(page)).toEqual(before)
})

test('the first showing of hidden layers links no program and uploads no image', async ({ page }) => {
  await open(page, 'pesquet-closeup')
  await renderedFrames(page, 5)
  const empty = await gpuWork(page)
  await addPrepared(page, {})
  await facesTracked(page)
  await renderedFrames(page, 5)
  expect(await green(page)).toBe(0)
  const before = await gpuWork(page)
  // Adding the filter did the work, though it draws nothing yet.
  expect(before.links - empty.links).toBeGreaterThan(10)

  const set = (name: string, value: unknown) => page.evaluate(([name, value]) => window.ouaf!.engine.filters[0]!.setParam(name as string, value), [name, value] as const)
  await set('show', true)
  await renderedFrames(page, 10)
  expect(await green(page)).toBeGreaterThan(0.002)
  expect(await gpuWork(page)).toEqual(before)

  // The other image of the sticker (a `map` value), and a model that fades (its materials turn transparent).
  await set('look', 'red')
  await set('fade', 0.5)
  await renderedFrames(page, 10)
  expect(await green(page)).toBe(0)
  expect(await page.evaluate(() => window.ouaf!.errors)).toEqual([])
  expect(await gpuWork(page)).toEqual(before)
})
