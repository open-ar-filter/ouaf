// Script of the face-paint demo, as `ouaf pack` would write it from filter.js: an ES module without imports.
// draw.sparkles paints the 256 × 256 canvas of the layer: a quarter of the UV template (docs/spec/face-uv-template.svg,
// 1024 px), y down. A faceTexture layer paints that canvas on the face, so each sparkle stays on its spot of the skin.

const SIZE = 256
/** Sparkles over the cheekbones and the forehead, in template pixels / 4: x, y, size, twinkle phase. */
const SPARKLES = []
for (let i = 0; i < 28; i++) {
  // A fixed hash rather than f.random(): the same sparkles on every face and every run.
  const h = (n) => {
    const s = Math.sin((i + 1) * n) * 43758.5453
    return s - Math.floor(s)
  }
  const side = i % 2 === 0 ? -1 : 1
  const forehead = i % 7 === 0
  const x = forehead ? 128 + (h(12.9) - 0.5) * 90 : 128 + side * (40 + h(78.2) * 42)
  const y = forehead ? 38 + h(39.4) * 28 : 112 + h(26.7) * 46
  SPARKLES.push([x, y, 3 + h(93.1) * 5, h(51.3) * Math.PI * 2])
}

/** A four-pointed star of radius `r` at (x, y). */
function star(ctx, x, y, r) {
  ctx.beginPath()
  ctx.moveTo(x, y - r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.quadraticCurveTo(x, y, x, y + r)
  ctx.quadraticCurveTo(x, y, x - r, y)
  ctx.quadraticCurveTo(x, y, x, y - r)
  ctx.fill()
}

export default {
  draw: {
    sparkles(ctx, f, frame) {
      for (const [x, y, size, phase] of SPARKLES) {
        const glow = 0.5 + 0.5 * Math.sin(frame.time * 5 + phase)
        if (glow < 0.15) continue
        ctx.globalAlpha = glow
        ctx.fillStyle = '#fff6c9'
        star(ctx, x, y, size * (0.6 + 0.6 * glow))
      }
      ctx.globalAlpha = 1
    },
  },
}
