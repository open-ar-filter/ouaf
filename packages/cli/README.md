# @ouaf/cli

`ouaf`, the command-line tool of [Ouaf](https://github.com/open-ar-filter/ouaf) filters, for people and AI agents
that write them:

| Command | What it does |
|---|---|
| `ouaf validate <folder\|file.ouaf> [--json]` | Checks a filter: manifest, files, formats, limits, shaders; each problem with a JSON pointer, a stable code and a fix |
| `ouaf pack <folder> [-o out.ouaf]` | Builds a `.ouaf` package from `filter.ts` / `filter.js` or `manifest.json`, and `assets/` |
| `ouaf preview <filter>... [--json]` | Renders filters on reference faces in headless Chromium: one screenshot per reference, perf stats |
| `ouaf pack-alpha <video\|png-folder> -o out.mp4` | Converts a video with transparency into a packed-alpha MP4 (needs [ffmpeg](https://ffmpeg.org)) |

Exit codes: 0 success, 1 the filter has problems, 2 usage error. `ouaf <command> --help` details each one.

## Install

Node.js 24 or later. Not published yet ([#57](https://github.com/open-ar-filter/ouaf/issues/57)): today the
command runs from a clone of the repository, after `npm ci`, as `npx ouaf`. Once published: `npm install --save-dev
@ouaf/cli`.

`ouaf preview` and the shader compilation of `ouaf validate` need Playwright's Chromium (`npx playwright install
chromium`); `ouaf preview` also needs the face models, which `npm run fetch-models` downloads in a clone (#57 will
change how the published command gets them).

## Example

```sh
npx ouaf validate filters/glasses        # filters/glasses: valid.
npx ouaf pack filters/glasses -o glasses.ouaf
npx ouaf preview glasses.ouaf --ref talk # ouaf-preview/talk.png
```

The package is also a library (`validatePath`, `packFolder`, `previewFilters`, `run`…), listed in
[`src/index.ts`](src/index.ts).

## More

- [Authoring guide](https://github.com/open-ar-filter/ouaf/blob/main/AUTHORING.md): writing filters; its section 17
  is the create → validate → preview loop for agents
- [Embedding guide](https://github.com/open-ar-filter/ouaf/blob/main/docs/embedding.md): running filters in a page
- [Security](https://github.com/open-ar-filter/ouaf/blob/main/SECURITY.md#the-tools-a-filters-source-runs-on-your-machine):
  `pack` and `preview` run a filter's `filter.ts` on your machine

Licence: [Apache-2.0](LICENSE).
