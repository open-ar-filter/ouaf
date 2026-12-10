import { expect, test, type Page } from '@playwright/test'

/**
 * The `faceTexture` layer (#41) on the test clips, with `filters/fixtures/face-texture`: a texture of pure green over
 * the whole UV template. The face mesh turns green, the eyes stay holes in it, mirroring and a turned head keep it
 * drawn (winding, depth), and opacity 0 leaves the image unchanged. The look `split` (green over blue) checks the
 * texture's orientation: the top of the UV template on the forehead. `filters/fixtures/face-texture-canvas` paints the
 * same halves drawn by the script in a canvas layer that is not displayed (`src: { "canvas": … }`, `display: false`).
 *
 * `filters/fixtures/face-texture-head` adds the head part (`head`, #264) in pure magenta: the head is painted around
 * the face, joined to it on its contour, upright, also when the stack morphs the face and on a turned head.
 */

const FILTER = '/filters/fixtures/face-texture/'
const POLL = { timeout: 30_000, intervals: [250, 500, 1000] }

async function open(page: Page, query: string, filter = FILTER): Promise<void> {
  await page.goto(`/engine.html?autostart&filter=${filter}&${query}`)
  await page.waitForFunction(() => (window.ouaf?.stats?.faces ?? 0) > 0 || (window.ouaf?.errors.length ?? 0) > 0, undefined, { timeout: 60_000 })
  expect(await page.evaluate(() => window.ouaf!.errors)).toEqual([])
}

interface Sample {
  /** Share of pure-green pixels in the image. */
  green: number
  /** Their bounding box, as shares of the width and height. */
  width: number
  height: number
  /**
   * Regions of other pixels enclosed by green (not connected to the edge of the green bounding box), of 12 pixels or
   * more, in the upper half of the box: the eyes.
   */
  upperHoles: number
}

/** Statistics of the canvas as displayed (screenshot decoded in the page). */
async function sample(page: Page): Promise<Sample> {
  const png = await page.locator('#canvas').screenshot()
  return page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))]))
    const c = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = c.getContext('2d')!
    ctx.drawImage(bitmap, 0, 0)
    const { width: W, height: H } = c
    const d = ctx.getImageData(0, 0, W, H).data
    const green = new Uint8Array(W * H)
    let n = 0
    let x0 = W
    let x1 = -1
    let y0 = H
    let y1 = -1
    for (let p = 0; p < W * H; p++) {
      if (d[p * 4 + 1]! > 230 && d[p * 4]! < 30 && d[p * 4 + 2]! < 30) {
        green[p] = 1
        n++
        const x = p % W
        const y = (p - x) / W
        x0 = Math.min(x0, x)
        x1 = Math.max(x1, x)
        y0 = Math.min(y0, y)
        y1 = Math.max(y1, y)
      }
    }
    if (n === 0) return { green: 0, width: 0, height: 0, upperHoles: 0 }
    // Flood the non-green pixels of the box from its edge; what is left are the enclosed regions.
    const seen = new Uint8Array(W * H)
    const stack: number[] = []
    const visit = (x: number, y: number) => {
      const p = y * W + x
      if (!green[p] && !seen[p]) {
        seen[p] = 1
        stack.push(p)
      }
    }
    const fill = () => {
      let size = 0
      let sy = 0
      while (stack.length) {
        const p = stack.pop()!
        const x = p % W
        const y = (p - x) / W
        size++
        sy += y
        if (x > x0) visit(x - 1, y)
        if (x < x1) visit(x + 1, y)
        if (y > y0) visit(x, y - 1)
        if (y < y1) visit(x, y + 1)
      }
      return { size, y: size ? sy / size : 0 }
    }
    for (let x = x0; x <= x1; x++) (visit(x, y0), visit(x, y1))
    for (let y = y0; y <= y1; y++) (visit(x0, y), visit(x1, y))
    fill()
    let upperHoles = 0
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (green[y * W + x] || seen[y * W + x]) continue
        visit(x, y)
        const hole = fill()
        if (hole.size >= 12 && hole.y < (y0 + y1) / 2) upperHoles++
      }
    }
    return { green: n / (W * H), width: (x1 - x0 + 1) / W, height: (y1 - y0 + 1) / H, upperHoles }
  }, png.toString('base64'))
}

function check(s: Sample, test: (s: Sample) => boolean): boolean {
  const ok = test(s)
  if (!ok) console.log('sample', JSON.stringify(s))
  return ok
}

/** The face is painted, within a face-sized box, with both eyes open in it. */
const painted = (s: Sample) => s.green > 0.01 && s.width < 0.8 && s.height < 0.6 && s.upperHoles >= 2

test('paints the face mesh, leaving the eyes open; opacity 0 leaves the image unchanged', async ({ page }) => {
  await open(page, 'source=pesquet-closeup')
  await expect.poll(async () => check(await sample(page), painted), POLL).toBe(true)
  await page.evaluate(() => window.ouaf!.engine.filters[0]!.setParam('amount', 0, { transition: 0 }))
  await expect.poll(async () => check(await sample(page), (s) => s.green < 0.0005), POLL).toBe(true)
})

test('a mirrored source is painted the same: the winding follows the mirroring', async ({ page }) => {
  await open(page, 'source=pesquet-closeup&mirror=1')
  await expect.poll(async () => check(await sample(page), painted), POLL).toBe(true)
})

/**
 * Mean row of the pure-green and of the pure-blue pixels, as shares of the height, their shares of the image, and the
 * number of them in the top third of the image.
 */
async function halves(page: Page): Promise<{ green: number; blue: number; greenY: number; blueY: number; top: number }> {
  const png = await page.locator('#canvas').screenshot()
  return page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))]))
    const c = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = c.getContext('2d')!
    ctx.drawImage(bitmap, 0, 0)
    const { width: W, height: H } = c
    const d = ctx.getImageData(0, 0, W, H).data
    let g = 0
    let gy = 0
    let b = 0
    let by = 0
    let top = 0
    for (let p = 0; p < W * H; p++) {
      const y = Math.floor(p / W)
      const [r, gr, bl] = [d[p * 4]!, d[p * 4 + 1]!, d[p * 4 + 2]!]
      if (gr > 230 && r < 30 && bl < 30) (g++, (gy += y))
      else if (bl > 230 && r < 30 && gr < 30) (b++, (by += y))
      else continue
      if (y < H / 3) top++
    }
    return { green: g / (W * H), blue: b / (W * H), greenY: g ? gy / g / H : 0, blueY: b ? by / b / H : 0, top }
  }, png.toString('base64'))
}

for (const mirror of [false, true]) {
  test(`the texture is upright: the top of the template on the forehead${mirror ? ' (mirrored source)' : ''}`, async ({ page }) => {
    await open(page, `source=pesquet-closeup${mirror ? '&mirror=1' : ''}`)
    await page.evaluate(() => window.ouaf!.engine.filters[0]!.setParam('look', 'split', { transition: 0 }))
    await expect
      .poll(async () => {
        const h = await halves(page)
        const ok = h.green > 0.005 && h.blue > 0.005 && h.greenY < h.blueY
        if (!ok) console.log('halves', JSON.stringify(h))
        return ok
      }, POLL)
      .toBe(true)
  })
}

test('a canvas drawn by the script is painted upright, and not displayed by itself', async ({ page }) => {
  await open(page, 'source=pesquet-closeup', '/filters/fixtures/face-texture-canvas/')
  await expect
    .poll(async () => {
      const h = await halves(page)
      const ok = h.green > 0.005 && h.blue > 0.005 && h.greenY < h.blueY
      if (!ok) console.log('halves', JSON.stringify(h))
      return ok
    }, POLL)
    .toBe(true)
  // Displayed, the canvas would be a square at the top of the image (its screen anchor), far above the face.
  expect((await halves(page)).top).toBe(0)
})

test('a turned head is painted', async ({ page }) => {
  await open(page, 'source=pesquet-turn')
  await expect.poll(async () => check(await sample(page), (s) => s.green > 0.005 && s.width < 0.8), POLL).toBe(true)
})

const HEAD = '/filters/fixtures/face-texture-head/'

interface HeadSample {
  /** Shares of pure-green (the face) and pure-magenta (the head) pixels in the image. */
  green: number
  magenta: number
  /** Mean row of each, as shares of the height. */
  greenY: number
  magentaY: number
  /** Share of the magenta pixels below the row three quarters down the box of the green ones. */
  below: number
  /**
   * Share of the columns of the middle half of the green box where the head starts right above the face: a magenta
   * pixel at most 4 pixels above the topmost green one (the edge between them is antialiased).
   */
  joined: number
}

async function headSample(page: Page): Promise<HeadSample> {
  const png = await page.locator('#canvas').screenshot()
  return page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))]))
    const c = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = c.getContext('2d')!
    ctx.drawImage(bitmap, 0, 0)
    const { width: W, height: H } = c
    const d = ctx.getImageData(0, 0, W, H).data
    const kind = new Uint8Array(W * H) // 1 green, 2 magenta
    let g = 0
    let gy = 0
    let m = 0
    let my = 0
    let x0 = W
    let x1 = -1
    let y0 = H
    let y1 = -1
    for (let p = 0; p < W * H; p++) {
      const [r, gr, bl] = [d[p * 4]!, d[p * 4 + 1]!, d[p * 4 + 2]!]
      const x = p % W
      const y = (p - x) / W
      if (gr > 230 && r < 30 && bl < 30) {
        kind[p] = 1
        g++
        gy += y
        x0 = Math.min(x0, x)
        x1 = Math.max(x1, x)
        y0 = Math.min(y0, y)
        y1 = Math.max(y1, y)
      } else if (r > 230 && bl > 230 && gr < 30) {
        kind[p] = 2
        m++
        my += y
      }
    }
    let below = 0
    let joined = 0
    let columns = 0
    if (g > 0) {
      const limit = y0 + (y1 - y0) * 0.75
      for (let p = 0; p < W * H; p++) if (kind[p] === 2 && Math.floor(p / W) > limit) below++
      const quarter = (x1 - x0) / 4
      for (let x = Math.ceil(x0 + quarter); x <= x1 - quarter; x++) {
        let top = y0
        while (top <= y1 && kind[top * W + x] !== 1) top++
        if (top > y1) continue
        columns++
        for (let y = top - 1; y >= Math.max(0, top - 4); y--) {
          if (kind[y * W + x] === 2) {
            joined++
            break
          }
        }
      }
    }
    return {
      green: g / (W * H),
      magenta: m / (W * H),
      greenY: g ? gy / g / H : 0,
      magentaY: m ? my / m / H : 0,
      below: m ? below / m : 0,
      joined: columns ? joined / columns : 0,
    }
  }, png.toString('base64'))
}

function checkHead(s: HeadSample, test: (s: HeadSample) => boolean): boolean {
  const ok = test(s)
  if (!ok) console.log('head sample', JSON.stringify(s))
  return ok
}

/** The head is painted over the face, starting on its contour. */
const headPainted = (s: HeadSample) => s.green > 0.01 && s.magenta > 0.005 && s.magentaY < s.greenY && s.joined > 0.9

for (const mirror of [false, true]) {
  test(`head: painted around the face, joined on its contour, upright${mirror ? ' (mirrored source)' : ''}`, async ({ page }) => {
    await open(page, `source=pesquet-closeup${mirror ? '&mirror=1' : ''}`, HEAD)
    // The whole head template: the top of the head, and under the jaw.
    await expect.poll(async () => checkHead(await headSample(page), (s) => headPainted(s) && s.below > 0.02), POLL).toBe(true)
    // Its upper half only: nothing under the jaw.
    await page.evaluate(() => window.ouaf!.engine.filters[0]!.setParam('look', 'top', { transition: 0 }))
    await expect.poll(async () => checkHead(await headSample(page), (s) => headPainted(s) && s.below === 0), POLL).toBe(true)
    await page.evaluate(() => window.ouaf!.engine.filters[0]!.setParam('amount', 0, { transition: 0 }))
    await expect.poll(async () => checkHead(await headSample(page), (s) => s.green < 0.0005 && s.magenta < 0.0005), POLL).toBe(true)
  })
}

test('head: still meets the face when morphs widen it, and on a turned head', async ({ page }) => {
  await open(page, 'source=pesquet-closeup', HEAD)
  await expect.poll(async () => checkHead(await headSample(page), headPainted), POLL).toBe(true)
  const before = await headSample(page)
  await page.evaluate(() => window.ouaf!.engine.filters[0]!.setParam('morph', 1, { transition: 0 }))
  // The morphs carry the face part (a wider face: more green); the head part starts on the drawn contour.
  await expect.poll(async () => checkHead(await headSample(page), (s) => headPainted(s) && s.green > before.green * 1.05), POLL).toBe(true)

  await open(page, 'source=pesquet-turn', HEAD)
  await page.evaluate(() => window.ouaf!.engine.filters[0]!.setParam('morph', 1, { transition: 0 }))
  await expect.poll(async () => checkHead(await headSample(page), headPainted), POLL).toBe(true)
})
