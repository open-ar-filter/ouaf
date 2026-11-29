/**
 * Shared building blocks of the Ouaf v1 format.
 * These schemas are the single source of truth: TypeScript types (Static<>) and the published JSON Schema.
 */
import { Type, type Static } from 'typebox'

/** Short identifier: filter, layer. */
export const Id = Type.String({
  pattern: '^[a-z0-9][a-z0-9-]{0,63}$',
  description: 'Lowercase letters, digits and dashes (1 to 64 characters), e.g. "text-bubble".',
})

/** Asset or parameter name (camelCase allowed). */
export const Name = Type.String({
  pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$',
  description: 'Starts with a letter; letters, digits, "_" and "-" (64 characters max).',
})

/** Schema of a semantic version (`1.0.0`). */
export const SemVer = Type.String({
  pattern: '^\\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.-]+)?$',
  description: 'Semantic version, e.g. "1.0.0".',
})

/** Schema of a simple version range (`1`, `^1.2.0`, `~1.4.1`). */
export const SemVerRange = Type.String({
  pattern: '^[\\^~]?\\d+(\\.\\d+){0,2}(-[0-9A-Za-z.-]+)?$',
  description: 'Simple version range: "1", "^1.2.0", "~1.4.1".',
})

/** Schema of a hex color (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`). */
export const Color = Type.String({
  pattern: '^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$',
  description: 'Hex color: #rgb, #rgba, #rrggbb or #rrggbbaa.',
})

/** Schema of a 2D vector `[x, y]`. */
export const Vec2 = Type.Tuple([Type.Number(), Type.Number()], { description: '[x, y]' })
/** Schema of a 3D vector `[x, y, z]`. */
export const Vec3 = Type.Tuple([Type.Number(), Type.Number(), Type.Number()], { description: '[x, y, z]' })

/** User-facing text: a plain string or translations keyed by BCP 47 language tag. */
export const LocalizedText = Type.Union(
  [
    Type.String({ minLength: 1, maxLength: 200 }),
    Type.Record(Type.String({ pattern: '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$' }), Type.String({ minLength: 1, maxLength: 200 }), {
      minProperties: 1,
    }),
  ],
  {
    description: 'Text, or translations: { "en": "Color", "fr": "Couleur" }.',
    'x-hint': 'Use a string, or an object { "en": "…", "fr": "…" }.',
  },
)

/** SPDX license identifier (e.g. "CC0-1.0", "MIT", "CC-BY-4.0") or simple expression. */
export const Spdx = Type.String({
  pattern: '^[A-Za-z0-9.+-]+( (AND|OR|WITH) [A-Za-z0-9.+-]+)*$',
  description: 'SPDX license identifier, e.g. "CC0-1.0", "MIT", "CC-BY-4.0".',
})

/**
 * Asset reference: a name declared in `assets`, an `assets/…` path inside the package,
 * or an engine resource `builtin:…`. Never a remote URL.
 */
export const AssetRef = Type.String({
  pattern: '^(builtin:[a-z0-9][a-z0-9/_-]*|assets/(?!.*\\.\\.)[A-Za-z0-9._/-]+|[A-Za-z][A-Za-z0-9_-]{0,63})$',
  description: 'Asset name declared in "assets", "assets/…" path inside the package, or "builtin:…" resource. Remote URLs are forbidden.',
  'x-ref': 'asset',
  'x-hint': 'Declare the file in "assets" and reference it by name, e.g. "hat". http(s) URLs are forbidden.',
})

/** Pick one asset among several, stable per face or random. */
export const AssetPick = Type.Object(
  {
    pick: Type.Array(AssetRef, { minItems: 1, maxItems: 64 }),
    by: Type.Optional(Type.Union([Type.Literal('face'), Type.Literal('random')], { default: 'face' })),
  },
  { additionalProperties: false, description: 'Picks one asset from the list for each face: by its stable id ("face") or at random ("random"), and keeps it while the face is tracked.' },
)

/** An identifier (`Id`). */
export type TId = Static<typeof Id>
/** A hex color (`Color`). */
export type TColor = Static<typeof Color>
/** A 2D vector (`Vec2`). */
export type TVec2 = Static<typeof Vec2>
/** A 3D vector (`Vec3`). */
export type TVec3 = Static<typeof Vec3>
/** A text, or texts by language (`LocalizedText`). */
export type TLocalizedText = Static<typeof LocalizedText>
/** A reference to an asset (`AssetRef`). */
export type TAssetRef = Static<typeof AssetRef>
/** A choice of assets (`AssetPick`). */
export type TAssetPick = Static<typeof AssetPick>
