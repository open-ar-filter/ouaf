# @ouaf/spec

The [Ouaf](https://github.com/open-ar-filter/ouaf) v1 filter format as code: the TypeBox schemas and TypeScript types
of `manifest.json`, the validator the engine and `ouaf validate` run, and the published JSON Schema
(`@ouaf/spec/schema.json`). It is the single source of all three: editors and tools that read or write filters use
it to stay in step with the engine.

## Install

Not published yet ([#57](https://github.com/open-ar-filter/ouaf/issues/57)): today the package is used from a
clone of the repository, as a workspace. Once published: `npm install @ouaf/spec`.

## Example

```ts ouaf=snippet
import { readFileSync } from 'node:fs'
import { formatIssues, validateManifest } from '@ouaf/spec'

const result = validateManifest(JSON.parse(readFileSync('my-filter/manifest.json', 'utf8')))
// Each issue has a stable code, a JSON pointer to the element and a hint.
for (const issue of result.errors) console.error(issue.code, issue.path, issue.hint ?? '')
console.log(formatIssues(result, 'my-filter/manifest.json'))
```

`validateManifest` checks the manifest alone; `ouaf validate` (`@ouaf/cli`) checks a whole folder or `.ouaf` package:
files, formats, limits.

## More

- [Format specification](https://github.com/open-ar-filter/ouaf/blob/main/docs/spec/ouaf-v1.md) (draft) and
  [JSON Schema](https://github.com/open-ar-filter/ouaf/blob/main/docs/spec/ouaf-v1.schema.json)
- [Authoring guide](https://github.com/open-ar-filter/ouaf/blob/main/AUTHORING.md): writing filters
- [Embedding guide](https://github.com/open-ar-filter/ouaf/blob/main/docs/embedding.md): running them in a page

Licence: [Apache-2.0](LICENSE).
