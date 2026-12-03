// Script of the face-texture-canvas fixture (#41), as `ouaf pack` would write it: an ES module without imports.

export default {
  draw: {
    // The top half of the UV template green (forehead, eyes), the bottom half blue (mouth, chin); y down.
    paint(ctx) {
      ctx.fillStyle = '#00ff00'
      ctx.fillRect(0, 0, 64, 32)
      ctx.fillStyle = '#0000ff'
      ctx.fillRect(0, 32, 64, 32)
    },
  },
}
