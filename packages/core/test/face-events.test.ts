import { PerspectiveCamera } from 'three'
import { describe, expect, it, vi } from 'vitest'
import { estimateFacePoses } from '../src/anchoring/face-pose.ts'
import { FaceAnchors, TRACKER_FOV_Y } from '../src/engine/anchor-provider.ts'
import { Emitter } from '../src/engine/emitter.ts'
import { FaceEvents, hasBlendshapes, type FaceEventFilter, type TrackingResults } from '../src/engine/face-events.ts'
import type { FilterEvents } from '../src/engine/filter.ts'
import { ExpressionEventDetector } from '../src/expressions/detector.ts'
import { BLENDSHAPE_NAMES, BLENDSHAPES_STRIDE, createFaceFrame, type FaceFrame } from '../src/face.ts'
import { createVideoToClip } from '../src/viewport.ts'
import { writeSyntheticFace } from './synthetic-face.ts'

/** Tracking results written by hand: `next` writes a new result of `count` faces at `time` (s). */
function results(maxFaces = 2) {
  const faces = createFaceFrame(maxFaces)
  const t = {
    faces,
    active: true,
    results: 0,
    config: { blendshapes: true, maxFaces, analysisScale: 1 } as TrackingResults['config'],
    next(count: number, time: number, jawOpen = 0.3) {
      faces.count = count
      faces.mediaTime = time
      for (let f = 0; f < count; f++) {
        writeSyntheticFace(faces, f, { t: [-12 + 24 * f, 0, -60] })
        faces.blendshapes.fill(0, f * BLENDSHAPES_STRIDE, (f + 1) * BLENDSHAPES_STRIDE)
        faces.blendshapes[f * BLENDSHAPES_STRIDE + BLENDSHAPE_NAMES.indexOf('jawOpen')] = jawOpen
      }
      estimateFacePoses(faces)
      t.results++
    },
  }
  return t
}

function faceFilter(maxFaces = 2) {
  const queued: unknown[] = []
  const dropped: number[] = []
  const filter = {
    active: true,
    expressions: new ExpressionEventDetector({ maxFaces }),
    pairs: undefined,
    host: { queue: (e: unknown) => void queued.push(e) },
    script: { overrides: { dropFace: (id: number) => void dropped.push(id) } },
    events: new Emitter<FilterEvents>(),
  } as unknown as FaceEventFilter
  return { filter, queued, dropped }
}

describe('FaceEvents: faces of a frame (spec §5.4, #13)', () => {
  it('returns the tracker frame while tracking is off', () => {
    const data = { blendshapes: true }
    const events = new FaceEvents(2, data)
    const t = results()
    t.active = false
    expect(events.faces(t, 0, [])).toBe(t.faces)
  })

  it('gives each new result stable ids, smooths it and predicts it to the frame shown', () => {
    const events = new FaceEvents(2, { blendshapes: true })
    const t = results()
    t.next(2, 0)
    const drawn = events.faces(t, 0, [])
    expect(drawn).not.toBe(t.faces)
    expect(drawn.count).toBe(2)
    expect([...events.identity.ids.subarray(0, 2)]).toEqual([1, 2])
    // The same result for a later frame: no new detection, the ids stay.
    expect(events.faces(t, 1 / 30, []).count).toBe(2)
    expect([...events.identity.ids.subarray(0, 2)]).toEqual([1, 2])
  })

  it('writes whether the result has blendshapes into the bindings data', () => {
    const data = { blendshapes: true }
    const events = new FaceEvents(1, data)
    const t = results(1)
    t.next(1, 0, 0) // a tracker that computed none: all zeros
    events.faces(t, 0, [])
    expect(data.blendshapes).toBe(false)
    t.next(1, 0.1, 0.4)
    events.faces(t, 0.1, [])
    expect(data.blendshapes).toBe(true)
    t.config = { ...t.config, blendshapes: false } // dropped (spec §16.2)
    t.next(1, 0.2, 0.4)
    events.faces(t, 0.2, [])
    expect(data.blendshapes).toBe(false)
  })
})

describe('FaceEvents: expression events (spec §13)', () => {
  it('delivers faceEnter and faceLeave to the script and to filter.on("expression"), and forgets the values of a face that left', () => {
    const events = new FaceEvents(2, { blendshapes: true })
    const t = results()
    const { filter, queued, dropped } = faceFilter()
    const heard: string[] = []
    filter.events.on('expression', (e) => void heard.push(`${e.name} ${e.faceId}`))
    t.next(2, 0)
    events.faces(t, 0, [filter])
    expect(queued).toEqual([{ name: 'faceEnter', face: 1 }, { name: 'faceEnter', face: 2 }])
    expect(heard).toEqual(['faceEnter 1', 'faceEnter 2'])
    // The second face is gone for longer than the grace delay.
    for (let i = 1; i <= 30; i++) {
      t.next(1, i / 30)
      events.faces(t, i / 30, [filter])
    }
    expect(queued).toContainEqual({ name: 'faceLeave', face: 2 })
    expect(heard).toContain('faceLeave 2')
    expect(dropped).toEqual([2])
  })

  it('skips inactive filters and filters without a detector', () => {
    const events = new FaceEvents(2, { blendshapes: true })
    const t = results()
    const off = faceFilter()
    ;(off.filter as { active: boolean }).active = false
    const flat = faceFilter()
    ;(flat.filter as { expressions: unknown }).expressions = undefined
    t.next(1, 0)
    events.faces(t, 0, [off.filter, flat.filter])
    expect(off.queued).toEqual([])
    expect(flat.queued).toEqual([])
  })

  it('forgets the faces on reset: the next result gets new ids', () => {
    const events = new FaceEvents(2, { blendshapes: true })
    const t = results()
    const reset = vi.fn()
    const { filter } = faceFilter()
    ;(filter as { pairs: unknown }).pairs = { reset }
    t.next(1, 0)
    events.faces(t, 0, [])
    events.reset([filter])
    expect(reset).toHaveBeenCalledOnce()
    t.next(1, 0.1)
    events.faces(t, 0.1, [])
    expect(events.identity.ids[0]).toBe(2)
  })
})

describe('FaceEvents: pairs of faces (spec §12.4)', () => {
  function pairsSetup() {
    const events = new FaceEvents(2, { blendshapes: true })
    const t = results()
    t.next(2, 0)
    const faces = events.faces(t, 0, [])
    const camera = new PerspectiveCamera(TRACKER_FOV_Y, 16 / 9, 1, 10000)
    camera.updateProjectionMatrix()
    const anchors = new FaceAnchors(faces, camera)
    anchors.setFrame(faces, events.identity.ids, false)
    const view = { camera, videoToClip: createVideoToClip(), width: 1280, height: 720 }
    return { events, faces, anchors, view }
  }

  it('measures the pairs once for the filters whose script wants them, and queues their contact events', () => {
    const { events, faces, anchors, view } = pairsSetup()
    const update = vi.fn((_timeMs: number, _geometry: unknown) => ({ count: 1, items: [{ name: 'pairContact', a: 1, b: 2 }] }))
    const contacts = { update, reset() {}, contact: Uint8Array.of(1) }
    const a = faceFilter()
    const b = faceFilter()
    const none = faceFilter()
    for (const f of [a, b]) (f.filter as { pairs: unknown }).pairs = contacts
    ;(none.filter as { host: unknown }).host = undefined
    ;(none.filter as { pairs: unknown }).pairs = contacts
    events.detectPairs(faces, 0.5, [a.filter, b.filter, none.filter], anchors, view)
    expect(update).toHaveBeenCalledTimes(2)
    expect(update.mock.calls[0]![0]).toBe(500)
    expect(a.queued).toEqual([{ name: 'pairContact', faces: [1, 2] }])
    expect(events.pairData(a.filter)).toEqual([{ a: 1, b: 2, distance: expect.any(Number), contact: true }])
    expect(events.pairData(none.filter)).toEqual([{ a: 1, b: 2, distance: expect.any(Number), contact: true }])
    expect(events.pairData({ pairs: undefined })).toEqual([])
  })
})

describe('hasBlendshapes', () => {
  it('is false for a result whose blendshapes are all 0', () => {
    const faces: FaceFrame = createFaceFrame(1)
    expect(hasBlendshapes(faces)).toBe(false)
    faces.blendshapes[3] = 0.1
    expect(hasBlendshapes(faces)).toBe(true)
  })
})
