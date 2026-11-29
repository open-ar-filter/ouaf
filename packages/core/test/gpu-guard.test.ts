import { describe, expect, it } from 'vitest'
import { GpuContextLostError, GpuStalledError } from '../src/engine/errors.ts'
import { CONTEXT_LOSS_WINDOW_MS, GpuGuard, type GuardedFilter } from '../src/engine/gpu-guard.ts'
import { GPU_STALL_FRAMES, GPU_STALL_MS } from '../src/engine/gpu-watchdog.ts'
import type { LayerInstance } from '../src/engine/layer-type.ts'
import { fakeFences } from './engine-harness.ts'

function guarded(id: string, options: { shader?: boolean; active?: boolean; kind?: 'pass' | 'object'; layerActive?: boolean } = {}): GuardedFilter {
  const instance = { kind: options.kind ?? 'pass', active: options.layerActive ?? true, authorShader: options.shader ?? true } as unknown as LayerInstance
  return { manifest: { id }, active: options.active ?? true, enabled: true, authorShader: options.shader ?? true, lastAuthorDraw: -Infinity, layers: [{ instance }] }
}

function setup(stack: GuardedFilter[], hidden = false) {
  const clock = { now: 10_000 }
  const fences = fakeFences()
  const log = { disabled: [] as string[][], warnings: [] as string[], errors: [] as Error[] }
  const timers: Array<() => void> = []
  const guard = new GpuGuard({
    gl: fences.gl,
    stack: () => stack,
    disable: (filters) => void log.disabled.push(filters.map((f) => f.manifest.id)),
    warn: (code, message) => void log.warnings.push(`${code}: ${message}`),
    error: (e) => void log.errors.push(e),
    now: () => clock.now,
    hidden: () => hidden,
    watchdog: { setTimeout: (fn) => timers.push(fn), clearTimeout: () => {} },
  })
  return { guard, clock, fences, log, timers }
}

describe('GpuGuard (spec §11, §15.5)', () => {
  it('notes the active filters whose author shaders draw in a frame', () => {
    const stack = [guarded('shader'), guarded('plain', { shader: false }), guarded('off', { active: false }), guarded('object', { kind: 'object' }), guarded('idle', { layerActive: false })]
    const { guard } = setup(stack)
    expect(guard.markDraws(42).map((f) => f.manifest.id)).toEqual(['shader'])
    expect(stack[0]!.lastAuthorDraw).toBe(42)
    expect(stack[3]!.lastAuthorDraw).toBe(-Infinity)
  })

  it('disables, on a context loss, the filters whose shader was drawn within the window', () => {
    const recent = guarded('recent')
    const old = guarded('old')
    const plain = guarded('plain', { shader: false })
    const { guard, clock, log } = setup([recent, old, plain])
    old.lastAuthorDraw = clock.now - CONTEXT_LOSS_WINDOW_MS - 1
    recent.lastAuthorDraw = clock.now - 100
    guard.contextLost()
    expect(guard.lost).toBe(true)
    expect(recent.enabled).toBe(false)
    expect(old.enabled).toBe(true)
    expect(log.disabled).toEqual([['recent']])
    expect(log.warnings).toEqual(['gpu-context-lost: The GPU context was lost; disabled "recent", whose shader was drawing. Rendering resumes when the browser restores the context.'])
    expect(log.errors).toHaveLength(1)
    expect(log.errors[0]).toBeInstanceOf(GpuContextLostError)
    // Once: a second event changes nothing until the context is restored.
    guard.contextLost()
    expect(log.warnings).toHaveLength(1)
    guard.contextRestored()
    expect(guard.lost).toBe(false)
  })

  it('blames nobody for a loss while the page is hidden', () => {
    const shader = guarded('shader')
    const { guard, clock, log } = setup([shader], true)
    shader.lastAuthorDraw = clock.now
    guard.contextLost()
    expect(shader.enabled).toBe(true)
    expect(log.disabled).toEqual([])
    expect(log.warnings[0]).toBe('gpu-context-lost: The GPU context was lost. Rendering resumes when the browser restores the context.')
  })

  it('disables a filter whose frames keep the GPU busy, if it is still enabled in the stack', () => {
    const shader = guarded('shader')
    const gone = guarded('gone')
    const stack = [shader]
    const { guard, clock, fences, log } = setup(stack)
    fences.state.busy = true
    stack.push(gone)
    guard.markDraws(clock.now)
    stack.pop() // `gone` drew, then left the stack
    guard.submitted(clock.now)
    clock.now += GPU_STALL_MS * GPU_STALL_FRAMES + 1
    guard.watchdog.poll()
    expect(log.disabled).toEqual([['shader']])
    expect(shader.enabled).toBe(false)
    expect(log.errors).toHaveLength(1)
    expect(log.errors[0]).toBeInstanceOf(GpuStalledError)
  })

  it('stops after dispose: no more losses or verdicts', () => {
    const shader = guarded('shader')
    const { guard, clock, fences, log } = setup([shader])
    fences.state.busy = true
    guard.markDraws(clock.now)
    guard.submitted(clock.now)
    guard.dispose()
    expect(guard.watchdog.pending).toBe(0)
    guard.contextLost()
    guard.contextRestored()
    expect(guard.lost).toBe(false)
    expect(log.warnings).toEqual([])
  })
})
