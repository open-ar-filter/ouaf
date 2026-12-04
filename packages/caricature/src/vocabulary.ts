/**
 * The vocabulary of the caricature plugin (spec §14): the `caricature` layer type and its schema. A module of its own,
 * without the engine, so that tools (`ouaf validate`) can check filters that use it.
 */
import { Bindable, FacesSelector, LayerBase, type SpecContribution } from '@ouaf/spec'
import { Type } from 'typebox'

/** Name of the plugin, as filters list it in `requires.plugins` (`caricature@^1`). */
export const PLUGIN_NAME = 'caricature'

/** Version of the plugin's vocabulary and behaviour (semver), checked against the filters' ranges. */
export const PLUGIN_VERSION = '1.0.0'

/** Schema of the `caricature` layer: a face morph that exaggerates the person's own face shape. */
export const CaricatureLayer = Type.Object(
  {
    type: Type.Literal('caricature'),
    ...LayerBase,
    amount: Type.Optional(
      Bindable(
        Type.Number({
          minimum: -1,
          maximum: 2,
          default: 1,
          description:
            'How much the face\'s difference from the average face is added: 1 doubles it, 0 leaves the face as it is, -1 gives the average face.',
        }),
      ),
    ),
    faces: Type.Optional(FacesSelector),
  },
  {
    additionalProperties: false,
    description:
      'Caricature (face morph): exaggerates how the face differs from the average face, learned from the frames where the face is neutral.',
  },
)

/** What the plugin adds to the format. */
export const CARICATURE_VOCABULARY: Omit<SpecContribution, 'plugin' | 'version'> = {
  layers: [{ type: 'caricature', schema: CaricatureLayer, stage: 'warp', since: '1.0', anchored: false, face: true }],
}

/** The vocabulary as a registry takes it (`extendRegistry(reg, CARICATURE_CONTRIBUTION, { official: true })`). */
export const CARICATURE_CONTRIBUTION: SpecContribution = { plugin: PLUGIN_NAME, version: PLUGIN_VERSION, ...CARICATURE_VOCABULARY }
