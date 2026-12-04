# @ouaf/caricature

An official plugin of [Ouaf](https://github.com/open-ar-filter/ouaf): the `caricature` layer type, a face morph that
exaggerates what makes a face recognisable, how it differs from an average face. It learns each person's face from
its frames towards the camera, neutral ones counting far more, from the first one on (a photo is enough), and keeps
it up to date, so that expressions and tracking noise are not exaggerated. The move is drawn by the engine like a `morph` layer's (spec
§6.3): objects on the face follow it.

## Install

Not published yet ([#57](https://github.com/open-ar-filter/ouaf/issues/57)). Install the plugin on the engine; a
filter uses it with `"requires": { "face": true, "plugins": ["caricature@^1"] }`.

```ts ouaf=snippet
import { createEngine, memorySource } from '@ouaf/core'
import { caricaturePlugin } from '@ouaf/caricature'

const engine = createEngine({ canvas: document.querySelector('canvas')!, assetsBaseUrl: '/ouaf/', plugins: [caricaturePlugin] })
await engine.addFilter(memorySource({
  manifest: {
    ouaf: '1', id: 'caricature', name: 'Caricature', version: '1.0.0', license: 'CC0-1.0',
    requires: { face: true, plugins: ['caricature@^1'] },
    layers: [{ type: 'caricature', amount: 1 }],
  },
}))
```

See also the [authoring guide](https://github.com/open-ar-filter/ouaf/blob/main/AUTHORING.md) (section 5, `morph`),
the [embedding guide](https://github.com/open-ar-filter/ouaf/blob/main/docs/embedding.md#4-filters) and the
[format specification](https://github.com/open-ar-filter/ouaf/blob/main/docs/spec/ouaf-v1.md) (§14, face morphs).

## The layer

| Property | Default | |
|---|---|---|
| `amount` | `1` | how much of the face's difference from the average face is added (-1 to 2): 1 doubles it, 0 leaves the face as it is, -1 gives the average face; bindable |
| `faces`, `visible`, `opacity`, `id` | | as on every layer; `opacity` fades the move |

The face's own shape is a running mean of how its tracked mesh differs from the neutral face, per face, over media
time (`MEAN_SECONDS`, 2 s), each frame weighted by how neutral the face is: from 1 for a neutral face to 0.05 for a
strong expression (a blendshape at 0.6 or more, gaze aside), and 0 for a head turned more than 45°. The first frames
count fully, so the caricature applies from the first frame that taught something; a face only seen turned away is
left as it is. The move fades out from the features (eyes, nose, mouth: all of it) to the outline of the face (none),
which the tracker guesses more than it sees and whose move would stretch the hair and the background. On a file source the result depends on the frames only; the engine resets the plugin when the media
time jumps back (a seek, a loop).

`@ouaf/caricature/vocabulary` exports the layer's schema alone (no engine), for tools that validate filters.

Licence: [Apache-2.0](LICENSE).
