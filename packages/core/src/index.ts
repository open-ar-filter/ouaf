/**
 * `@ouaf/core`, the Ouaf engine: what hosts and plugin authors use. Every export is listed by name and documented
 * (`test/public-api.test.ts`); the tools' and the playground's helpers are in `@ouaf/core/perf` and
 * `@ouaf/core/internal`, which carry no compatibility promise (#228).
 */

// Version
export { VERSION } from './version.ts'
export { ENGINE_VERSION } from './engine/engine.ts'

// The engine (docs/decisions/engine-architecture.md)
export {
  createEngine, Engine, type EngineOptions, type EngineEvents, type EngineStats, type EngineWarning,
  type PerformanceEvent, type FilterEvent, type FilterInput, type FilterSpec, type SourceInput, type SourceOptions,
  type SourceRegime, type SourceEndEvent, type ExportOptions, type ExportProgress, type VideoExport
} from './engine/engine.ts'
export {
  type PerformanceState, type Capability, type GovernorTuning, DEFAULT_GOVERNOR_TUNING
} from './engine/governor.ts'
export { type VideoEncodingOptions } from './engine/frame-encoder.ts'
export { type SnapshotOptions, type RecordOptions, type Recording, type OutputStreamOptions } from './engine/outputs.ts'
export { type ResolutionTuning, DEFAULT_RESOLUTION_TUNING } from './engine/resolution-governor.ts'
export { type FitMode } from './viewport.ts'

// Filters and their params
export { type FilterHandle, type FilterEvents, type ExpressionEventPayload } from './engine/filter.ts'
export { type ParamValue, type AssetFile } from './params/values.ts'
export { type ParamChange } from './params/store.ts'

// Errors
export {
  OuafError, type OuafErrorCode, type OuafWarningCode, AssetError, GpuContextLostError, GpuStalledError,
  IncompatibleEngineError, IncompatibleSourceError, InvalidManifestError, InvalidParamError, MissingPluginError,
  PackageError, type PackageErrorReason, ShaderCompileError, type ShaderErrorDetail
} from './engine/errors.ts'
export { type ParamErrorCode } from './params/errors.ts'

// Sources
export { CameraSource, type CameraOptions, type FacingMode, CameraError, type CameraErrorCode } from './camera.ts'
export { VideoFileSource, type VideoFileOptions, VideoFileError, type VideoSource } from './video-source.ts'
export {
  OfflineVideoSource, type OfflineVideoOptions, type OfflineFrame, type OfflineAudioInfo
} from './offline-video.ts'
export { Mp4Error } from './mp4.ts'
export { type FrameImage } from './frame-image.ts'

// Filter sources and packages
export { type FilterSource, memorySource, type MemorySourceInit, urlSource } from './engine/assets.ts'
export {
  packageSource, type PackageSourceOptions, type PackageInput, fetchPackage, isPackageUrl
} from './engine/package.ts'

// Validation: the validator the engine runs on every manifest (@ouaf/spec)
export { validateManifest, formatIssues, type Issue } from '@ouaf/spec'

// The script sandbox on a site of its own (SECURITY.md)
export { sandboxDocument, SANDBOX_HEADERS } from './script/sandbox-document.ts'

// Plugins (spec §14)
export {
  type OuafPlugin, type PluginApi, type FaceTrackerImpl, type FrameTracker, type TrackerConfig, type TrackerEnv,
  type BackendInfo, type SourceImpl, type TrackingObserver, type RenderPassImpl, type EventSource, type EventSourceImpl
} from './engine/plugin.ts'
export { builtinPlugins, createDefaultFaceTracker, type DefaultFaceTrackerOptions } from './engine/builtin.ts'
export {
  type LayerTypeImpl, type LayerDecl, type LayerInstance, type PassLayer, type ObjectLayer, type ObjectPlacement, type MorphLayer, type MorphFace,
  type LayerContext, type FrameContext, type PassContext, type PrepareContext, type ObjectsView, type HostAssetReader
} from './engine/layer-type.ts'
export { type AssetLoader, type AssetRequest, type LoaderKind, type LoadedAssets } from './engine/assets.ts'
export { type ParamReader } from './params/store.ts'
export { type BindingEnv, type NumberBinding } from './bindings/types.ts'
export { compileNumberBinding } from './bindings/compile.ts'
export { type AnchorProvider } from './engine/anchor-provider.ts'
export { FULLSCREEN_VERTEX } from './engine/compositor.ts'

// Face data
export {
  type FaceFrame, createFaceFrame, type TrackerInput, type Delegate, LANDMARK_COUNT, LANDMARKS_STRIDE,
  BLENDSHAPE_COUNT, BLENDSHAPE_NAMES, type BlendshapeName, blendshapeIndex, BLENDSHAPES_STRIDE, MATRIX_STRIDE
} from './face.ts'
// The neutral face mesh a face morph reads `MorphFace.local` against (spec §5.1)
export { CANONICAL_MESH } from './anchoring/canonical-mesh.ts'
export { FACE_MESH_VERTICES } from './anchoring/face-mesh.ts'
