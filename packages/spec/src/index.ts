/**
 * `@ouaf/spec`: the Ouaf v1 format, its TypeBox schemas, types and validator, shared by the engine, the tools and
 * editors. Every export is listed by name and documented (`test/public-api.test.ts`, #228).
 */
export {
  AssetPick, AssetRef, Color, Id, LocalizedText, Name, SemVer, SemVerRange, Spdx, type TAssetPick, type TAssetRef,
  type TColor, type TId, type TLocalizedText, type TVec2, type TVec3, Vec2, Vec3
} from './common.ts'
export {
  AssetBinding, Bindable, Binding, DataBinding, type DataValueType, mapKeyValue, ParamBinding, type TAssetBinding,
  type TBinding, type TDataBinding, type TParamBinding
} from './bindings.ts'
export {
  AssetParam, BooleanParam, ColorParam, NumberParam, ParamCommon, ParamDef, Params, type ParamTypeName, ParamTypes,
  Presets, SelectParam, StringParam, TextParam, type TParamDef, type TParams, type TPresets, Vec2Param, Vec3Param
} from './params.ts'
export {
  AssetBuiltin, AssetEmoji, AssetEntry, AssetFile, AssetInlineSvg, AssetKind, assetKind, AssetPath, Assets,
  kindFromPath, type TAssetEntry, type TAssetKind, type TAssets
} from './assets.ts'
export {
  Anchored, AnchorName, BUILTIN_LAYERS, CanvasLayer, CanvasSource, ColorLayer, FacesSelector, FaceTextureLayer, LayerBase,
  type LayerTypeDef, ModelLayer, MorphLayer, ShaderLayer, Shape, type Stage, STAGES, StickerLayer, type TCanvasLayer, type TCanvasSource,
  type TColorLayer, TextLayer, type TFaceTextureLayer, type TLayer, type TModelLayer, type TMorphLayer, type TShaderLayer,
  type TStickerLayer, type TTextLayer, type TWarpLayer, WarpLayer
} from './layers.ts'
export {
  buildManifestSchema, Credit, EventOptions, FORMAT_VERSION, ManifestEnvelope, Requires, ScriptInfo, type TManifest,
  type TRequires, type TScriptInfo
} from './manifest.ts'
export {
  type AnchorDef, BLENDSHAPES, type BuiltinDef, BUILTINS, createRegistry, type DataPathDef, type EventDef,
  extendRegistry, findEvent, type ScriptDataDef, type SpecContribution, type SpecRegistry, type Status
} from './registry.ts'
export {
  closest, formatIssues, type Issue, type ManifestFiles, type Severity, validateManifest, type ValidationResult
} from './validate.ts'
export { buildPublishedSchema, formatJson, hoistDefinitions, type Json, type JsonObject } from './json-schema.ts'
export { type Format, IMAGE_MAX_SIDE, type MediaInfo, sniff, VIDEO_MAX } from './media.ts'
export { CubeError, type CubeLut, MAX_LUT_1D_SIZE, MAX_LUT_3D_SIZE, parseCube } from './cube.ts'
export { decodeDataUri, gltfChunks, type GltfProblem, type GltfProblemCode, gltfProblems } from './gltf.ts'
export { KTX2_IDENTIFIER, type Ktx2Encoding, type Ktx2Info, ktx2Info, ktx2Problem } from './ktx2.ts'
export {
  Content, CONTENT_KINDS, CONTENT_MEDIA_TYPES, CONTENT_PARAM_TYPES, type ContentKind, type ContentKindDef,
  contentMediaTypes, contentProperties, hostFileProblem, isAssetBinding
} from './content.ts'
export {
  type AnimateOptions, type AnimValue, type Blendshape, DEFAULT_EASING, DEFAULT_SCRIPT_USES, defineFilter, type Easing,
  EASINGS, type EventPayload, type FaceAnchor, type FaceData, type FaceEventPayload, type FilterApi,
  type FilterDefinition, type Frame, type Keyframes, type LayerHandle, type MessagePayload, type PairData,
  type PairEventPayload, type ParamChangePayload, type ParamValue, SCRIPT_LIMITS, SCRIPT_USES, type ScriptUse,
  type SettableProps, type Timer
} from './script.ts'
export {
  checkShaderSource, parseShaderLog, SHADER_FACE_INPUTS, SHADER_FACE_VERTEX, SHADER_FULLSCREEN_VERTEX,
  SHADER_INTERNALS, ShaderDeclarationError, type ShaderDiagnostic, shaderNameProblem, type ShaderSourceIssue,
  type ShaderStage, type ShaderUniformType, shaderUniformType, type ShaderUses, shaderUses, shaderVertex,
  type ShaderWrapOptions, stripGlslComments, type UniformTypeLookup, uniformTypeOf, uniformTypeOfParam,
  type WrappedShader, wrapShader
} from './shader.ts'
export {
  checkPackageEntries, checkPackageSize, formatBytes, inPackageLayout, isUnsafePackagePath, missingManifestHint,
  PACKAGE_ARCHIVE_OVERHEAD_BYTES, PACKAGE_MAX_ARCHIVE_BYTES, PACKAGE_MAX_BYTES, PACKAGE_MAX_ENTRIES,
  PACKAGE_RECOMMENDED_BYTES, type PackageEntryInfo, type PackageLayout, type PackageProblem, type PackageProblemCode,
  type PackageSize
} from './package.ts'
export {
  readZipEntries, ZIP_DEFLATED, ZIP_STORED, type ZipEntry, zipEntryData, zipEntryType, ZipError, type ZipErrorCode
} from './zip.ts'
