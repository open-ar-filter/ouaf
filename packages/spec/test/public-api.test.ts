import { describe, expect, it } from 'vitest'
import { apiSurface } from '../../core/test/api-surface.ts'

/**
 * What `@ouaf/spec` exports (#228): the format: its schemas, types and validator, for the engine, the tools and
 * editors. A name added to `src/index.ts` fails here until it is added to the list, so that the API only grows on
 * purpose; every export is documented where it is declared.
 */
const NAMES = [
  'AnchorDef', 'AnchorName', 'Anchored', 'AnimValue', 'AnimateOptions', 'AssetBinding', 'AssetBuiltin',
  'AssetEmoji', 'AssetEntry', 'AssetFile', 'AssetInlineSvg', 'AssetKind', 'AssetParam', 'AssetPath', 'AssetPick',
  'AssetRef', 'Assets', 'BLENDSHAPES', 'BUILTINS', 'BUILTIN_LAYERS', 'Bindable', 'Binding', 'Blendshape',
  'BooleanParam', 'BuiltinDef', 'CONTENT_KINDS', 'CONTENT_MEDIA_TYPES', 'CONTENT_PARAM_TYPES', 'CanvasLayer', 'CanvasSource',
  'Color', 'ColorLayer', 'ColorParam', 'Content', 'ContentKind', 'ContentKindDef', 'Credit', 'CubeError', 'CubeLut',
  'DEFAULT_EASING', 'DEFAULT_SCRIPT_USES', 'DataBinding', 'DataPathDef', 'DataValueType', 'EASINGS', 'Easing',
  'EventDef', 'EventOptions', 'EventPayload', 'FORMAT_VERSION', 'FaceAnchor', 'FaceData', 'FaceEventPayload',
  'FaceTextureLayer', 'FacesSelector', 'FilterApi', 'FilterDefinition', 'Format', 'Frame', 'GltfProblem', 'GltfProblemCode',
  'IMAGE_MAX_SIDE', 'Id', 'Issue', 'Json', 'JsonObject', 'KTX2_IDENTIFIER', 'Keyframes', 'Ktx2Encoding', 'Ktx2Info',
  'LayerBase', 'LayerHandle', 'LayerTypeDef', 'LocalizedText', 'MAX_LUT_1D_SIZE', 'MAX_LUT_3D_SIZE',
  'ManifestEnvelope', 'ManifestFiles', 'MediaInfo', 'MessagePayload', 'ModelLayer', 'MorphLayer', 'Name', 'NumberParam',
  'PACKAGE_ARCHIVE_OVERHEAD_BYTES', 'PACKAGE_MAX_ARCHIVE_BYTES', 'PACKAGE_MAX_BYTES', 'PACKAGE_MAX_ENTRIES',
  'PACKAGE_RECOMMENDED_BYTES', 'PackageEntryInfo', 'PackageLayout', 'PackageProblem', 'PackageProblemCode',
  'PackageSize', 'PairData', 'PairEventPayload', 'ParamBinding', 'ParamChangePayload', 'ParamCommon', 'ParamDef',
  'ParamTypeName', 'ParamTypes', 'ParamValue', 'Params', 'Presets', 'Requires', 'SCRIPT_LIMITS', 'SCRIPT_USES',
  'SHADER_FACE_INPUTS', 'SHADER_FACE_VERTEX', 'SHADER_FULLSCREEN_VERTEX', 'SHADER_INTERNALS', 'STAGES',
  'ScriptDataDef', 'ScriptInfo', 'ScriptUse', 'SelectParam', 'SemVer', 'SemVerRange', 'SettableProps', 'Severity',
  'ShaderDeclarationError', 'ShaderDiagnostic', 'ShaderLayer', 'ShaderSourceIssue', 'ShaderStage',
  'ShaderUniformType', 'ShaderUses', 'ShaderWrapOptions', 'Shape', 'Spdx', 'SpecContribution', 'SpecRegistry',
  'Stage', 'Status', 'StickerLayer', 'StringParam', 'TAssetBinding', 'TAssetEntry', 'TAssetKind', 'TAssetPick',
  'TAssetRef', 'TAssets', 'TBinding', 'TCanvasLayer', 'TCanvasSource', 'TColor', 'TColorLayer', 'TDataBinding', 'TFaceTextureLayer', 'TId',
  'TLayer', 'TLocalizedText', 'TManifest', 'TModelLayer', 'TMorphLayer', 'TParamBinding', 'TParamDef', 'TParams', 'TPresets', 'TRequires',
  'TScriptInfo', 'TShaderLayer', 'TStickerLayer', 'TTextLayer', 'TVec2', 'TVec3', 'TWarpLayer', 'TextLayer',
  'TextParam', 'Timer', 'UniformTypeLookup', 'VIDEO_MAX', 'ValidationResult', 'Vec2', 'Vec2Param', 'Vec3',
  'Vec3Param', 'WarpLayer', 'WrappedShader', 'ZIP_DEFLATED', 'ZIP_STORED', 'ZipEntry', 'ZipError', 'ZipErrorCode',
  'assetKind', 'buildManifestSchema', 'buildPublishedSchema', 'checkPackageEntries', 'checkPackageSize',
  'checkShaderSource', 'closest', 'contentMediaTypes', 'contentProperties', 'createRegistry', 'decodeDataUri',
  'defineFilter', 'extendRegistry', 'findEvent', 'formatBytes', 'formatIssues', 'formatJson', 'gltfChunks', 'gltfProblems',
  'hoistDefinitions', 'hostFileProblem', 'inPackageLayout', 'isAssetBinding', 'isUnsafePackagePath', 'kindFromPath',
  'ktx2Info', 'ktx2Problem', 'mapKeyValue', 'missingManifestHint', 'parseCube', 'parseShaderLog', 'readZipEntries',
  'shaderNameProblem', 'shaderUniformType', 'shaderUses', 'shaderVertex', 'sniff', 'stripGlslComments',
  'uniformTypeOf', 'uniformTypeOfParam', 'validateManifest', 'wrapShader', 'zipEntryData', 'zipEntryType',
]

describe('the exports of @ouaf/spec (#228)', () => {
  it('exports by name what the list says, each one documented where it is declared', () => {
    const surface = apiSurface('packages/spec/src/index.ts')
    expect(surface.map((e) => e.name)).toEqual(NAMES)
    expect(surface.filter((e) => !e.file).map((e) => e.name), 'declaration not found').toEqual([])
    expect(surface.filter((e) => !e.documented).map((e) => `${e.name} (${e.file})`), 'no doc comment').toEqual([])
  })
})
