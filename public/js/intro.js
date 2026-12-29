import { h, logo } from './ui.js';

/**
 * The opening: forest green and a little slate blue flow across a clean page,
 * part around the logo, then settle into the backdrop of the sign-in screen.
 * One small fragment shader, drawn at reduced size because it is all soft edges.
 */
const VERT = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
const FRAG = `precision highp float;
uniform vec2 r;uniform float t,p,s;uniform vec3 green,blue,sage;uniform vec2 c;
float n2(vec2 q){q=fract(q*vec2(123.34,456.21));q+=dot(q,q+45.32);return fract(q.x*q.y);}
float vn(vec2 q){vec2 i=floor(q),f=fract(q);f=f*f*f*(f*(f*6.-15.)+10.);
 return mix(mix(n2(i),n2(i+vec2(1,0)),f.x),mix(n2(i+vec2(0,1)),n2(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 q){float v=0.,a=.55;mat2 m=mat2(.8,.6,-.6,.8);for(int i=0;i<4;i++){v+=a*vn(q);q=m*q*1.9+7.3;a*=.45;}return v;}
void main(){
 vec2 uv=(gl_FragCoord.xy-.5*r)/min(r.x,r.y);
 vec2 k=uv-c;float d=length(k);
 float w=1.5*exp(-d*.9)*(1.-.35*p)+.12*t;
 vec2 q=mat2(cos(w),-sin(w),sin(w),cos(w))*k;
 vec2 z=vec2(fbm(q*1.15+vec2(0.,t*.16)),fbm(q*1.15+vec2(5.2,1.3-t*.13)));
 float f=fbm(q*1.05+1.9*z+t*.05);
 float g=fbm(q*1.5-1.3*z.yx+vec2(3.1,t*.09));
 // Colour arrives from the lower left and spreads along the flow.
 float reach=dot(uv,normalize(vec2(.8,.6)))+.55*length(uv);
 float cover=smoothstep(0.,.75,p*3.6-1.05-reach+(f-.5)*1.7);
 vec3 col=mix(sage,green,smoothstep(.27,.52,f));
 col=mix(col,blue,.62*smoothstep(.57,.8,g));
 float body=mix(.34,.97,smoothstep(.26,.58,f+.12*(z.x-.5)));
 // Keep a clear pool of page colour behind the logo.
 float pool=smoothstep(.2,.56,length(k*vec2(.9,1.45))+(z.y-.5)*.3);
 // Settled: the wash rests on one side, leaving the form on a clean page.
 float side=r.x>r.y*1.05?1.-smoothstep(-.22,.12,(gl_FragCoord.x/r.x-.5)+(f-.5)*.16):smoothstep(.72,1.02,gl_FragCoord.y/r.y+(f-.5)*.2);
 float al=cover*body*mix(.03,1.,pool)*mix(1.,side,s);
 al=clamp(al+(n2(gl_FragCoord.xy+t)-.5)/160.,0.,1.);
 gl_FragColor=vec4(col*al,al);
}`;

const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (x * (x * 6 - 15) + 10));
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

function painter(canvas) {
  const gl = canvas.getContext('webgl', { premultipliedAlpha: true, antialias: false, powerPreference: 'low-power', preserveDrawingBuffer: true });
  if (!gl) return null;
  const prog = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(prog, 'a');
  gl.enableVertexAttribArray(a);
  gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  const u = (n) => gl.getUniformLocation(prog, n);
  const loc = { r: u('r'), t: u('t'), p: u('p'), s: u('s'), c: u('c') };
  const dark = document.documentElement.dataset.theme === 'dark';
  gl.uniform3fv(u('green'), rgb(dark ? '#2C6354' : '#183D35'));
  gl.uniform3fv(u('blue'), rgb('#315F83'));
  gl.uniform3fv(u('sage'), rgb(dark ? '#1F3B33' : '#A9C4B3'));
  return (t, p, s) => {
    const k = Math.min(0.6, 900 / Math.max(innerWidth, innerHeight));
    const [w, hgt] = [Math.round(innerWidth * k), Math.round(innerHeight * k)];
    if (canvas.width !== w || canvas.height !== hgt) Object.assign(canvas, { width: w, height: hgt });
    gl.viewport(0, 0, w, hgt);
    gl.uniform2f(loc.r, w, hgt);
    gl.uniform1f(loc.t, t);
    gl.uniform1f(loc.p, p);
    gl.uniform1f(loc.s, s);
    // The clear pool follows the logo: centre, then the left panel (or the top on phones).
    const wide = w > hgt * 1.05;
    const m = Math.min(w, hgt);
    gl.uniform2f(loc.c, wide ? (-0.27 * w * s) / m : 0, wide ? 0 : (0.41 * hgt * s) / m);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

/** Builds the brand stage. `play()` resolves when the intro has finished or was skipped. */
export function brandStage() {
  const canvas = h('canvas', { class: 'wash', 'aria-hidden': 'true' });
  const lockup = h('div', { class: 'lockup' }, logo(), h('p', { class: 'lockup-name' }, 'DEYLO'), h('p', { class: 'lockup-tag' }, 'Don’t lose money to forgetfulness.'));
  const el = h('div', { class: 'stage' }, canvas, lockup);
  let paint;
  let raf = 0;
  const T0 = 3.2; // time value of the resting frame
  const rest = () => paint?.(T0 + 1, 1, 1);
  const onResize = () => el.classList.contains('settled') && rest();
  addEventListener('resize', onResize);

  const mount = () => {
    try {
      paint = painter(canvas);
    } catch {
      paint = null;
    }
    if (!paint) el.classList.add('no-gl');
  };
  const settleNow = () => {
    el.classList.add('named', 'tagged', 'settled');
    rest();
  };

  return {
    el,
    /** Straight to the resting state, without animation. */
    still() {
      mount();
      el.classList.add('instant');
      settleNow();
    },
    play({ settle }) {
      mount();
      if (reduced()) {
        el.classList.add('instant', 'named', 'tagged');
        paint?.(T0, 1, settle ? 1 : 0);
        if (settle) el.classList.add('settled');
        return new Promise((ok) => setTimeout(ok, settle ? 0 : 900));
      }
      return new Promise((done) => {
        let start = performance.now();
        let settledAt = 0;
        let over = false;
        const end = () => {
          if (over) return;
          over = true;
          removeEventListener('pointerdown', skip);
          removeEventListener('keydown', skip);
          done();
        };
        const skip = () => {
          if (!settledAt) start = Math.min(start, performance.now() - 3300);
        };
        addEventListener('pointerdown', skip);
        addEventListener('keydown', skip);
        const frame = (now) => {
          const t = (now - start) / 1000;
          if (t > 1.15) el.classList.add('named');
          if (t > 1.95) el.classList.add('tagged');
          if (t > 3.3 && !settledAt) {
            settledAt = now;
            if (settle) el.classList.add('settled');
            end();
          }
          const s = settledAt && settle ? ease((now - settledAt) / 1100) : 0;
          paint?.(Math.min(t, T0 + 1), ease((t - 0.35) / 2.5), s);
          if (el.isConnected && (!settledAt || now - settledAt < 1200)) raf = requestAnimationFrame(frame);
          else if (settle && el.isConnected) rest();
        };
        raf = requestAnimationFrame(frame);
      });
    },
    destroy() {
      cancelAnimationFrame(raf);
      removeEventListener('resize', onResize);
      el.remove();
    },
  };
}
