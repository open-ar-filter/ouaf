import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { expect, test } from './fixtures.ts'
import { run } from '../packages/cli/src/cli.ts'

/**
 * `ouaf preview` (#30): the real command, in its own headless Chromium (it serves the engine itself: the playground's
 * dev server that Playwright starts for the other tests is not used). Requires the face model (`npm run fetch-models`).
 *
 * Determinism, as `ouaf preview --help` states it: on one machine and Chromium build, two runs give pixel-identical
 * screenshots (same `pixelsSha256`), scripted filters included.
 */

interface PreviewJson {
  ok: boolean
  filters: Array<{ id: string; params?: Record<string, unknown>; thresholds?: Record<string, number> }>
  references: Array<{
    id: string
    ok: boolean
    screenshot: string
    pixelsSha256: string
    faces: number
    changed: number
    filters: string[]
    events: Array<{ filter: string; name: string; time: number; face: number }>
    signals: Record<string, { peak: number; time: number }>
    warnings: string[]
    errors: string[]
    error?: string
  }>
}

async function preview(...argv: string[]): Promise<{ code: number; json: PreviewJson }> {
  const out: string[] = []
  const err: string[] = []
  const code = await run(['preview', ...argv, '--json'], { out: (t) => out.push(t), err: (t) => err.push(t) })
  if (!out.length) throw new Error(`ouaf preview printed nothing (exit ${code}): ${err.join('\n')}`)
  return { code, json: JSON.parse(out.join('\n')) as PreviewJson }
}

/** A plain RGB PNG of one color: synthetic input, no face. */
function solidPng(width: number, height: number, rgb: [number, number, number]): Uint8Array {
  const u32 = (v: number) => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    return Buffer.concat([Buffer.from(u32(data.length)), body, Buffer.from(u32(crc32(body)))])
  }
  const row = [0, ...Array.from({ length: width }, () => rgb).flat()]
  const raw = Buffer.from(Array.from({ length: height }, () => row).flat())
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.from([...u32(width), ...u32(height), 8, 2, 0, 0, 0])),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

let dir: string
test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ouaf-preview-e2e-'))
})
test.afterAll(() => rm(dir, { recursive: true, force: true }))

test('a stack renders the same pixels on every run', async () => {
  test.setTimeout(240_000)
  // A glTF model with occlusion and a scripted filter (whose answers are timing-dependent, #26), stacked.
  const args = ['filters/glasses', 'filters/smile-counter', '--ref', 'talk', '--ref', 'two-faces']
  const first = await preview(...args, '-o', join(dir, 'a'))
  const second = await preview(...args, '-o', join(dir, 'b'))
  expect(first.code).toBe(0)
  expect(second.code).toBe(0)
  expect(first.json.references.map((r) => [r.id, r.faces])).toEqual([['talk', 1], ['two-faces', 2]])
  for (const [i, shot] of first.json.references.entries()) {
    expect(shot.ok).toBe(true)
    expect(shot.errors).toEqual([])
    expect(shot.warnings).toEqual([])
    expect(shot.filters).toEqual(['glasses', 'smile-counter'])
    // The filters show: much more than nothing.
    expect(shot.changed).toBeGreaterThan(0.01)
    expect(second.json.references[i]!.pixelsSha256).toBe(shot.pixelsSha256)
    const png = await readFile(shot.screenshot)
    expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
  }
})

test('a face morph renders the same pixels on every run, frontal and three-quarter (#50)', async () => {
  test.setTimeout(240_000)
  // Snout and rounder head (`morph`), and a sticker on the drawn nose tip.
  const args = ['filters/fixtures/morph-snout-nose', '--references', 'test-media/faces/all.json', '--ref', 'talk', '--ref', 'three-quarter']
  const first = await preview(...args, '-o', join(dir, 'morph-a'))
  const second = await preview(...args, '-o', join(dir, 'morph-b'))
  expect(first.code).toBe(0)
  expect(first.json.references.map((r) => [r.id, r.faces])).toEqual([['talk', 1], ['three-quarter', 1]])
  for (const [i, shot] of first.json.references.entries()) {
    expect(shot.ok).toBe(true)
    expect(shot.errors).toEqual([])
    expect(shot.warnings).toEqual([])
    // A snout pushed towards the camera changes little from the front (`talk`: about 0.5 % of the pixels).
    expect(shot.changed).toBeGreaterThan(0.002)
    expect(second.json.references[i]!.pixelsSha256).toBe(shot.pixelsSha256)
  }
})

test('an image input, and a filter that fails in the engine', async () => {
  test.setTimeout(120_000)
  const image = join(dir, 'grey.png')
  await writeFile(image, solidPng(90, 160, [128, 128, 128]))
  const still = await preview('filters/vintage', '--input', image, '--max-size', '0', '-o', join(dir, 'still'))
  expect(still.code).toBe(0)
  expect(still.json.references[0]).toMatchObject({ id: 'grey', ok: true, faces: 0, errors: [], warnings: [] })
  // The film look changes the grey image.
  expect(still.json.references[0]!.changed).toBeGreaterThan(0.1)

  // Validation does not compile GLSL; the engine does, and the preview reports it.
  const broken = await preview('filters/fixtures/shader-error', '--ref', 'no-face', '-o', join(dir, 'broken'))
  expect(broken.code).toBe(1)
  expect(broken.json.ok).toBe(false)
  expect(broken.json.references[0]!.error).toMatch(/does not compile[\s\S]*line 4/)
})

test('the reference face set: the tracker finds the faces each reference documents, and the filter shows', async () => {
  test.setTimeout(240_000)
  // #31: every photo and clip of test-media/faces/ and the licensed test clips. `faces` in all.json is what the
  // reference engine finds; when a tracker change makes this fail, look at the screenshots and update the file.
  const set = JSON.parse(await readFile('test-media/faces/all.json', 'utf8')) as { references: Array<{ id: string; faces: number }> }
  const { code, json } = await preview('filters/glasses', '--references', 'test-media/faces/all.json', '--max-size', '256', '-o', join(dir, 'faces'))
  expect(code).toBe(0)
  expect(json.references.map((r) => [r.id, r.faces])).toEqual(set.references.map((r) => [r.id, r.faces]))
  for (const shot of json.references) {
    expect(shot.errors, shot.id).toEqual([])
    // Glasses and a moustache where a face is found; next to nothing changes elsewhere (video decoding, scaling).
    if (shot.faces > 0) expect(shot.changed, shot.id).toBeGreaterThan(0.005)
    else expect(shot.changed, shot.id).toBeLessThan(0.003)
  }
})

test('faces counts the faces of the screenshot, not a face lost in the grace delay of faceLeave (#196)', async () => {
  test.setTimeout(120_000)
  // pesquet-talk: the head turns away at about 7.15 s; at 7.2 s the face is lost but its id lives 0.5 s more.
  const at = async (time: string) => {
    const { code, json } = await preview('filters/glasses', '--input', 'test-media/pesquet-talk.mp4', '--from', '6', '--at', time, '--max-size', '256', '-o', join(dir, `turn-${time}`))
    expect(code).toBe(0)
    return json.references[0]!
  }
  const before = await at('7')
  expect(before.faces).toBe(1)
  expect(before.changed).toBeGreaterThan(0.005)
  const lost = await at('7.2')
  expect(lost.faces).toBe(0)
  expect(lost.changed).toBeLessThan(0.003)
})

test('--event-threshold and --param: the events that fired and the peak of their signal (#197)', async () => {
  test.setTimeout(180_000)
  // pesquet-talk from 2.5 to 4 s: jawOpen peaks at about 0.18, so the shipped mouthOpen threshold (0.5) does not fire
  // and a lowered one does: the confetti of ai-birthday fall.
  const talk = (name: string, ...args: string[]) =>
    preview('filters/ai-birthday', '--input', 'test-media/pesquet-talk.mp4', '--from', '2.5', '--at', '4', '--max-size', '256', '-o', join(dir, name), ...args)
  const shipped = await talk('mouth-shipped')
  expect(shipped.code).toBe(0)
  expect(shipped.json.filters[0]!.thresholds).toEqual({ mouthOpen: 0.5 })
  const peak = shipped.json.references[0]!.signals.jawOpen!
  expect(peak.peak).toBeGreaterThan(0.12)
  expect(peak.peak).toBeLessThan(0.5)
  expect(peak.time).toBeGreaterThanOrEqual(2.5)
  expect(shipped.json.references[0]!.events.filter((e) => e.name === 'mouthOpen')).toEqual([])

  const lowered = await talk('mouth-lowered', '--event-threshold', 'mouthOpen=0.1')
  expect(lowered.code).toBe(0)
  expect(lowered.json.filters[0]!.thresholds).toEqual({ mouthOpen: 0.1 })
  const opens = lowered.json.references[0]!.events.filter((e) => e.name === 'mouthOpen')
  expect(opens).toHaveLength(1)
  expect(opens[0]).toMatchObject({ filter: 'ai-birthday', face: 1 })
  expect(opens[0]!.time).toBeGreaterThan(2.5)
  expect(opens[0]!.time).toBeLessThanOrEqual(peak.time)
  expect(lowered.json.references[0]!.changed).toBeGreaterThan(shipped.json.references[0]!.changed + 0.02)

  // two-faces shows the greeting: the name changes the pixels.
  const greet = (name: string, ...args: string[]) => preview('filters/ai-birthday', '--ref', 'two-faces', '--max-size', '256', '-o', join(dir, name), ...args)
  const alex = await greet('name-default')
  const sam = await greet('name-sam', '--param', 'name=Sam')
  expect(sam.code).toBe(0)
  expect(sam.json.filters[0]!.params).toEqual({ name: 'Sam' })
  expect(sam.json.references[0]!.pixelsSha256).not.toBe(alex.json.references[0]!.pixelsSha256)
})
