import { defineFilter } from '@ouaf/spec'

// "Ouaf" (#263): a plush pup. The face becomes a dog's in 3D: a snout and a rounder head (morphs, so the shape holds
// when the head turns), painted fur that follows the expressions (a face texture drawn on the UV template), and floppy
// ears behind which the head hides. Three moments: it barks when the mouth opens wide (a tongue that follows the jaw,
// an "Ouaf !" bubble), makes puppy eyes when the eyebrows go up (bigger eyes, the ears up), and shakes itself dry
// when the head says no (droplets, the ears flapping). The assets are made by `filters/make-demo-assets.ts`.

// Where the ears are attached, in the frame of the `head` anchor: the origin of each ear model (its root), so that a
// rotation turns the ear around it. Kept in step with EAR_ROOT in make-demo-assets.ts.
const EAR_ROOT = [0.68, 1.25, 0.4] as const
const EARS = ['ear-right', 'ear-left'] as const
/** Rotation of an ear about its root, degrees: positive lifts the ear outwards (mirrored for the left one). */
const earTurn = (ear: (typeof EARS)[number], degrees: number): [number, number, number] => [0, 0, ear === 'ear-right' ? degrees : -degrees]

// The bark: the bubble and its text, above the head on its right, facing the screen.
const BUBBLE_AT = [1.35, 1.55, 0.4] as const
const BARK_MS = 1300
// The puppy eyes: how long the ears stay up.
const PERK_MS = 1400
// The shake: how long the droplets fly, and the canvas they are drawn on (square, centred on the head).
const SHAKE_MS = 1200
const DROPS = 70
const CANVAS = 512
const CANVAS_UNITS = 6
/** The ears' swing after a shake: flaps outwards that die down, degrees. */
const FLAPS = [0, 48, 6, 36, 2, 22, 0, 10, 0]

interface Drop {
  x: number
  y: number
  vx: number
  vy: number
  size: number
  life: number
}

export default defineFilter({
  id: 'dog',
  name: { en: 'Ouaf the pup', fr: 'Ouaf le chiot' },
  description: {
    en: 'A plush pup in 3D on your face. Open your mouth wide to bark, raise your eyebrows for puppy eyes, shake your head to dry off.',
    fr: 'Un chiot en peluche en 3D sur votre visage. Ouvrez grand la bouche pour aboyer, levez les sourcils pour faire les yeux doux, secouez la tête pour vous sécher.',
  },
  version: '1.0.0',
  author: 'Ouaf contributors',
  license: 'CC0-1.0',
  tags: ['dog', 'animal', 'morph'],
  requires: { face: true },
  assets: {
    fur: 'assets/fur.webp',
    'fur-head': 'assets/fur-head.webp',
    'ear-right': 'assets/ear-right.glb',
    'ear-left': 'assets/ear-left.glb',
    tongue: 'assets/tongue.glb',
    bubble: 'assets/bubble.svg',
    round: 'builtin:font/rounded-bold',
  },
  // A deliberate wide-open mouth barks; talking does not (it opens the jaw up to about 0.35).
  events: { mouthOpen: { threshold: 0.5, minDurationMs: 120 } },
  layers: [
    // The fur, on the face (before the morphs: the snout carries the nose and the muzzle) and on the rest of the head.
    { id: 'fur', type: 'faceTexture', src: 'fur', head: 'fur-head' },
    // The snout: the nose and the mouth pushed forward, wider.
    { id: 'snout', type: 'morph', anchor: 'noseTip', center: [0, -0.3, 0], radius: 1.1, offset: [0, -0.05, 0.55], scale: [1.3, 1, 1] },
    // A rounder head.
    { id: 'head', type: 'morph', anchor: 'forehead', radius: 1.8, scale: [1.12, 1.1, 1.05] },
    // Puppy eyes: bigger eyes as the eyebrows go up (a binding: no script, every frame).
    {
      id: 'eyes',
      type: 'morph',
      anchor: ['leftEye', 'rightEye'],
      radius: 0.45,
      scale: 1.3,
      opacity: { bind: 'face.blendshapes.browInnerUp', range: [0.25, 0.6], to: [0, 1], default: 0 },
    },
    { id: 'ear-right', type: 'model', src: 'ear-right', anchor: 'head', offset: [...EAR_ROOT], occlusion: 'head' },
    { id: 'ear-left', type: 'model', src: 'ear-left', anchor: 'head', offset: [-EAR_ROOT[0], EAR_ROOT[1], EAR_ROOT[2]], occlusion: 'head' },
    // The tongue comes out with the jaw: its size follows `jawOpen` (hidden with the mouth closed).
    {
      id: 'tongue',
      type: 'model',
      src: 'tongue',
      anchor: 'mouth',
      offset: [0, 0, -0.08],
      scale: { bind: 'face.blendshapes.jawOpen', range: [0.2, 0.55], to: [0.01, 1], default: 0.01 },
    },
    { id: 'bubble', type: 'sticker', src: 'bubble', anchor: 'forehead', offset: [...BUBBLE_AT], size: 1.1, orient: 'screen', visible: false },
    {
      id: 'bark',
      type: 'text',
      text: 'Ouaf !',
      font: 'round',
      size: 0.34,
      color: '#6B3A1E',
      anchor: 'forehead',
      offset: [BUBBLE_AT[0] + 0.04, BUBBLE_AT[1] + 0.13, BUBBLE_AT[2] + 0.02],
      orient: 'screen',
      visible: false,
    },
    // The droplets of the shake, drawn by the script while they fly.
    { id: 'drops', type: 'canvas', width: CANVAS, height: CANVAS, fps: 0, anchor: 'head', size: CANVAS_UNITS, orient: 'screen', visible: false },
  ],
  // The script only needs face ids (events carry the face) and the time: no tracking data is sent to it.
  script: { uses: [] },
  state: { bark: {} as Record<string, number>, perk: {} as Record<string, number>, drops: [] as Drop[], start: -1, shaking: false },
  on: {
    // Moment 1, the bark: the bubble pops up, then fades out (a new bark restarts it).
    mouthOpen(f, { face }) {
      const n = (f.state.bark[face] ?? 0) + 1
      f.state.bark[face] = n
      for (const id of ['bubble', 'bark'] as const) {
        const layer = f.layer(id, face)
        layer.set({ visible: true, opacity: 1 })
        layer.animate({ scale: { keyframes: [0.2, 1.15, 1] } }, { duration: 320, easing: 'outQuad' })
      }
      f.after(BARK_MS, (f) => {
        if (f.state.bark[face] !== n) return
        for (const id of ['bubble', 'bark'] as const) f.layer(id, face).animate({ opacity: 0 }, { duration: 300 })
        f.after(320, (f) => {
          if (f.state.bark[face] !== n) return
          for (const id of ['bubble', 'bark'] as const) f.layer(id, face).set({ visible: null, opacity: null })
        })
      })
    },
    // Moment 2, puppy eyes: the eyes follow the eyebrows (a binding, above); the ears perk up for a moment.
    eyebrowRaise(f, { face }) {
      const n = (f.state.perk[face] ?? 0) + 1
      f.state.perk[face] = n
      for (const ear of EARS) f.layer(ear, face).animate({ rotation: earTurn(ear, 40) }, { duration: 280, easing: 'outBack' })
      f.after(PERK_MS, (f) => {
        if (f.state.perk[face] !== n) return
        for (const ear of EARS) f.layer(ear, face).animate({ rotation: earTurn(ear, 0) }, { duration: 500 })
      })
    },
    // Moment 3, the wet-dog shake: droplets fly off the sides of the head, the ears flap.
    shake(f, { face }) {
      f.state.perk[face] = (f.state.perk[face] ?? 0) + 1 // a shake ends a perk
      for (const ear of EARS) {
        f.layer(ear, face).animate({ rotation: { keyframes: FLAPS.map((d) => earTurn(ear, d)) } }, { duration: SHAKE_MS, easing: 'linear' })
      }
      const drops: Drop[] = []
      for (let i = 0; i < DROPS; i++) {
        // From the sides of the head (an ellipse of the average head, face units), flung round it and outwards.
        const side = i % 2 === 0 ? 1 : -1
        const a = (f.random() - 0.5) * 2.2
        const spin = (f.random() < 0.5 ? 1 : -1) * (1.5 + f.random() * 2.5)
        drops.push({
          x: side * 1.2 * Math.cos(a),
          y: 1.5 * Math.sin(a) + 0.2,
          vx: side * (2 + f.random() * 3),
          vy: spin * Math.cos(a) + 1 + f.random() * 2,
          size: 0.05 + f.random() * 0.07,
          life: 0.6 + f.random() * 0.6,
        })
      }
      f.state.drops = drops
      f.state.start = -1
      if (!f.state.shaking) {
        f.state.shaking = true
        f.layer('drops').set({ visible: true })
        const ticker = f.every(33, (f) => f.layer('drops').invalidate())
        const check = f.every(100, (f) => {
          if (f.state.shaking) return
          ticker.cancel()
          check.cancel()
          f.layer('drops').set({ visible: null })
        })
      }
    },
  },
  draw: {
    drops(ctx, f, frame) {
      if (!f.state.shaking) return
      if (f.state.start < 0) f.state.start = frame.time
      const t = frame.time - f.state.start
      if (t * 1000 >= SHAKE_MS) {
        f.state.shaking = false
        return
      }
      // Face units to canvas pixels, from the centre of the head, y up.
      const px = CANVAS / CANVAS_UNITS
      for (const d of f.state.drops) {
        if (t > d.life) continue
        const x = d.x + d.vx * t
        const y = d.y + d.vy * t - 4.5 * t * t
        const vy = d.vy - 9 * t
        const r = d.size * px
        ctx.save()
        ctx.globalAlpha = Math.min(1, (d.life - t) / 0.25)
        ctx.translate(CANVAS / 2 + x * px, CANVAS / 2 - y * px)
        // A drop stretched along its flight.
        ctx.rotate(Math.atan2(-vy, d.vx))
        ctx.scale(1 + Math.min(1.2, Math.hypot(d.vx, vy) * 0.12), 1)
        ctx.beginPath()
        ctx.arc(0, 0, r, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(160, 210, 255, 0.85)'
        ctx.fill()
        ctx.lineWidth = Math.max(1, r * 0.18)
        ctx.strokeStyle = 'rgba(60, 120, 190, 0.7)'
        ctx.stroke()
        ctx.beginPath()
        ctx.arc(-r * 0.3, -r * 0.3, r * 0.28, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)'
        ctx.fill()
        ctx.restore()
      }
    },
  },
})
