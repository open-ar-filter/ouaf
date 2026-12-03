# Security

Ouaf runs filters written by anyone (third parties, AI agents) on people's faces. A filter must never get data out
of the device, reach the host page, or make it unusable. This page says how to report a hole, what the engine
defends against, and how that is tested.

## Reporting a vulnerability

Please do not open a public issue for a vulnerability. Use GitHub's private vulnerability reporting: the
repository's **Security** tab, then **Report a vulnerability**. If that is not available, open an issue that only
asks for a private contact, without any detail.

Include the filter (folder or `.ouaf` package) or the steps that show the problem, the browser and its version, and
what you expected. We answer within a week and credit you in the fix unless you prefer otherwise.

Ouaf has no release yet: fixes land on `main`.

## Threat model

What a malicious filter may try, and what stops it (normative rules: [spec §15](docs/spec/ouaf-v1.md)):

| Attack | Defense |
|---|---|
| Send data out (face data, frames) | The script runs in a Worker of a `sandbox` iframe with an opaque origin and a CSP that blocks every request (`connect-src 'none'`, `default-src 'none'`); the runtime also removes the network, storage and messaging globals. No remote assets: everything comes from the package. |
| Reach the host page (DOM, cookies, storage) | Opaque origin: none of the page's objects or storage are reachable from the sandbox. |
| Rewrite the runtime's messages (the script shares its Worker) | The host checks every field of every answer, bounds warnings and messages (64 KB, 60 a second), and stops a script whose answer cannot be applied. |
| Freeze the page with a loop | The script runs off the rendering thread; a script that does not answer within 1 s is stopped (spec §12.7). |
| Exhaust memory | Only the script's Worker grows; once it is stopped or crashes, the watchdog stops the script. Oversized messages are dropped. A Worker that reaches V8's heap limit takes down its renderer process, and stopping it takes Chromium about 2 s: only a process of its own saves the page. Desktop Chrome runs the sandbox iframe in its own process. **Known limitation on Chrome Android** ([#181](https://github.com/open-ar-filter/ouaf/issues/181)): there the sandbox shares the host page's process, and a heap bomb crashes the page (about 1.4 GB on a Redmi Note 11S), even after the 1 s watchdog has stopped the script. No data leaves. Serving the sandbox from another site (`EngineOptions.sandboxUrl`, below) does not help there: Chrome Android keeps it in the page's process too (measured on that phone, page and sandbox on loopback names). |
| Stall the GPU with a heavy shader | The engine measures the frames that draw author shaders and disables a filter that keeps the GPU busy over 3 s a frame; a GPU reset (context loss) disables it too (spec §11). **Known limitation on Chrome Android** ([#217](https://github.com/open-ar-filter/ouaf/issues/217)): disabling the filter stops its next draws, not a frame already queued on the GPU. On a Redmi Note 11S (Mali-G57), a frame of a million rounds a pixel is disabled after 6 s but takes minutes to finish, and no frame is drawn for over 2 minutes (the context is not lost, the page answers). Frames of a few seconds are disabled and rendering resumes. |
| Zip bomb, path traversal, links in a package | Declared sizes are bounded before anything is inflated, inflating stops at the declared size, and unsafe paths, links, special and duplicate entries are refused (spec §3). The tools follow the same rules: `ouaf validate` and `ouaf preview` do not read an archive over the size limit, and read no file of a package whose declared sizes are over it. |
| Deceptive UI | Layers are drawn into the canvas: a filter cannot create input fields. |

## The tools: a filter's source runs on your machine

`ouaf pack`, `ouaf preview` on a folder, and the playground's dev server (which packs `filter.ts` folders under
`filters/` in memory) run the filter's `filter.ts` / `filter.js` once in Node, to read its default export: code of the
filter's author, who may not be you (#223). `ouaf validate` does not: it reads a manifest or a package, and runs
nothing of it.

What that run may do ([`packages/cli/src/pack-run.ts`](packages/cli/src/pack-run.ts)):

| | |
|---|---|
| Process | A Node process of its own, started with Node's [permission model](https://nodejs.org/api/permissions.html): it may read its own runner file and nothing else. No file system, child process, worker, native addon, WASI or inspector; on Node 25 and later, no network either (Node 24 has no network permission: the run can open connections there). |
| Environment | Empty: no variable of the shell or the CI (tokens, keys) reaches it. |
| Code | Inside the process, a `node:vm` context without Node APIs; no `eval` or `Function` from strings in any realm (`--disallow-code-generation-from-strings`, which stops the usual escape from `node:vm` through a function of the host). |
| Time and memory | 2 s for the script and its promises, then the process is killed after a few more seconds whatever it does; its heap is bounded (256 MB). |
| Output | Its answer is parsed as untrusted data, then the package is validated as any. |

Node documents its permission model as a seat belt for trusted code, not a guarantee against malicious code: these
layers lower the risk of packing or previewing a filter you did not write, they do not remove it. For filters from
unknown authors (a gallery, submissions checked in CI), run the tools in a disposable container or VM, without
secrets, and prefer `ouaf validate` on the `.ouaf` package, which runs no filter code.

Bundling (`ouaf pack` step 1) runs no filter code, but it reads the files the filter imports and copies them into
`script.js`. So it only bundles the files of the filter folder and npm packages, from a `node_modules` folder of the
filter folder or of one of its parents: an import that resolves elsewhere (`../`, an absolute path, a symbolic link
that points outside, a package linked to another folder) is an error, and nothing is read from it
([#224](https://github.com/open-ar-filter/ouaf/issues/224)).

`ouaf preview` renders the filter, its scripts, shaders and media, in headless Chromium, and `ouaf validate`
compiles its shaders there: the filter's content, untrusted too. Chromium runs in its own sandbox, the OS layer under
the engine's ([#226](https://github.com/open-ar-filter/ouaf/issues/226)), as set by `OUAF_CHROMIUM_SANDBOX`:

| | |
|---|---|
| `auto` (default) | In the sandbox. Where it cannot start, Chromium runs without it and the tool prints a warning on stderr. |
| `require` | In the sandbox, or not at all: `ouaf preview` fails (a setup error, exit 2), `ouaf validate` skips the GLSL compilation and says so in its report. For CI jobs and galleries that check untrusted filters. |
| `off` | Without the sandbox, and without trying it. |

The sandbox starts on macOS and Windows. On Linux it needs unprivileged user namespaces, which Ubuntu 23.10 and later
restrict for applications without an AppArmor profile (`kernel.apparmor_restrict_unprivileged_userns`); Playwright's
headless Chromium has none, and no setuid helper either. There, allow user namespaces (the sysctl set to 0, or an
AppArmor profile for Playwright's Chromium), or run the tools in a container where they work. In Playwright's image,
the sandbox starts under rootless Podman, and under Docker once its default seccomp profile, which blocks user
namespaces, is replaced (Playwright's seccomp profile, or `--security-opt seccomp=unconfined` as this repository's CI
does on its disposable runners): both checked. The screenshots are the same with and without the sandbox (checked
byte for byte).

The playground's dev server (`npm run dev`) listens on every network interface, so that a phone on the same network
can open it: any machine of that network can reach it too. It serves only what the playground needs: the files of
`filters/` and the other served folders that are regular files reached without a symbolic link (a link in a cloned
filter to a file elsewhere is not found), and under Vite's `/@fs/` only the playground, `packages/` and
`node_modules/`, not the rest of the clone. Requests to `/__evil__/` (the malicious filters' sink) are kept within a
bound (the last 1000, URLs cut at 2048 characters) ([#227](https://github.com/open-ar-filter/ouaf/issues/227)). Run it
on a network you trust.

Out of scope: a host that runs untrusted code itself, or loosens the sandbox (for example a CSP that blocks the
sandbox altogether, which only stops scripts from running, see [`docs/privacy.md`](docs/privacy.md)); the browser's
own vulnerabilities; side channels such as timing.

## The sandbox on a site of its own

By default the sandbox is a `srcdoc` iframe. A host can serve the sandbox document itself instead, on another site
than its pages (another registrable domain, e.g. `ouaf-sandbox.example.net` for pages on `example.com`), and pass its
URL:

```ts
import { SANDBOX_HEADERS, sandboxDocument } from '@ouaf/core'
// Server side: answer GET /sandbox.html with sandboxDocument() and the headers of SANDBOX_HEADERS.
const engine = createEngine({ canvas, assetsBaseUrl, sandboxUrl: 'https://ouaf-sandbox.example.net/sandbox.html' })
```

The document only starts the Worker: the runtime and the script still come from the engine, the iframe keeps its
`sandbox` attribute (opaque origin) and the document its CSP, also sent as a header with a `sandbox` directive. It
changes only with `SANDBOX_PROTOCOL`; the engine refuses a copy of another version with an `error` (code `script`).
The page's CSP must allow it in `frame-src`, and no longer needs `script-src 'unsafe-inline'` for the sandbox
([`docs/privacy.md`](docs/privacy.md)). Measured by [`e2e/sandbox.spec.ts`](e2e/sandbox.spec.ts): it starts as fast
as the `srcdoc` sandbox (about 40 ms on Chromium, a few ms more).

A cross-origin isolated page (COOP and COEP, which give the face tracker wasm threads,
[#169](https://github.com/open-ar-filter/ouaf/issues/169)) frames a document from another site only if it sends COEP
and CORP: `SANDBOX_HEADERS` includes both. On Chromium the sandbox does not become isolated with the page, `srcdoc`
or hosted: its origin is opaque. Firefox isolates it with the page, so the script runtime removes `SharedArrayBuffer`,
`Atomics` and `WebAssembly` (a shared `WebAssembly.Memory` would give a `SharedArrayBuffer` back) when its Worker is
cross-origin isolated: a filter's script gets no shared memory, hence no high-resolution timer built on it
(`evil-globals` and `evil-network` also run on an isolated page). `performance.now()` keeps the finer precision browsers
give an isolated context.

What it does for memory ([#181](https://github.com/open-ar-filter/ouaf/issues/181)): a browser that isolates the
sandbox's site runs it in a process of its own, so a script that reaches V8's heap limit crashes that process, not the
page. Desktop Chrome already does so for the `srcdoc` sandbox. Chrome Android does not, for either:

| Chrome Android 158, Redmi Note 11S, heap bomb (`evil-memory`) | Sandbox out of process | Page crashed |
|---|---|---|
| `srcdoc` sandbox | no | 2/3 |
| sandbox from another site (`localhost` page, `127.0.0.1` sandbox) | no | 3/3 |
| both, the page sent with `Cross-Origin-Opener-Policy: same-origin` | no | 3/3 each |

Chrome Android isolates only some sites, picked by heuristics; a sandbox on a public domain was not checked and may be
treated differently. On desktop Chromium with that partial isolation (`--disable-site-isolation-trials`), the sandbox
from another site gets its own process only once its origin is isolated (`--isolate-origins`). The playground's
`?sandbox=cross` loads the sandbox from the other loopback name (`localhost` ↔ `127.0.0.1`; on a phone, through
`adb reverse tcp:5173 tcp:5173`).

## Malicious filters suite

[`filters/evil/`](filters/evil/) holds filters that attack the engine, one per attack above, and archives that break
the package rules ([`filters/evil/zip-bombs.ts`](filters/evil/zip-bombs.ts)). [`e2e/evil.spec.ts`](e2e/evil.spec.ts)
runs them on Chromium, Firefox and WebKit, on a host page without its own CSP (the network, globals and heap attacks
also with the sandbox from another site), and checks that every attempt fails,
that no request gets out (in the browser and on the dev server), and that the page keeps rendering. CI fails if any
of them succeeds.

```sh
npx playwright install --with-deps chromium firefox webkit
npm run fetch-models
npm run test:security           # on Linux without a display: xvfb-run -a npm run test:security
```

A new attack that the engine should resist belongs in this suite, with the fix.
