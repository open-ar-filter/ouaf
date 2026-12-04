/**
 * `@ouaf/core/internal`: helpers of the playground and the CLI (phase 0 page, debug overlays, tuning). No compatibility
 * promise: anything here may change or go in any release (#228).
 */

// Phase 0 page and spikes
export { Renderer, createRenderer, type RendererOptions } from './renderer.ts'
export { type FaceTracker } from './face.ts'
export { createFaceTracker, type FaceTrackerOptions, type WasmLoader } from './face-tracker.ts'
export { createLiteRtFaceTracker, type LiteRtTrackerOptions } from './litert/tracker.ts'
export { FrameScheduler, type VideoFrameInfo } from './scheduler.ts'

// Debug overlays of the playground
export { type LandmarkAnchor, LANDMARK_ANCHOR_NAMES, ANCHOR_DEFAULT_FOLLOW, liveAnchorPosition } from './anchors.ts'
export { computeAnchorMatrix } from './anchoring/anchor-matrix.ts'
export { cameraToVideo } from './anchoring/face-pose.ts'
export {
  type VideoToClip, createVideoToClip, computeVideoToClip, videoToClipX, videoToClipY, clipToPixelX, clipToPixelY
} from './viewport.ts'
export { copyFaceFrame, faceFrameByteLength, faceFrameView, type FaceFrameView } from './face-frame-buffer.ts'

// Expressions
export { ExpressionEventDetector } from './expressions/detector.ts'
export { GeometrySignals } from './expressions/geometry.ts'
export { SIGNAL, blendshapeSignals, createSignals } from './expressions/signals.ts'

// Engine tuning of the playground
export { BACKEND_STORE_PREFIX } from './engine/backend-choice.ts'
export { type TrackingThrottle, throttlePlugin } from './engine/throttle.ts'
export { compileNumberBinding } from './bindings/compile.ts'
export { lutTextureData } from './layers/color/cube.ts'

// Face morphs (#50): the playground's morph layer types and its mesh overlay, until the format has them
export { CANONICAL_MESH } from './anchoring/canonical-mesh.ts'
export { FACE_MESH_VERTICES } from './anchoring/face-mesh.ts'
export { MORPH_VALUES, MORPH_CENTER, MORPH_RADIUS, MORPH_OFFSET, MORPH_SCALE, addRegionMorph, morphAnchor, type MorphAnchor } from './layers/morph/field.ts'
export { morphDebug } from './layers/morph/pass.ts'
export { parseFacesSelector, selectFaces } from './layers/faces.ts'

// Engines in Node tests, on a fake compositor (#233)
export { type EngineInternals } from './engine/engine.ts'
export { type EngineView } from './engine/compositor.ts'

// Browser tests (window.ouaf.core of the engine page)
export { MAIN_THREAD_WEIGHT } from './engine/tracker-choice.ts'
export { mediaPipeFaceTracker } from './engine/builtin.ts'
export { demuxMp4, demuxMp4Audio, type Mp4Sample, type Mp4VideoTrack, type Mp4AudioTrack } from './mp4.ts'

// Params, for the CLI
export { ParamError } from './params/errors.ts'
export { checkParamValue, type SelectOptions } from './params/values.ts'
