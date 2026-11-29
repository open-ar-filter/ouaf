/**
 * `@ouaf/core/perf`: perf sessions and frame statistics, as the playground's perf panel and benchmark record them
 * (`docs/perf/`). For tools: not part of the engine's API, and not covered by its version (#228).
 */

// Perf sessions (docs/perf/session-format.md)
export {
  SessionRecorder, type SessionRecorderOptions, type SessionRecorderState, type SessionStartOptions,
  type SessionEventInput, stringifySession, type PerfSession, PERF_SESSION_FORMAT, PERF_SESSION_VERSION,
  DEFAULT_SESSION_CAPACITY, type SessionColumnStats, type SessionDistribution, type SessionEvent, type SessionInterval,
  type SessionPipelineInfo, type SessionSamples, type SessionStats, type SessionStopReason, type SessionSummary
} from './perf-session.ts'

// Frame samples and rolling stats
export { type FrameSample, type FrameSampleSink, type PipelineInfo, createFrameSample } from './stats.ts'
export {
  RollingStats, type RollingStatsOptions, type RollingSnapshot, createRollingSnapshot, type Distribution,
  createDistribution, summarizeInto, percentileOfSorted
} from './perf-stats.ts'

// The device
export {
  collectDeviceInfo, type DeviceInfo, type DeviceInfoEnvironment, type GpuInfo, type ScreenInfo, type UserAgentDataInfo
} from './device-info.ts'
