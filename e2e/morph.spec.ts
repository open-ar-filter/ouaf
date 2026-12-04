import { expect, test, type Page } from './fixtures.ts'

/**
 * Face morphs (#50) on `/engine.html`, with the `morph` layer (`filters/fixtures/morph-*`): the image is redrawn on
 * the face mesh moved by the morphs. A morph that moves nothing leaves the image as it is (no seam, no blur), a snout
 * changes the face and its surroundings but not the rest of the image, for every face, mirrored, and on a head seen in
 * profile; a sticker on `noseTip` sits on the tip of the snout as drawn (spec §5.5); `?mesh` draws the morphed mesh.
 */

const SNOUT = '/filters/fixtures/morph-snout/'
const NOSE = '/filters/fixtures/morph-snout-nose/'
const POLL = { timeout: 30_000, intervals: [100, 500, 1000] }

/**
 * Takes the shot `name` again until it differs from the shot `from` over more than `share` of the image: the engine
 * has then drawn a frame with the new `amount` (tracking takes a while on a slow machine).
 */
async function shotChanged(page: Page, name: string, amount: number, time: number, from: string, share = 0.001): Promise<Diff> {
  let last: Diff | undefined
  await expect
    .poll(async () => {
      await shot(page, name, amount, time)
      last = await diff(page, name, from)
      return last.changed
    }, POLL)
    .toBeGreaterThan(share)
  return last!
}

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/engine.html?${query}`)
  await page.waitForFunction(() => ((window.ouaf?.stats?.faces ?? 0) > 0 && (window.ouaf?.stats?.trackingHz ?? 0) > 0) || (window.ouaf?.errors.length ?? 0) > 0, undefined, { timeout: 60_000 })
  expect(await page.evaluate(() => window.ouaf!.errors)).toEqual([])
}

/**
 * Sets the fixture's `amount`, redraws the paused video at `time` (each seek presents the frame again, so the engine
 * tracks and draws it once more), and keeps the canvas pixels as displayed under `name`.
 */
async function shot(page: Page, name: string, amount: number, time: number): Promise<void> {
  await page.evaluate((a) => window.ouaf!.engine.filters[0]!.setParam('amount', a), amount)
  for (let i = 0; i < 3; i++) {
    await page.evaluate(
      (t) =>
        new Promise<void>((resolve) => {
          const video = document.getElementById('video') as HTMLVideoElement
          video.pause()
          video.addEventListener('seeked', () => resolve(), { once: true })
          setTimeout(resolve, 3000) // in case the seek never completes
          video.currentTime = t
        }),
      time + i * 0.001, // the same frame of the clip (mid-frame), but a new seek each time
    )
    await page.waitForTimeout(300)
  }
  const png = await page.locator('#canvas').screenshot()
  await page.evaluate(
    async ([bytes, key]) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))]))
      const c = new OffscreenCanvas(bitmap.width, bitmap.height)
      const ctx = c.getContext('2d')!
      ctx.drawImage(bitmap, 0, 0)
      const w = window as unknown as { shots?: Record<string, ImageData> }
      w.shots ??= {}
      w.shots[key] = ctx.getImageData(0, 0, c.width, c.height)
    },
    [png.toString('base64'), name] as const,
  )
}

interface Diff {
  /** Largest and mean absolute difference per channel over the image. */
  max: number
  mean: number
  /** Pixels that differ by more than 24 levels: their share of the image, and their bounding box in shares of it. */
  changed: number
  box: { x0: number; y0: number; x1: number; y1: number }
  /** Largest difference on the outer 4 pixels of the image. */
  border: number
  /** Share of the changed pixels in the top half of the image. */
  top: number
}

/** Compares two shots kept by `shot`. */
async function diff(page: Page, a: string, b: string): Promise<Diff> {
  return page.evaluate(
    ([a, b]) => {
      const shots = (window as unknown as { shots: Record<string, ImageData> }).shots
      const A = shots[a]!
      const B = shots[b]!
      const W = A.width
      const H = A.height
      let max = 0
      let sum = 0
      let changed = 0
      let top = 0
      let border = 0
      const box = { x0: W, y0: H, x1: -1, y1: -1 }
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4
          const d = Math.max(Math.abs(A.data[i]! - B.data[i]!), Math.abs(A.data[i + 1]! - B.data[i + 1]!), Math.abs(A.data[i + 2]! - B.data[i + 2]!))
          sum += d
          if (d > max) max = d
          if ((x < 4 || y < 4 || x >= W - 4 || y >= H - 4) && d > border) border = d
          if (d > 24) {
            changed++
            if (y < H / 2) top++
            box.x0 = Math.min(box.x0, x)
            box.x1 = Math.max(box.x1, x)
            box.y0 = Math.min(box.y0, y)
            box.y1 = Math.max(box.y1, y)
          }
        }
      }
      return {
        max,
        mean: sum / (W * H),
        changed: changed / (W * H),
        box: { x0: box.x0 / W, y0: box.y0 / H, x1: box.x1 / W, y1: box.y1 / H },
        border,
        top: changed ? top / changed : 0,
      }
    },
    [a, b] as const,
  )
}

test('a morph that moves next to nothing leaves the image as it is: no seam, no hole, no blur', async ({ page }) => {
  await open(page, `source=pesquet-closeup&autostart&filter=${SNOUT}`)
  await shot(page, 'off', 0, 1)
  await shotChanged(page, 'on', 1, 1, 'off', 0.005)
  // The pass is drawn (the field is not zero), with displacements far below a pixel.
  await shotChanged(page, 'tiny', 0.0001, 1, 'on', 0.005)
  const d = await diff(page, 'tiny', 'off')
  // What two draws of the same frame differ by without a morph (a seek may decode it again).
  await shot(page, 'off2', 0, 1)
  await shotChanged(page, 'on2', 1, 1, 'off2', 0.005)
  await shotChanged(page, 'off3', 0, 1, 'on2', 0.005)
  const noise = await diff(page, 'off3', 'off')
  // A few levels at most, on the few pixels of the triangles seen edge-on along the silhouette of this profile.
  expect(d.max, 'largest difference of a channel').toBeLessThanOrEqual(noise.max + 4)
  expect(d.mean).toBeLessThan(noise.mean + 0.01)
})

for (const mirror of [false, true]) {
  test(`a snout changes the face and what is around it, not the rest of the image${mirror ? ' (mirrored)' : ''}`, async ({ page }) => {
    await open(page, `source=pesquet-closeup&autostart${mirror ? '&mirror=1' : ''}&filter=${SNOUT}`)
    await shot(page, 'off1', 0, 1)
    const morph = await shotChanged(page, 'on', 1, 1, 'off1', 0.005)
    await shotChanged(page, 'off2', 0, 1, 'on', 0.005)
    const motion = await diff(page, 'off2', 'off1')
    expect(motion.changed, 'the frame itself is the same').toBeLessThan(0.001)
    // The face is in the lower middle of this clip: the change stays around it.
    expect(morph.box.y0).toBeGreaterThan(0.25)
    expect(morph.box.y1).toBeLessThan(0.8)
    expect(morph.box.x1 - morph.box.x0).toBeLessThan(0.75)
    expect(morph.border).toBeLessThanOrEqual(motion.border + 2)
  })
}

test('each face of the frame is morphed', async ({ page }) => {
  await open(page, `source=two-faces-stacked&autostart&maxFaces=2&filter=${SNOUT}`)
  await page.waitForFunction(() => (window.ouaf?.stats?.faces ?? 0) === 2, undefined, { timeout: 60_000 })
  await shot(page, 'off', 0, 1)
  // One face in each half of the image.
  await expect
    .poll(async () => {
      const d = await shotChanged(page, 'on', 1, 1, 'off', 0.005)
      return Math.min(d.top, 1 - d.top)
    }, POLL)
    .toBeGreaterThan(0.15)
})

test('a nose pulled in on a head in profile, a caricature and a painted face are drawn without error', async ({ page }) => {
  // The caricature learns a face from its frames towards the camera (@ouaf/caricature): a frontal clip.
  for (const [fixture, clip] of [['morph-shrink', 'pesquet-closeup'], ['morph-caricature', 'pesquet-talk'], ['morph-snout-fur', 'pesquet-closeup']]) {
    await open(page, `source=${clip}&autostart&filter=/filters/fixtures/${fixture}/`)
    await shot(page, 'off', 0, 3)
    const d = await shotChanged(page, 'on', 1, 3, 'off')
    expect(d.border, fixture).toBeLessThanOrEqual(2)
    expect(await page.evaluate(() => window.ouaf!.errors)).toEqual([])
  }
})

const greenLines = (page: Page) =>
  page.evaluate(() => {
    const image = (window as unknown as { shots: Record<string, ImageData> }).shots.mesh!
    let n = 0
    for (let i = 0; i < image.data.length; i += 4) if (image.data[i + 1]! > 220 && image.data[i]! < 110 && image.data[i + 2]! < 160) n++
    return n
  })

test('?mesh draws the morphed mesh and its skirt as a wireframe', async ({ page }) => {
  await open(page, `source=pesquet-closeup&autostart&mesh&filter=${SNOUT}`)
  await expect
    .poll(async () => {
      await shot(page, 'mesh', 1, 1)
      return greenLines(page)
    }, POLL)
    .toBeGreaterThan(500)
})

/**
 * Centre and count of the red pixels of the shot `name` (the nose sticker of `morph-snout-nose`), in pixels, below the
 * top quarter of the image (the clip has a red logo there).
 */
const redDot = (page: Page, name: string) =>
  page.evaluate((key) => {
    const image = (window as unknown as { shots: Record<string, ImageData> }).shots[key]!
    let n = 0
    let x = 0
    let y = 0
    for (let i = Math.floor(image.height / 4) * image.width * 4; i < image.data.length; i += 4) {
      if (image.data[i]! > 200 && image.data[i + 1]! < 60 && image.data[i + 2]! < 60) {
        n++
        x += (i / 4) % image.width
        y += Math.floor(i / 4 / image.width)
      }
    }
    return { n, x: x / Math.max(1, n), y: y / Math.max(1, n), width: image.width }
  }, name)

for (const mirror of [false, true]) {
  test(`a sticker on noseTip sits on the tip of the snout as drawn${mirror ? ' (mirrored)' : ''}`, async ({ page }) => {
    await open(page, `source=pesquet-closeup&autostart${mirror ? '&mirror=1' : ''}&filter=${NOSE}`)
    await shot(page, 'off', 0, 1)
    const morph = await shotChanged(page, 'on', 1, 1, 'off', 0.005)
    const off = await redDot(page, 'off')
    const on = await redDot(page, 'on')
    expect(off.n, 'the sticker is drawn').toBeGreaterThan(50)
    expect(on.n).toBeGreaterThan(50)
    // The snout is pushed 0.55 face unit towards the camera: on this profile its tip moves sideways on screen, and the
    // sticker with it, inside the part of the image the morph changed.
    expect(Math.hypot(on.x - off.x, on.y - off.y), 'the sticker follows the snout').toBeGreaterThan(on.width * 0.01)
    expect(on.x / on.width).toBeGreaterThan(morph.box.x0)
    expect(on.x / on.width).toBeLessThan(morph.box.x1)
  })
}
