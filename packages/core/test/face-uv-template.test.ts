import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FEATURE_CONTOURS, TEMPLATE_SIZE, uvTemplateSvg } from '../scripts/build-uv-template.ts'
import { FACE_MESH_VERTICES } from '../src/anchoring/face-mesh.ts'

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
