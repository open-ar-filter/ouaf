import{$ as e,$t as t,A as n,At as r,Ct as i,D as a,Dt as o,E as s,Et as c,H as l,M as u,Mt as d,O as f,St as p,Tt as m,U as h,Un as ee,W as g,an as _,at as v,c as te,ct as ne,et as re,f as ie,ft as y,ht as b,i as x,in as S,it as C,j as w,jt as T,k as E,kt as D,n as O,nn as k,nt as A,o as j,on as M,ot as N,p as P,r as F,rn as I,rt as L,s as R,st as z,tn as B,un as V,v as H,y as U,yt as W}from"./pass-aYQhCRBV.js";var G=2,K=`
uniform vec4 uVideoToClip;
vec4 videoToClip(vec2 uv) {
  return vec4(uVideoToClip.x * uv.x + uVideoToClip.y, uVideoToClip.z * uv.y + uVideoToClip.w, 0.0, 1.0);
}
`,q=`
precision highp float;
in vec2 position; // video-space corner of the frame
out vec2 vUv;
${K}
void main() {
  vUv = position; // the texture is uploaded without flipY: t = 0 is the top row, like v
  gl_Position = videoToClip(position);
}
`,J=`
precision highp float;
uniform sampler2D uMap;
in vec2 vUv;
out vec4 fragColor;
void main() {
  fragColor = vec4(texture(uMap, vUv).rgb, 1.0);
}
`,Y=`
precision highp float;
in vec3 position; // landmark as returned by the tracker: u, v (video space), z (unused)
uniform float uPointSize;
flat out int vFace;
${K}
void main() {
  vFace = gl_VertexID / 478; // faces are stored back to back, 478 points each
  gl_Position = videoToClip(position.xy);
  gl_PointSize = uPointSize;
}
`,ae=`
precision mediump float;
flat in int vFace;
out vec4 fragColor;
const vec3 PALETTE[4] = vec3[4](vec3(0.0, 1.0, 0.8), vec3(1.0, 0.2, 0.8), vec3(1.0, 0.85, 0.0), vec3(0.4, 0.6, 1.0));
void main() {
  vec2 c = gl_PointCoord - 0.5;
  if (dot(c, c) > 0.25) discard; // round points
  fragColor = vec4(PALETTE[vFace % 4], 1.0);
}
`,X=class{canvas;video;maxFaces;#e;#t=new c;#n=new ne;#r;#i;#a;#o;#s;#c=E();#l={value:new r};#u={value:1};#d;#f;#p={width:0,height:0};#m={width:0,height:0};#h=0;#g=0;#_;#v;#y;#b;#x=!1;constructor(e){let{video:t,maxFaces:n}=e;if(!Number.isInteger(n)||n<1)throw RangeError(`maxFaces must be a positive integer, got ${n}`);if(this.video=t,this.maxFaces=n,this.#v=e.mirrored,this.#_=e.fit??`cover`,this.#f=e.scale??1,!(this.#f>0))throw RangeError(`scale must be positive, got ${this.#f}`);this.#d=Z(e.width,e.height),this.#y=e.landmarkSize,this.#b=!e.canvas,this.canvas=e.canvas??document.createElement(`canvas`),this.#e=new v({canvas:this.canvas,antialias:!1,alpha:!1,stencil:!1}),this.#e.setPixelRatio(1),this.#e.setClearColor(0,1),this.#t.matrixWorldAutoUpdate=!1,this.#r=new T(t),this.#r.colorSpace=m,this.#r.flipY=!1;let r=new z;r.setAttribute(`position`,new N(new Float32Array([0,0,1,0,0,1,1,1]),2)),r.setIndex([0,2,1,2,3,1]),this.#i=new W(r,new i({glslVersion:b,vertexShader:q,fragmentShader:J,uniforms:{uVideoToClip:this.#l,uMap:{value:this.#r}},side:2,depthTest:!1,depthWrite:!1})),this.#i.renderOrder=0,this.#o=new Float32Array(n*V),this.#s=new N(this.#o,3),this.#s.setUsage(y);let a=new z;a.setAttribute(`position`,this.#s),a.setDrawRange(0,0),this.#a=new p(a,new i({glslVersion:b,vertexShader:Y,fragmentShader:ae,uniforms:{uVideoToClip:this.#l,uPointSize:this.#u},depthTest:!1,depthWrite:!1})),this.#a.renderOrder=1,this.#a.visible=e.debugLandmarks??!1;for(let e of[this.#i,this.#a])e.frustumCulled=!1,e.geometry.boundingSphere=new o(new D(.5,.5,0),1),e.matrixAutoUpdate=!1,this.#t.add(e);this.#h=t.videoWidth,this.#g=t.videoHeight,this.#S()}get width(){return this.#p.width}get height(){return this.#p.height}get mirrored(){return this.#v}set mirrored(e){this.#v=e,this.#S()}get fit(){return this.#_}set fit(e){this.#_=e,this.#S()}get debugLandmarks(){return this.#a.visible}set debugLandmarks(e){this.#a.visible=e}get disposed(){return this.#x}setResolution(e,t,n){if(n!==void 0){if(!(n>0))throw RangeError(`scale must be positive, got ${n}`);this.#f=n}this.#d=Z(e,t),this.#S()}render(e){if(this.#x)return;let t=this.video,n=t.videoWidth,r=t.videoHeight;(n!==this.#h||r!==this.#g)&&(this.#h=n,this.#g=r,this.#S());let i=n>0&&r>0&&t.readyState>=G;this.#i.visible=i,i&&(this.#r.needsUpdate=!0);let a=this.#a.visible?Math.max(0,Math.min(e.count,this.maxFaces)):0;if(a>0){let t=e.landmarks,n=this.#o,r=a*V;for(let e=0;e<r;e++)n[e]=t[e];this.#s.needsUpdate=!0}this.#a.geometry.setDrawRange(0,a*478),this.#e.render(this.#t,this.#n)}dispose(){this.#x||(this.#x=!0,this.#r.dispose(),this.#i.geometry.dispose(),this.#i.material.dispose(),this.#a.geometry.dispose(),this.#a.material.dispose(),this.#e.dispose(),this.#b&&this.#e.forceContextLoss())}#S(){let e=n(this.#h,this.#g,this.#d,this.#f,this.#m);(e.width!==this.#p.width||e.height!==this.#p.height)&&(this.#p.width=e.width,this.#p.height=e.height,this.#e.setSize(e.width,e.height,!1));let t=f(this.#h,this.#g,this.#p.width,this.#p.height,this.#_,this.#v,this.#c);this.#l.value.set(t.ax,t.bx,t.ay,t.by),this.#u.value=this.#y??se(this.#p.width,this.#p.height)}};function oe(e){return new X(e)}function se(e,t){return Math.max(2,Math.round(Math.min(e,t)/180))}function Z(e,t){if(e!==void 0||t!==void 0){if(e===void 0||t===void 0)throw RangeError(`Set both width and height, or neither.`);if(!(e>=1&&t>=1))throw RangeError(`Invalid render resolution ${e}×${t}`);return{width:e,height:t}}}var ce={blendshapes:.15,extraFaces:.2,resolution:.25};function Q(e,t,n){if(!(e.ms>0))return 0;let r={...ce,...e.shares},i=1;return t.blendshapes||(i-=r.blendshapes),n>1&&t.maxFaces<n&&(i-=r.extraFaces),t.analysisScale<1&&(i-=r.resolution),e.ms*Math.max(0,i)}function le(e,t){return{id:e.id,...e.cost?{cost:e.cost}:{},async create(n,r){let i=await e.create(n,r),a=n.maxFaces,o={...n};return{get description(){return t.ms>0?`${i.description}, throttled to ${Math.round(Q(t,o,a))} ms`:i.description},track(e,n,r,s,c){let l=performance.now(),u=i.track(e,n,r,s,c),d=Q(t,o,a);return d<=0?u:Promise.resolve(u).then(()=>{let e=l+d-performance.now();return e>0?new Promise(t=>setTimeout(t,e)):void 0})},...i.trackImage?{trackImage:i.trackImage.bind(i)}:{},...i.reset?{reset:i.reset.bind(i)}:{},...i.benchmark?{benchmark:i.benchmark.bind(i)}:{},get backend(){return i.backend},get measuring(){return i.measuring},get eager(){return!(t.ms>0)&&(i.eager??!1)},offer(e,n,r){t.ms>0||i.offer?.(e,n,r)},get timings(){return i.timings},get sheds(){return t.ms>0?void 0:i.sheds},get offMainThread(){return t.ms>0||(i.offMainThread??!1)},configure(e){o={...e},i.configure(e)},dispose:()=>i.dispose()}}}}function $(e,t=ie){return{name:`tracking-throttle`,version:`1.0.0`,setup(n){n.registerTracker(le(t,e))}}}var ue=ee({ANCHOR_DEFAULT_FOLLOW:()=>A,BACKEND_STORE_PREFIX:()=>d,ExpressionEventDetector:()=>F,FrameScheduler:()=>I,GeometrySignals:()=>x,LANDMARK_ANCHOR_NAMES:()=>L,MAIN_THREAD_WEIGHT:()=>h,ParamError:()=>t,Renderer:()=>X,SIGNAL:()=>j,blendshapeSignals:()=>R,cameraToVideo:()=>re,checkParamValue:()=>U,clipToPixelX:()=>s,clipToPixelY:()=>a,computeAnchorMatrix:()=>e,computeVideoToClip:()=>f,copyFaceFrame:()=>S,createFaceTracker:()=>g,createLiteRtFaceTracker:()=>l,createRenderer:()=>oe,createSignals:()=>te,createVideoToClip:()=>E,demuxMp4:()=>B,demuxMp4Audio:()=>k,faceFrameByteLength:()=>_,faceFrameView:()=>M,liveAnchorPosition:()=>C,lutTextureData:()=>H,mediaPipeFaceTracker:()=>P,morphDebug:()=>O,throttlePlugin:()=>$,videoToClipX:()=>w,videoToClipY:()=>u});export{$ as n,X as r,ue as t};