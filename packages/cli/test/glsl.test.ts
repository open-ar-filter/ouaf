/**
 * `chromiumCompiler` (#234) without a browser: Playwright is faked, and the page function runs here on a fake WebGL2
 * context. `e2e/validate-glsl.spec.ts` compiles real shaders in headless Chromium.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const launched = { count: 0, closed: 0, pages: 0, pagesClosed: 0 }

vi.mock('../src/browser.ts', async (original) => ({
  ...(await original<typeof import('../src/browser.ts')>()),
  loadChromium: vi.fn(async () => ({})),
  launchChromium: vi.fn(async () => {
    launched.count++
    return {
      newPage: async () => {
        launched.pages++
        return {
          // Runs the page function here, as Playwright would in the page.
          evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) => fn(structuredClone(arg)),
          close: async () => void launched.pagesClosed++,
        }
      },
      close: async () => void launched.closed++,
    }
  }),
}))

const { chromiumCompiler } = await import('../src/glsl.ts')
const { BrowserSetupError } = await import('../src/browser.ts')

/** A WebGL2 context whose compiler refuses sources containing `BAD`, and whose linker refuses `NOLINK`. */
function fakeGl() {
  const log = { deleted: 0, programs: 0 }
  const gl = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    createShader: (type: number) => ({ type, source: '' }),
    shaderSource: (shader: { source: string }, source: string) => void (shader.source = source),
    compileShader: () => {},
    getShaderParameter: (shader: { source: string }) => !shader.source.includes('BAD'),
    getShaderInfoLog: (shader: { source: string; type: number }) => (shader.source.includes('SILENT') ? '' : `ERROR: 0:2: 'BAD' : syntax error (${shader.type === 1 ? 'vertex' : 'fragment'})`),
    createProgram: () => ({ shaders: [] as Array<{ source: string }> }),
    attachShader: (program: { shaders: Array<{ source: string }> }, shader: { source: string }) => void program.shaders.push(shader),
    linkProgram: () => void log.programs++,
    getProgramParameter: (program: { shaders: Array<{ source: string }> }) => !program.shaders.some((s) => s.source.includes('NOLINK')),
    getProgramInfoLog: (program: { shaders: Array<{ source: string }> }) => (program.shaders.some((s) => s.source.includes('QUIET')) ? '' : 'ERROR: varying vUv not written'),
    deleteProgram: () => {},
    deleteShader: () => void log.deleted++,
  }
  return { gl, log }
}

function stubDocument(gl: unknown) {
  vi.stubGlobal('document', { createElement: () => ({ getContext: (type: string) => (type === 'webgl2' ? gl : null) }) })
}

afterEach(() => {
  vi.unstubAllGlobals()
  Object.assign(launched, { count: 0, closed: 0, pages: 0, pagesClosed: 0 })
})

describe('chromiumCompiler (spec §11)', () => {
  it('compiles and links each program in a page, with #version 300 es, and reports each failing step', async () => {
    const { gl, log } = fakeGl()
    stubDocument(gl)
    const compile = chromiumCompiler()
    const logs = await compile([
      { vertex: 'void main() {}', fragment: 'void main() {}' },
      { vertex: 'BAD', fragment: 'void main() {}' },
      { vertex: 'void main() {}', fragment: 'BAD SILENT' },
      { vertex: 'void main() {}', fragment: 'NOLINK' },
      { vertex: 'void main() {}', fragment: 'NOLINK QUIET' },
    ])
    expect(logs).toEqual([
      {},
      { vertex: "ERROR: 0:2: 'BAD' : syntax error (vertex)" },
      { fragment: 'does not compile' },
      { link: 'ERROR: varying vUv not written' },
      { link: 'does not link' },
    ])
    // Only the programs whose shaders compiled are linked; every shader is deleted.
    expect(log.programs).toBe(3)
    expect(log.deleted).toBe(10)
    // One page per call, closed; the browser is kept for the next call, until close().
    await compile([{ vertex: 'void main() {}', fragment: 'void main() {}' }])
    expect(launched).toMatchObject({ count: 1, pages: 2, pagesClosed: 2 })
    await compile.close()
    expect(launched.closed).toBe(1)
    await compile.close()
    expect(launched.closed).toBe(1)
  })

  it('starts nothing for no program', async () => {
    const compile = chromiumCompiler()
    expect(await compile([])).toEqual([])
    expect(launched.count).toBe(0)
    await compile.close()
  })

  it('is a setup error where the page has no WebGL2', async () => {
    stubDocument(null)
    const compile = chromiumCompiler()
    const error = await compile([{ vertex: 'void main() {}', fragment: 'void main() {}' }]).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BrowserSetupError)
    expect((error as Error).message).toBe('Cannot compile shaders: WebGL2 is not available in this Chromium.')
    expect(launched.pagesClosed).toBe(1)
    await compile.close()
  })
})
