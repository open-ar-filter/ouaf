/** Shaders shared by the face and head passes of the `faceTexture` layer. */

/** The depth-only pass draws the meshes this much deeper (polygon offset), so the textured pass passes `LessEqual`. */
export const DEPTH_PUSH = 1

export const DEPTH_VERTEX = /* glsl */ `
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
in vec3 position;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

export const DEPTH_FRAGMENT = /* glsl */ `
precision highp float;
out vec4 fragColor;
void main() {
  fragColor = vec4(0.0);
}
`

export const COPY_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uInput;
in vec2 vUv;
out vec4 fragColor;
void main() {
  fragColor = texture(uInput, vUv);
}
`
