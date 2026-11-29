/**
 * `@ouaf/cli` as a library: the `ouaf` command (`run`), and what it is made of, for tools that validate, pack or preview
 * filters, and for the playground's dev server (`DevFilters`). Every export is listed by name and documented
 * (`test/public-api.test.ts`, #228). The format itself is `@ouaf/spec`.
 */
export { type Command, EXIT, type ExitCode, type Io, UsageError } from './command.ts'
export { run } from './cli.ts'
export {
  type EntryType, memorySource, openFolder, openPackage, openZip, type PackageEntry, type PackageSource, SourceError,
  zipSource
} from './source.ts'
export {
  GLSL_MAX_FACES, type PackageIssue, type PackageReport, type SkippedCheck, type ValidateOptions, validatePackage,
  validatePath, VIDEO_RECOMMENDED
} from './validate.ts'
export { displayPath, formatReport, REPORT_FORMAT, reportJson } from './report.ts'
export {
  type Ffmpeg, ffprobePath, findFfmpeg, INSTALL_HINT, type ProcessResult, type ProcessRunner, spawnRunner, tail,
  ToolError
} from './ffmpeg.ts'
export {
  checkOptions, ffmpegArgs, filterGraph, type InputSource, PACK_DEFAULTS, packAlpha, type PackAlphaOptions, PackError,
  PackInputError, type PackPlan, type PackResult, plan, pngSequence, probe, resolveInput, type SourceInfo
} from './pack-alpha.ts'
export {
  FILTER_ENTRIES, type FilterPackOptions, type FilterPackResult, mayBundle, packFolder, PackSourceError, RUN_HEAP_MB,
  RUN_NODE_FLAGS, RUN_TIMEOUT_MS, runFilter, runIsolated, type RunReply, type RunRequest, SCRIPT_KEYS
} from './pack.ts'
export { writeZip, type ZipInput } from './zip.ts'
export { createPackAlpha, type PackAlphaDeps } from './commands/pack-alpha.ts'
export {
  bundlePage, CHROMIUM_ARGS, DEFAULT_MODELS, DEFAULT_OUT_DIR, filterLabel, loadFilters, PREVIEW_MAX_SIZE,
  PREVIEW_ORIGIN, PREVIEW_TIMEOUT_MS, type PreviewFilter, previewFilters, type PreviewOptions, type PreviewResult,
  PreviewSetupError, type PreviewShot, type PreviewShotFailure, tuneFilters
} from './preview.ts'
export {
  DEFAULT_REFERENCES, IMAGE_FRAMES, IMAGE_TYPES, type InputOptions, inputReference, loadReferences, type Reference,
  ReferenceError, VIDEO_TYPES
} from './preview/references.ts'
export {
  type PreviewEvent, type PreviewFrames, type PreviewJob, type PreviewPageFailure, type PreviewPageOutcome,
  type PreviewPageResult, type PreviewPeak, type PreviewSignal, type PreviewTiming
} from './preview/protocol.ts'
export { createPreview, type PreviewDeps } from './commands/preview.ts'
export { type DevFile, type DevFilterEntry, DevFilters, type DevReport } from './dev.ts'
