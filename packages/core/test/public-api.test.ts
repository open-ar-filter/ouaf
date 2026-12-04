import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { SourceInput } from '../src/engine/engine.ts'
import { VERSION } from '../src/version.ts'
import { apiSurface } from './api-surface.ts'

/**
 * What `@ouaf/core` exports (#228). A name added to an entry point fails here until it is added to its list, so that
 * the public API only grows on purpose; every export is documented where it is declared. `@ouaf/core` is for hosts and
 * plugin authors; `/perf` and `/internal` are the tools' and carry no compatibility promise.
 */
const ENTRIES: Record<string, { file: string; names: string[] }> = {
  '@ouaf/core': {
    file: 'packages/core/src/index.ts',
    names: [
      'AnchorProvider', 'AssetError', 'AssetFile', 'AssetLoader', 'AssetRequest', 'BLENDSHAPES_STRIDE',
      'BLENDSHAPE_COUNT', 'BLENDSHAPE_NAMES', 'BackendInfo', 'BindingEnv', 'BlendshapeName', 'CameraError',
      'CameraErrorCode', 'CameraOptions', 'CameraSource', 'Capability', 'DEFAULT_GOVERNOR_TUNING',
      'DEFAULT_RESOLUTION_TUNING', 'DefaultFaceTrackerOptions', 'Delegate', 'ENGINE_VERSION', 'Engine',
      'EngineEvents', 'EngineOptions', 'EngineStats', 'EngineWarning', 'EventSource', 'EventSourceImpl',
      'ExportOptions', 'ExportProgress', 'ExpressionEventPayload', 'FULLSCREEN_VERTEX', 'FaceFrame',
      'FaceTrackerImpl', 'FacingMode', 'FilterEvent', 'FilterEvents', 'FilterHandle', 'FilterInput', 'FilterSource',
      'FilterSpec', 'FitMode', 'FrameContext', 'FrameImage', 'FrameTracker', 'GovernorTuning', 'GpuContextLostError',
      'GpuStalledError', 'HostAssetReader', 'IncompatibleEngineError', 'IncompatibleSourceError',
      'InvalidManifestError', 'InvalidParamError', 'Issue', 'LANDMARKS_STRIDE', 'LANDMARK_COUNT', 'LandmarkModifier',
      'LayerContext', 'LayerDecl', 'LayerInstance', 'LayerTypeImpl', 'LoadedAssets', 'LoaderKind', 'MATRIX_STRIDE',
      'MemorySourceInit', 'MissingPluginError', 'MorphFace', 'MorphLayer', 'Mp4Error', 'ObjectLayer', 'ObjectPlacement', 'ObjectsView',
      'OfflineAudioInfo', 'OfflineFrame', 'OfflineVideoOptions', 'OfflineVideoSource', 'OuafError', 'OuafErrorCode',
      'OuafPlugin', 'OuafWarningCode', 'OutputStreamOptions', 'PackageError', 'PackageErrorReason', 'PackageInput',
      'PackageSourceOptions', 'ParamChange', 'ParamErrorCode', 'ParamReader', 'ParamValue', 'PassContext',
      'PassLayer', 'PerformanceEvent', 'PerformanceState', 'PluginApi', 'RecordOptions', 'Recording',
      'RenderPassImpl', 'ResolutionTuning', 'SANDBOX_HEADERS', 'ShaderCompileError', 'ShaderErrorDetail',
      'SnapshotOptions', 'SourceEndEvent', 'SourceImpl', 'SourceInput', 'SourceOptions', 'SourceRegime',
      'TrackerConfig', 'TrackerEnv', 'TrackerInput', 'VERSION', 'VideoEncodingOptions', 'VideoExport',
      'VideoFileError', 'VideoFileOptions', 'VideoFileSource', 'VideoSource', 'blendshapeIndex', 'builtinPlugins',
      'createDefaultFaceTracker', 'createEngine', 'createFaceFrame', 'fetchPackage', 'formatIssues', 'isPackageUrl',
      'memorySource', 'packageSource', 'sandboxDocument', 'urlSource', 'validateManifest',
    ],
  },
  '@ouaf/core/perf': {
    file: 'packages/core/src/perf.ts',
    names: [
      'DEFAULT_SESSION_CAPACITY', 'DeviceInfo', 'DeviceInfoEnvironment', 'Distribution', 'FrameSample',
      'FrameSampleSink', 'GpuInfo', 'PERF_SESSION_FORMAT', 'PERF_SESSION_VERSION', 'PerfSession', 'PipelineInfo',
      'RollingSnapshot', 'RollingStats', 'RollingStatsOptions', 'ScreenInfo', 'SessionColumnStats',
      'SessionDistribution', 'SessionEvent', 'SessionEventInput', 'SessionInterval', 'SessionPipelineInfo',
      'SessionRecorder', 'SessionRecorderOptions', 'SessionRecorderState', 'SessionSamples', 'SessionStartOptions',
      'SessionStats', 'SessionStopReason', 'SessionSummary', 'UserAgentDataInfo', 'collectDeviceInfo',
      'createDistribution', 'createFrameSample', 'createRollingSnapshot', 'percentileOfSorted', 'stringifySession',
      'summarizeInto',
    ],
  },
  '@ouaf/core/internal': {
    file: 'packages/core/src/internal.ts',
    names: [
      'ANCHOR_DEFAULT_FOLLOW', 'BACKEND_STORE_PREFIX', 'CANONICAL_MESH', 'EngineInternals', 'EngineView',
      'ExpressionEventDetector', 'FACE_MESH_VERTICES', 'FaceFrameView', 'FaceTracker', 'FaceTrackerOptions',
      'FrameScheduler', 'GeometrySignals', 'LANDMARK_ANCHOR_NAMES', 'LandmarkAnchor', 'LiteRtTrackerOptions',
      'MAIN_THREAD_WEIGHT', 'MORPH_CENTER', 'MORPH_OFFSET', 'MORPH_RADIUS', 'MORPH_SCALE', 'MORPH_VALUES',
      'MorphAnchor', 'Mp4AudioTrack', 'Mp4Sample', 'Mp4VideoTrack', 'ParamError', 'Renderer', 'RendererOptions',
      'SIGNAL', 'SelectOptions', 'TrackingThrottle', 'VideoFrameInfo', 'VideoToClip', 'WasmLoader', 'addRegionMorph',
      'blendshapeSignals', 'cameraToVideo', 'checkParamValue', 'clipToPixelX', 'clipToPixelY', 'compileNumberBinding',
      'computeAnchorMatrix', 'computeVideoToClip', 'copyFaceFrame', 'createFaceTracker', 'createLiteRtFaceTracker',
      'createRenderer', 'createSignals', 'createVideoToClip', 'demuxMp4', 'demuxMp4Audio', 'faceFrameByteLength',
      'faceFrameView', 'liveAnchorPosition', 'lutTextureData', 'mediaPipeFaceTracker', 'morphAnchor', 'morphDebug',
      'parseFacesSelector', 'selectFaces', 'throttlePlugin', 'videoToClipX', 'videoToClipY',
    ],
  },
}

describe('the exports of @ouaf/core (#228)', () => {
  for (const [entry, { file, names }] of Object.entries(ENTRIES)) {
    it(`${entry}: exports by name what its list says, each one documented where it is declared`, () => {
      const surface = apiSurface(file)
      expect(surface.map((e) => e.name)).toEqual(names)
      expect(surface.filter((e) => !e.file).map((e) => e.name), 'declaration not found').toEqual([])
      expect(surface.filter((e) => !e.documented).map((e) => `${e.name} (${e.file})`), 'no doc comment').toEqual([])
    })
  }

  it('the entry points do not overlap, and package.json exports them', () => {
    const all = Object.values(ENTRIES).flatMap((e) => e.names)
    expect(new Set(all).size).toBe(all.length)
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string
      exports: Record<string, string>
    }
    expect(pkg.exports).toMatchObject({
      '.': './src/index.ts',
      './perf': './src/perf.ts',
      './internal': './src/internal.ts',
    })
    expect(VERSION).toBe(pkg.version)
  })

  it('SourceInput takes sources and plugin objects, not strings or numbers (checked by the typecheck)', () => {
    const accepts = (input: SourceInput) => input
    expect(accepts({ kind: 'plugin-source' })).toEqual({ kind: 'plugin-source' })
    // @ts-expect-error a string is not a source
    accepts('camera')
    // @ts-expect-error nor is a number
    accepts(42)
  })
})
