import { describe, expect, it } from 'vitest'
import { apiSurface } from '../../core/test/api-surface.ts'

/**
 * What `@ouaf/cli` exports (#228): the `ouaf` command as a library, for tools and the playground's dev server. A name
 * added to `src/index.ts` fails here until it is added to the list, so that the API only grows on purpose; every export
 * is documented where it is declared.
 */
const NAMES = [
  'CHROMIUM_ARGS', 'Command', 'DEFAULT_MODELS', 'DEFAULT_OUT_DIR', 'DEFAULT_REFERENCES', 'DevFile',
  'DevFilterEntry', 'DevFilters', 'DevReport', 'EXIT', 'EntryType', 'ExitCode', 'FILTER_ENTRIES', 'Ffmpeg',
  'FilterPackOptions', 'FilterPackResult', 'GLSL_MAX_FACES', 'IMAGE_FRAMES', 'IMAGE_TYPES', 'INSTALL_HINT',
  'InputOptions', 'InputSource', 'Io', 'PACK_DEFAULTS', 'PREVIEW_MAX_SIZE', 'PREVIEW_ORIGIN', 'PREVIEW_TIMEOUT_MS',
  'PackAlphaDeps', 'PackAlphaOptions', 'PackError', 'PackInputError', 'PackPlan', 'PackResult', 'PackSourceError',
  'PackageEntry', 'PackageIssue', 'PackageReport', 'PackageSource', 'PreviewDeps', 'PreviewEvent', 'PreviewFilter',
  'PreviewFrames', 'PreviewJob', 'PreviewOptions', 'PreviewPageFailure', 'PreviewPageOutcome', 'PreviewPageResult',
  'PreviewPeak', 'PreviewResult', 'PreviewSetupError', 'PreviewShot', 'PreviewShotFailure', 'PreviewSignal',
  'PreviewTiming', 'ProcessResult', 'ProcessRunner', 'REPORT_FORMAT', 'RUN_HEAP_MB', 'RUN_NODE_FLAGS',
  'RUN_TIMEOUT_MS', 'Reference', 'ReferenceError', 'RunReply', 'RunRequest', 'SCRIPT_KEYS', 'SkippedCheck',
  'SourceError', 'SourceInfo', 'ToolError', 'UsageError', 'VIDEO_RECOMMENDED', 'VIDEO_TYPES', 'ValidateOptions',
  'ZipInput', 'bundlePage', 'checkOptions', 'createPackAlpha', 'createPreview', 'displayPath', 'ffmpegArgs',
  'ffprobePath', 'filterGraph', 'filterLabel', 'findFfmpeg', 'formatReport', 'inputReference', 'loadFilters',
  'loadReferences', 'mayBundle', 'memorySource', 'openFolder', 'openPackage', 'openZip', 'packAlpha', 'packFolder',
  'plan', 'pngSequence', 'previewFilters', 'probe', 'reportJson', 'resolveInput', 'run', 'runFilter', 'runIsolated',
  'spawnRunner', 'tail', 'tuneFilters', 'validatePackage', 'validatePath', 'writeZip', 'zipSource',
]

describe('the exports of @ouaf/cli (#228)', () => {
  it('exports by name what the list says, each one documented where it is declared', () => {
    const surface = apiSurface('packages/cli/src/index.ts')
    expect(surface.map((e) => e.name)).toEqual(NAMES)
    expect(surface.filter((e) => !e.file).map((e) => e.name), 'declaration not found').toEqual([])
    expect(surface.filter((e) => !e.documented).map((e) => `${e.name} (${e.file})`), 'no doc comment').toEqual([])
  })
})
