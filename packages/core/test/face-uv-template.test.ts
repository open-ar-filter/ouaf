import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FEATURE_CONTOURS, HEAD_TEMPLATE_EARS, HEAD_TEMPLATE_JAW, TEMPLATE_SIZE, headUvTemplateSvg, uvTemplateSvg } from '../scripts/build-uv-template.ts'
import { FACE_MESH_VERTICES, FACE_OVAL } from '../src/anchoring/face-mesh.ts'

describe('UV template (docs/spec/face-uv-template.svg)', () => {
  it('is up to date with its script (npm run build:uv-template -w @ouaf/core)', () => {
    const committed = readFileSync(new URL('../../../docs/spec/face-uv-template.svg', import.meta.url), 'utf8')
    expect(committed).toBe(uvTemplateSvg())
  })

  it('draws the mesh, the holes and the features in separate layers, inside the image', () => {
    const svg = uvTemplateSvg()
    for (const id of ['background', 'mesh', 'holes', 'features', 'labels']) {
      expect(svg).toContain(`<g id="${id}" inkscape:groupmode="layer"`)
    }
    expect(svg).toContain(`viewBox="0 0 ${TEMPLATE_SIZE} ${TEMPLATE_SIZE}"`)
    const coordinates = [...svg.matchAll(/[ML]([\d.]+),([\d.]+)/g)].flatMap((m) => [Number(m[1]), Number(m[2])])
    expect(coordinates.length).toBeGreaterThan(1000)
    for (const c of coordinates) {
      expect(c).toBeGreaterThan(0)
      expect(c).toBeLessThan(TEMPLATE_SIZE)
    }
  })

  it('outlines features with face mesh vertices', () => {
    for (const contour of Object.values(FEATURE_CONTOURS)) {
      expect(new Set(contour).size).toBe(contour.length)
      for (const v of contour) expect(v).toBeLessThan(FACE_MESH_VERTICES)
    }
  })
})

describe('head UV template (docs/spec/head-uv-template.svg)', () => {
  it('is up to date with its script (npm run build:uv-template -w @ouaf/core)', () => {
    const committed = readFileSync(new URL('../../../docs/spec/head-uv-template.svg', import.meta.url), 'utf8')
    expect(committed).toBe(headUvTemplateSvg())
  })

  it('draws the mesh, the neck, the face and the guides in separate layers, inside the image', () => {
    const svg = headUvTemplateSvg()
    for (const id of ['background', 'mesh', 'neck', 'face', 'guides', 'labels']) {
      expect(svg).toContain(`<g id="${id}" inkscape:groupmode="layer"`)
    }
    for (const id of ['faceContour', 'frontLimit', 'leftEar', 'rightEar', 'backPole']) expect(svg).toContain(`id="${id}"`)
    expect(svg).toContain(`viewBox="0 0 ${TEMPLATE_SIZE} ${TEMPLATE_SIZE}"`)
    const coordinates = [...svg.matchAll(/[ML]([\d.]+),([\d.]+)/g)].flatMap((m) => [Number(m[1]), Number(m[2])])
    expect(coordinates.length).toBeGreaterThan(1000)
    for (const c of coordinates) {
      expect(c).toBeGreaterThanOrEqual(0)
      expect(c).toBeLessThanOrEqual(TEMPLATE_SIZE)
    }
  })

  it('marks the jaw and the ears on meridians of the face contour, the ears at the same height on both sides', () => {
    const n = FACE_OVAL.length
    expect(HEAD_TEMPLATE_JAW.from).toBeGreaterThan(n / 4)
    expect(HEAD_TEMPLATE_JAW.to).toBeLessThan((3 * n) / 4)
    expect(HEAD_TEMPLATE_JAW.from + HEAD_TEMPLATE_JAW.to).toBe(n) // symmetric around the chin
    const [left, right] = HEAD_TEMPLATE_EARS
    expect([n - right.to, n - right.from]).toEqual([left.from, left.to])
  })
})
