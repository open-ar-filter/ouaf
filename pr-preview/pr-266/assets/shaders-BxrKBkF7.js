import{a as e,n as t,r as n,t as r}from"./vision_bundle-DU67uSiF.js";var i=`../mediapipe/wasm`,a=`../models/selfie_segmenter.tflite`,o=`../models/face_landmarker.task`;async function s(e){let t=new URL(e,document.baseURI).href,n=await fetch(t);if(!n.ok||n.headers.get(`content-type`)?.includes(`text/html`))throw Error(`Could not download ${t} (HTTP ${n.status}) — run \`npm run fetch-models\``);return new Uint8Array(await n.arrayBuffer())}var c;function l(){return c??=n.forVisionTasks(new URL(i,document.baseURI).href)}function u(e){for(let t of Object.values(e))if(t&&typeof t==`object`&&typeof t.setAutoResizeCanvas==`function`)return t.setAutoResizeCanvas(!1),!0;return!1}async function d(t){let[n,i]=await Promise.all([l(),s(a)]);t.probe.watchMasks(e);let o=await r.createFromOptions(n,{baseOptions:{modelAssetBuffer:i,delegate:t.delegate},runningMode:`VIDEO`,outputConfidenceMasks:!0,outputCategoryMask:!1,...t.canvas?{canvas:t.canvas}:{}}),c=t.canvas?u(o):!1,d=-1/0;return{task:o,delegate:t.delegate,autoResizeDisabled:c,segment(e,t,n){let r=t>d?t:d+1;d=r,o.segmentForVideo(e,r,e=>{let t=e.confidenceMasks?.[0];t&&n(t)})},close(){o.close()}}}async function f(e){let[n,r]=await Promise.all([l(),s(o)]),i=await t.createFromOptions(n,{baseOptions:{modelAssetBuffer:r,delegate:`GPU`},runningMode:`VIDEO`,numFaces:1,outputFaceBlendshapes:!0,outputFacialTransformationMatrixes:!0,...e?{canvas:e}:{}}),a=e?u(i):!1,c=-1/0;return{autoResizeDisabled:a,detect(e,t){let n=t>c?t:c+1;return c=n,i.detectForVideo(e,n).faceLandmarks.length},close(){i.close()}}}var p=2.39996323,m=.02,h=.35,g=[.45,.6,1],_=[1,.2,.6],v=`
precision highp float;
in vec2 position; // video-space corner of the frame
uniform vec4 uVideoToClip;
out vec2 vUv;
void main() {
  vUv = position; // textures are uploaded without flipY: t = 0 is the top row, like v
  gl_Position = vec4(uVideoToClip.x * position.x + uVideoToClip.y, uVideoToClip.z * position.y + uVideoToClip.w, 0.0, 1.0);
}
`,y=e=>e.toFixed(6),b=e=>`vec3(${e.map(y).join(`, `)})`,x=`
precision highp float;
uniform sampler2D uMap;
uniform sampler2D uMask;
uniform vec2 uBlurRadius;
uniform float uMaskFlipY;
uniform int uMode;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec3 c = texture(uMap, vUv).rgb;
  float m = clamp(texture(uMask, vec2(vUv.x, mix(vUv.y, 1.0 - vUv.y, uMaskFlipY))).r, 0.0, 1.0);
  if (uMode == 2) {
    fragColor = vec4(mix(c * 0.3, ${b(_)}, m * 0.8), 1.0);
    return;
  }
  vec3 b = c;
  if (uMode == 0) {
    vec3 acc = c;
    for (int i = 1; i < 16; i++) {
      float r = sqrt(float(i) / ${y(15)});
      float a = float(i) * ${y(p)};
      acc += texture(uMap, vUv + uBlurRadius * r * vec2(cos(a), sin(a))).rgb;
    }
    b = acc / ${y(16)};
  }
  float l = dot(b, vec3(0.2126, 0.7152, 0.0722));
  vec3 bg = mix(vec3(l), b, ${y(h)}) * ${b(g)};
  fragColor = vec4(mix(bg, c, m), 1.0);
}
`;export{p as a,f as c,x as i,d as l,g as n,_ as o,m as r,v as s,h as t};