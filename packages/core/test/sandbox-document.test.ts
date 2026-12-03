import { describe, expect, it } from 'vitest'
import { SANDBOX_CSP, SANDBOX_HEADERS, SANDBOX_PROTOCOL, sandboxDocument } from '../src/script/sandbox-document.ts'

describe('sandbox document (#181)', () => {
  it('carries its CSP and announces its protocol version', () => {
    const html = sandboxDocument()
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}">`)
    expect(html).toContain(`parent.postMessage({ t: 'ouaf:ready', v: ${SANDBOX_PROTOCOL} }, '*')`)
    expect(SANDBOX_CSP).toContain("connect-src 'none'")
  })

  it('is served sandboxed, with the same policy', () => {
    const csp = SANDBOX_HEADERS['Content-Security-Policy']!
    expect(csp.startsWith('sandbox allow-scripts; ')).toBe(true)
    expect(csp).toContain(SANDBOX_CSP)
    expect(SANDBOX_HEADERS['Content-Type']).toMatch(/^text\/html/)
  })

  it('may be framed by a cross-origin isolated page (#169)', () => {
    expect(SANDBOX_HEADERS['Cross-Origin-Embedder-Policy']).toBe('require-corp')
    expect(SANDBOX_HEADERS['Cross-Origin-Resource-Policy']).toBe('cross-origin')
  })
})
