import { defineConfig } from 'vite'

// What a Vite host needs for `@ouaf/core` (docs/embedding.md). The engine's files are copied into public/ouaf/ by
// scripts/copy-engine-files.ts: Vite serves them as they are.
export default defineConfig({
  // Relative URLs in the build: dist/ can be served from any path.
  base: './',
  // The face tracker's worker is an ES module worker that loads parts of itself lazily, which the default `iife`
  // format of worker bundles cannot do.
  worker: { format: 'es' },
  // Imported only by that worker, so found only once it starts: pre-bundled at start, else the dev server reloads the
  // page then.
  optimizeDeps: { include: ['@litertjs/core'] },
})
