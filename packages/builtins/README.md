# @ouaf/builtins

The built-in resources of the [Ouaf](https://github.com/open-ar-filter/ouaf) engine, which filters use without
shipping them: six fonts (`builtin:font/sans`, `font/serif`, `font/handwritten`…) and five colour LUTs
(`builtin:lut/vintage`, `lut/noir`…), with the resolver that maps a `builtin:` reference to its URL.

## Install

Not published yet ([#57](https://github.com/open-ar-filter/ouaf/issues/57)). `@ouaf/core` depends on it: a page that
embeds the engine does not import it, but serves its `assets/fonts/` and `assets/luts/` folders under
`<assetsBaseUrl>builtins/`, where the engine fetches a resource the first time a filter uses it (see the
[embedding guide](https://github.com/open-ar-filter/ouaf/blob/main/docs/embedding.md#2-the-files-to-serve)).

## Example

```ts ouaf=snippet
import { BUILTIN_ASSETS, resolveBuiltin } from '@ouaf/builtins'

// The base is where the page serves this package's assets/ folder.
console.log(resolveBuiltin('builtin:font/sans', 'https://example.com/ouaf/builtins/').href)
// → https://example.com/ouaf/builtins/fonts/sans.woff2
console.log(Object.keys(BUILTIN_ASSETS))
```

## Licences

The code is under Apache-2.0 ([`LICENSE`](LICENSE)); the fonts under the SIL Open Font License 1.1 and the LUTs under
CC0: see [`assets/CREDITS.md`](assets/CREDITS.md).
