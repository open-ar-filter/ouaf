import pkg from '../package.json' with { type: 'json' }

/** Version of the `@ouaf/core` package, read from its `package.json`. Not the format level: see `ENGINE_VERSION`. */
export const VERSION: string = pkg.version
