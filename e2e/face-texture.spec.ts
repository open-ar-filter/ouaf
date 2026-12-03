import { expect, test, type Page } from '@playwright/test'

/**
 * The `faceTexture` layer (#41) on the test clips, with `filters/fixtures/face-texture`: a texture of pure green over
 * the whole UV template. The face mesh turns green, the eyes stay holes in it, mirroring and a turned head keep it
 * drawn (winding, depth), and opacity 0 leaves the image unchanged. The look `split` (green over blue) checks the
 * texture's orientation: the top of the UV template on the forehead. `filters/fixtures/face-texture-canvas` paints the
 * same halves drawn by the script in a canvas layer that is not displayed (`src: { "canvas": … }`, `display: false`).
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
