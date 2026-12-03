import { CameraError, CameraSource, createEngine } from '@ouaf/core'

const canvas = document.querySelector<HTMLCanvasElement>('#view')!
const start = document.querySelector<HTMLButtonElement>('#start')!
const status = document.querySelector<HTMLOutputElement>('#status')!

// `ouaf/` holds the files of scripts/copy-engine-files.ts; relative URLs resolve against the page.
const engine = createEngine({ canvas, assetsBaseUrl: 'ouaf/' })
engine.on('stats', (s) => (status.value = `${Math.round(s.fps)} fps, face tracking ${Math.round(s.trackingHz)} Hz`))
engine.on('warning', (w) => console.warn(`[ouaf] ${w.code}: ${w.message}`))
engine.on('error', (e) => (status.value = e.message))

let camera: CameraSource | undefined

// The camera opens on a user gesture (iOS asks for one).
start.addEventListener('click', async () => {
  start.disabled = true
  try {
    camera ??= await CameraSource.open({ facingMode: 'user' })
    await engine.setSource(camera)
    // Built by `ouaf pack` from filters/glasses (package.json, `copy-files`).
    await engine.addFilter('filters/glasses.ouaf')
  } catch (error) {
    status.value = error instanceof CameraError ? `Camera: ${error.code}` : String(error)
    start.disabled = false
  }
})
