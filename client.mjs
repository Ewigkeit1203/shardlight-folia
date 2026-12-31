// Shardlight 0.14.3-beta - Folium 2 client.
// Contains the typeface Archivo, SIL Open Font License 1.1 (LICENSE-Archivo.txt).

// src/gl/gl.js
var SETTERS = (gl) => ({
  [gl.FLOAT]: (l, v) => gl.uniform1f(l, v),
  [gl.FLOAT_VEC2]: (l, v) => gl.uniform2f(l, v[0], v[1]),
  [gl.FLOAT_VEC3]: (l, v) => gl.uniform3f(l, v[0], v[1], v[2]),
  [gl.FLOAT_VEC4]: (l, v) => gl.uniform4f(l, v[0], v[1], v[2], v[3]),
  [gl.INT]: (l, v) => gl.uniform1i(l, v),
  [gl.BOOL]: (l, v) => gl.uniform1i(l, v ? 1 : 0),
  [gl.SAMPLER_2D]: (l, v) => gl.uniform1i(l, v)
});
var HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;
var COMMON = `
uniform vec2 uRes;    // size of the target, px
uniform vec4 uView;   // design unit -> px: xy scale, zw offset (y down)
uniform float uTime;
uniform float uSheer; // 1 while the host's background shows through the canvas
uniform sampler2D uData;
// Light without coverage only exists over an opaque picture. On a see-through canvas a premultiplied
// color may not exceed its alpha, or the compositor decides what it looks like.
vec4 covered(vec4 c) { return vec4(c.rgb, mix(c.a, max(c.a, min(1.0, max(c.r, max(c.g, c.b)))), uSheer)); }
float saturate(float x) { return clamp(x, 0.0, 1.0); }
float hash11(float n) { return fract(sin(n * 127.1 + 311.7) * 43758.5453); }
float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x), mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), f.x), f.y);
}
`;
var VERTEX_COMMON = `
vec4 toClip(vec2 du) {
  vec2 px = du * uView.xy + uView.zw;
  return vec4(px.x / uRes.x * 2.0 - 1.0, 1.0 - px.y / uRes.y * 2.0, 0.0, 1.0);
}
`;
var FULLSCREEN = `
out vec2 vUv;
out vec2 vDu;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
  vec2 px = vec2(p.x, 1.0 - p.y) * uRes;
  vDu = (px - uView.zw) / uView.xy;
}
`;
var RECT = `
uniform vec4 uRect;
out vec2 vUv;
out vec2 vDu;
void main() {
  vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vUv = c;
  vDu = uRect.xy + c * uRect.zw;
  gl_Position = toClip(vDu);
}
`;
var Target = class {
  constructor(gl, { half = false, filter } = {}) {
    this.gl = gl;
    this.half = half;
    this.filter = filter ?? gl.LINEAR;
    this.width = 0;
    this.height = 0;
    this.texture = gl.createTexture();
    this.framebuffer = gl.createFramebuffer();
  }
  resize(width, height) {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    if (this.half) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, this.filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, this.filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);
  }
  dispose() {
    this.gl.deleteTexture(this.texture);
    this.gl.deleteFramebuffer(this.framebuffer);
  }
};
var nothing = () => {
};
var Program = class {
  constructor(renderer, name, vertex, fragment) {
    const { gl } = renderer;
    this.renderer = renderer;
    this.name = name;
    const compile = (type, source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return shader;
    };
    this.declared = Array.from(`${vertex}${fragment}`.matchAll(/uniform\s+\w+\s+(\w+)/g), (match) => match[1]);
    this.vertexShader = compile(gl.VERTEX_SHADER, HEADER + COMMON + VERTEX_COMMON + vertex);
    this.fragmentShader = compile(gl.FRAGMENT_SHADER, `${HEADER}${COMMON}
out vec4 outColor;
${fragment}`);
    this.handle = gl.createProgram();
    gl.attachShader(this.handle, this.vertexShader);
    gl.attachShader(this.handle, this.fragmentShader);
    gl.linkProgram(this.handle);
    this.uniforms = null;
  }
  /** Links are checked on first use, so all programs compile in parallel before anyone waits. */
  finish() {
    if (this.uniforms) return;
    const { gl, setters } = this.renderer;
    if (!gl.getProgramParameter(this.handle, gl.LINK_STATUS)) {
      const log = gl.getShaderInfoLog(this.vertexShader) || gl.getShaderInfoLog(this.fragmentShader) || gl.getProgramInfoLog(this.handle);
      throw new Error(`shader ${this.name}: ${log || "context lost"}`);
    }
    this.uniforms = {};
    for (const name of this.declared) this.uniforms[name] = nothing;
    this.stamp = -1;
    const count = gl.getProgramParameter(this.handle, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < count; i += 1) {
      const info = gl.getActiveUniform(this.handle, i);
      const key = info.name.replace(/\[0\]$/, "");
      const location = gl.getUniformLocation(this.handle, info.name);
      if (info.size > 1) {
        const array = { [gl.FLOAT]: "uniform1fv", [gl.FLOAT_VEC2]: "uniform2fv", [gl.FLOAT_VEC3]: "uniform3fv", [gl.FLOAT_VEC4]: "uniform4fv" }[info.type];
        this.uniforms[key] = (value) => gl[array](location, value);
      } else {
        const set = setters[info.type];
        this.uniforms[key] = (value) => set(location, value);
      }
    }
    gl.deleteShader(this.vertexShader);
    gl.deleteShader(this.fragmentShader);
  }
};
var DATA_WIDTH = 256;
var DATA_ROWS = 16;
var Renderer = class {
  constructor(canvas) {
    const options = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "high-performance", preserveDrawingBuffer: false };
    const gl = canvas.getContext("webgl2", options);
    if (!gl) throw new Error("webgl2 unavailable");
    this.gl = gl;
    this.canvas = canvas;
    this.setters = SETTERS(gl);
    this.programs = [];
    this.targets = [];
    this.textures = /* @__PURE__ */ new Set();
    this.half = Boolean(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
    this.parallel = gl.getExtension("KHR_parallel_shader_compile");
    this.linked = false;
    this.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.DITHER);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.data = new Float32Array(DATA_WIDTH * DATA_ROWS * 4);
    this.dataTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.dataTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, DATA_WIDTH, DATA_ROWS, 0, gl.RGBA, gl.FLOAT, null);
    for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) {
      gl.texParameteri(gl.TEXTURE_2D, key, value);
    }
    this.empty = this.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.empty);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    this.viewFor = new Float32Array(4);
    this.res = new Float32Array(2);
    this.stamp = 0;
    this.time = 0;
    this.sheer = 0;
    this.current = null;
    this.target = null;
  }
  program(name, vertex, fragment) {
    const program = new Program(this, name, vertex, fragment);
    this.programs.push(program);
    return program;
  }
  createTarget(options) {
    const target = new Target(this.gl, options);
    this.targets.push(target);
    return target;
  }
  createTexture() {
    const texture = this.gl.createTexture();
    this.textures.add(texture);
    return texture;
  }
  deleteTexture(texture) {
    if (!texture || !this.textures.delete(texture)) return;
    this.gl.deleteTexture(texture);
  }
  /** Uploads a canvas or image, premultiplied, top row first. */
  upload(texture, source, { mipmap = false } = {}) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (mipmap) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmap ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  /** Starts a frame: `scale`/`offset` map design units to canvas pixels. */
  begin(time, scale, offsetX, offsetY) {
    const { gl } = this;
    this.time = time;
    this.scale = scale;
    this.offsetX = offsetX;
    this.offsetY = offsetY;
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE15);
    gl.bindTexture(gl.TEXTURE_2D, this.dataTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, DATA_WIDTH, DATA_ROWS, gl.RGBA, gl.FLOAT, this.data);
  }
  /** Draws into `target` (null: the canvas) from now on. */
  to(target, { clear = false } = {}) {
    const { gl } = this;
    const w = target ? target.width : this.canvas.width;
    const h = target ? target.height : this.canvas.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.framebuffer : null);
    gl.viewport(0, 0, w, h);
    this.target = target;
    this.res[0] = w;
    this.res[1] = h;
    const rx = w / this.canvas.width;
    const ry = h / this.canvas.height;
    this.viewFor[0] = this.scale * rx;
    this.viewFor[1] = this.scale * ry;
    this.viewFor[2] = this.offsetX * rx;
    this.viewFor[3] = this.offsetY * ry;
    this.stamp += 1;
    if (clear) {
      gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  }
  black() {
    const { gl } = this;
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
  /** Limits drawing to a rectangle in design units; null lifts the limit. */
  clip(rect) {
    const { gl } = this;
    if (!rect) {
      gl.disable(gl.SCISSOR_TEST);
      return;
    }
    const [sx, sy, ox, oy] = this.viewFor;
    const x0 = Math.max(0, Math.floor(rect[0] * sx + ox));
    const y0 = Math.max(0, Math.floor(rect[1] * sy + oy));
    const x1 = Math.min(this.res[0], Math.ceil((rect[0] + rect[2]) * sx + ox));
    const y1 = Math.min(this.res[1], Math.ceil((rect[1] + rect[3]) * sy + oy));
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x0, this.res[1] - y1, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
  }
  /** 'over' and 'add' take premultiplied colors; 'exclude' is |src - dst|-like; 'none' overwrites. */
  blend(mode) {
    const { gl } = this;
    if (mode === "none") {
      gl.disable(gl.BLEND);
      return;
    }
    gl.enable(gl.BLEND);
    if (mode === "add") gl.blendFunc(gl.ONE, gl.ONE);
    else if (mode === "screen") gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
    else if (mode === "exclude") gl.blendFuncSeparate(gl.ONE_MINUS_DST_COLOR, gl.ONE_MINUS_SRC_COLOR, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
  use(program) {
    const { gl } = this;
    program.finish();
    if (this.current !== program) {
      gl.useProgram(program.handle);
      this.current = program;
    }
    if (program.stamp !== this.stamp) {
      program.stamp = this.stamp;
      program.uniforms.uRes?.(this.res);
      program.uniforms.uView?.(this.viewFor);
      program.uniforms.uTime?.(this.time);
      program.uniforms.uSheer?.(this.sheer);
      program.uniforms.uData?.(15);
    }
    return program.uniforms;
  }
  bind(unit, texture) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture || this.empty);
  }
  fullscreen() {
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
  }
  rects(count = 1) {
    this.gl.drawArraysInstanced(this.gl.TRIANGLE_STRIP, 0, 4, count);
  }
  /**
   * True once every shader is linked. Asks the driver instead of waiting for it where that is possible, so
   * that switching to a style never holds up the player; `wait` insists. Throws if a shader is rejected.
   */
  ready(wait = false) {
    if (this.linked) return true;
    const { gl, parallel } = this;
    if (parallel && !wait) {
      for (const program of this.programs) {
        if (!program.uniforms && !gl.getProgramParameter(program.handle, parallel.COMPLETION_STATUS_KHR)) return false;
      }
    }
    for (const program of this.programs) program.finish();
    this.linked = true;
    return true;
  }
  get lost() {
    return this.gl.isContextLost();
  }
  dispose() {
    const { gl } = this;
    for (const program of this.programs) gl.deleteProgram(program.handle);
    for (const target of this.targets) target.dispose();
    for (const texture of this.textures) gl.deleteTexture(texture);
    gl.deleteTexture(this.dataTexture);
    gl.deleteVertexArray(this.vao);
    this.programs.length = 0;
    this.targets.length = 0;
    this.textures.clear();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
};

// src/gl/flat.js
var nothing2 = () => {
};
var quiet = new Proxy({}, { get: () => nothing2 });
var makeTarget = () => ({ texture: null, width: 1, height: 1, resize: nothing2, dispose: nothing2 });
var FlatRenderer = class {
  constructor(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    if (!this.context) throw new Error("no canvas context");
    this.flat = true;
    this.data = new Float32Array(DATA_WIDTH * DATA_ROWS * 4);
    this.maxTexture = 4096;
    this.targets = [];
    this.gl = { FRAMEBUFFER: 0, bindFramebuffer: nothing2 };
    this.sheer = 0;
  }
  createTexture() {
    return { canvas: null };
  }
  deleteTexture(texture) {
    if (texture?.canvas) texture.canvas.width = texture.canvas.height = 0;
    if (texture) texture.canvas = null;
  }
  upload(texture, source) {
    texture.canvas = source;
  }
  createTarget() {
    const target = makeTarget();
    this.targets.push(target);
    return target;
  }
  program() {
    return quiet;
  }
  use() {
    return quiet;
  }
  begin(time, scale) {
    const { context, canvas } = this;
    this.time = time;
    this.scale = scale;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.setTransform(scale, 0, 0, scale, 0, 0);
  }
  ready() {
    return true;
  }
  to() {
  }
  clip() {
  }
  blend() {
  }
  bind() {
  }
  fullscreen() {
  }
  rects() {
  }
  dispose() {
    this.canvas.width = this.canvas.height = 1;
  }
};

// src/audio/host-model.js
var MIN_DB = -100;
var MAX_DB = -30;
var SMOOTHING = 0.6;
var CLIP_LEVEL = 10 ** (MAX_DB / 20);
var BYTE_TO_LINEAR = (() => {
  const table = new Float32Array(256);
  for (let b = 1; b < 256; b += 1) table[b] = 10 ** ((MIN_DB + b / 255 * (MAX_DB - MIN_DB)) / 20);
  return table;
})();
var isAnalyserFrame = (raw) => Boolean(raw) && raw.length >= 256;
var blackmanLobe = (offset) => {
  const sinc = (x) => Math.abs(x) < 1e-6 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
  const o = Math.abs(offset);
  if (o >= 3) return 0;
  return Math.abs(0.42 * sinc(o) + 0.25 * (sinc(o - 1) + sinc(o + 1)) + 0.04 * (sinc(o - 2) + sinc(o + 2))) / 0.42;
};
var probedRate = 0;
var probeSampleRate = () => {
  if (probedRate) return probedRate;
  try {
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    const context = new Context();
    probedRate = context.sampleRate || 48e3;
    context.close?.()?.catch?.(() => {
    });
  } catch {
    probedRate = 48e3;
  }
  return probedRate;
};

// src/audio/dynamics.js
var clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x;
var mix = (a, b, t) => a + (b - a) * t;
var smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
var ease = (dt, tau) => tau <= 0 ? 1 : 1 - Math.exp(-dt / tau);
var Envelope = class {
  constructor(attack, release, value = 0) {
    this.attack = attack;
    this.release = release;
    this.value = value;
  }
  step(target, dt) {
    this.value += (target - this.value) * ease(dt, target > this.value ? this.attack : this.release);
    return this.value;
  }
};
var SUB_STEP = 1 / 240;
var Spring = class {
  constructor(freq, damping, value = 0) {
    this.freq = freq;
    this.damping = damping;
    this.value = value;
    this.velocity = 0;
  }
  step(target, dt) {
    const w = this.freq * Math.PI * 2;
    let left = Math.min(dt, 0.1);
    while (left > 1e-5) {
      const h = Math.min(left, SUB_STEP);
      this.velocity += (w * w * (target - this.value) - 2 * this.damping * w * this.velocity) * h;
      this.value += this.velocity * h;
      left -= h;
    }
    return this.value;
  }
  kick(velocity) {
    this.velocity += velocity;
  }
  reset(value = 0) {
    this.value = value;
    this.velocity = 0;
  }
};
var Debt = class {
  constructor() {
    this.paid = 0;
  }
  /** The share that is due in this frame of an impulse that should come to `total`. */
  due(kick, total) {
    if (kick.hit) this.paid = 0;
    if (kick.age > 0.09) return 0;
    const push = Math.max(0, total - this.paid);
    this.paid += push;
    return push;
  }
};
var hash = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
};
var noise1 = (x, seed = 0) => {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * f * (f * (f * 6 - 15) + 10);
  return mix(hash(i + seed * 57.3), hash(i + 1 + seed * 57.3), u) * 2 - 1;
};

// src/audio/ear.js
var LOWS = Array.from({ length: 12 }, (_, i) => 36 * (380 / 36) ** (i / 11));
var HIGHS = [420, 800, 1600, 3200, 6400, 12e3, 16e3];
var CEILING = [[23, 75], [75, 150], [150, 300]];
var BANDS = LOWS.length + HIGHS.length - 1;
var SEEN = BANDS + CEILING.length;
var INPUTS = SEEN + BANDS;
var TICK = 1 / 60;
var unpack = ({ scale, data }) => {
  const bytes2 = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return Float32Array.from(new Int16Array(bytes2.buffer), (v) => v * scale);
};
var sigmoid = (x) => 1 / (1 + Math.exp(-x));
var layer = (out, bias, input, weights2, state, recurrent) => {
  const size = out.length;
  out.set(bias);
  for (let i = 0; i < input.length; i += 1) {
    const v = input[i];
    for (let j = 0, at = i * size; j < size; j += 1) out[j] += v * weights2[at + j];
  }
  for (let i = 0; i < state.length; i += 1) {
    const v = state[i];
    for (let j = 0, at = i * size; j < size; j += 1) out[j] += v * recurrent[at + j];
  }
};
var Net = class {
  constructor(net) {
    this.net = net;
    const size = net.bz.length;
    this.input = new Float32Array(net.mu.length);
    this.state = new Float32Array(size);
    this.update = new Float32Array(size);
    this.forget = new Float32Array(size);
    this.fresh = new Float32Array(size);
  }
};
var Ear = class {
  constructor() {
    this.reference = new Float32Array(BANDS);
    this.seen = new Float32Array(INPUTS);
    this.before = new Float32Array(BANDS);
    this.reset();
  }
  reset() {
    this.reference.fill(4e-4);
    this.seen.fill(0);
    this.ticks = 0;
  }
  look(dt, low, sharp, ceiling2, binWidth) {
    const { reference } = this;
    const rise = 1 - Math.exp(-dt / 0.4);
    const sink = Math.exp(-dt / 9);
    const half = 2 ** (1 / 6);
    for (let b = 0; b < BANDS; b += 1) {
      let sum = 0;
      let count = 0;
      if (b < LOWS.length) {
        const from = LOWS[b] / half;
        const to = LOWS[b] * half;
        const step = Math.max(2.5, (to - from) / 8);
        for (let hz = from; hz <= to; hz += step) {
          const v = low.show(hz);
          sum += v * v;
          count += 1;
        }
      } else {
        const to = Math.min(sharp.length - 1, Math.round(HIGHS[b - LOWS.length + 1] / binWidth));
        for (let k = Math.round(HIGHS[b - LOWS.length] / binWidth); k < to; k += 1) {
          sum += sharp[k] * sharp[k];
          count += 1;
        }
      }
      const level = count ? Math.sqrt(sum / count) : 0;
      reference[b] = Math.max(4e-4, level > reference[b] ? mix(reference[b], level, rise) : reference[b] * sink);
      this.seen[b] = Math.log1p(9 * level / reference[b]);
    }
    for (let i = 0; i < CEILING.length; i += 1) {
      const from = Math.max(1, Math.round(CEILING[i][0] / binWidth));
      const to = Math.round(CEILING[i][1] / binWidth);
      let full = 0;
      for (let k = from; k <= to; k += 1) full += ceiling2[k];
      this.seen[BANDS + i] = full / (to - from + 1);
    }
    const { seen, before } = this;
    if (!this.ticks) before.set(seen.subarray(0, BANDS));
    this.ticks += 1;
    this.looks = 0;
    for (let b = 0; b < BANDS; b += 1) {
      seen[SEEN + b] = Math.max(0, seen[b] - before[b]);
      before[b] = seen[b];
    }
    this.drums.hear(seen, reference);
  }
};

// src/audio/lowband.js
var OVERSAMPLE = 4;
var ITERATIONS = 4;
var TOP_HZ = 430;
var LOW_MIN = 18;
var LOW_STEP = 2.5;
var LOW_COUNT = 164;
var UNDO = 0.5;
var LowBand = class {
  constructor() {
    this.values = new Float32Array(LOW_COUNT);
    this.live = new Float32Array(LOW_COUNT);
    this.binWidth = 0;
  }
  configure(binWidth) {
    if (binWidth === this.binWidth) return;
    this.binWidth = binWidth;
    const bins = Math.max(8, Math.ceil(TOP_HZ / binWidth) + 4);
    const cells = (bins - 2) * OVERSAMPLE;
    this.bins = bins;
    this.cells = cells;
    this.source = new Float64Array(cells).fill(1e-9);
    this.liveSource = new Float64Array(cells).fill(1e-9);
    this.model = new Float64Array(bins);
    this.ratio = new Float64Array(bins);
    this.power = new Float64Array(bins);
    this.recovered = new Float32Array(bins);
    this.before = new Float32Array(bins);
    this.first = new Int16Array(cells);
    this.last = new Int16Array(cells);
    this.kernel = new Float64Array(cells * bins);
    this.gain = new Float64Array(cells);
    for (let c = 0; c < cells; c += 1) {
      const at = 0.4 + c / OVERSAMPLE;
      let first = bins;
      let last = -1;
      for (let k = 0; k < bins; k += 1) {
        const w = blackmanLobe(k - at) ** 2 + blackmanLobe(k + at) ** 2;
        if (w <= 1e-7) continue;
        this.kernel[c * bins + k] = w;
        this.gain[c] += w;
        first = Math.min(first, k);
        last = Math.max(last, k);
      }
      this.first[c] = first;
      this.last[c] = last;
    }
    const sigma = Math.max(8, binWidth * 0.36);
    this.outFirst = new Int16Array(LOW_COUNT);
    this.outLast = new Int16Array(LOW_COUNT);
    this.outWeight = new Float32Array(LOW_COUNT * cells);
    for (let i = 0; i < LOW_COUNT; i += 1) {
      const hz = LOW_MIN + i * LOW_STEP;
      let first = cells;
      let last = -1;
      for (let c = 0; c < cells; c += 1) {
        const d = (hz - (0.4 + c / OVERSAMPLE) * binWidth) / sigma;
        const w = Math.exp(-0.5 * d * d);
        if (w < 4e-3) continue;
        this.outWeight[i * cells + c] = w;
        first = Math.min(first, c);
        last = Math.max(last, c);
      }
      this.outFirst[i] = first;
      this.outLast[i] = last;
    }
  }
  /** `linear`: magnitudes of the first bins; `clip`: the magnitude from which a bin counts as saturated. */
  update(linear, clip = CLIP_LEVEL) {
    const { bins, model, power, recovered, before, live } = this;
    const clipPower = (clip * 0.985) ** 2;
    for (let k = 0; k < bins; k += 1) power[k] = linear[k] * linear[k];
    this.solve(this.source, clipPower);
    for (let k = 0; k < bins; k += 1) {
      recovered[k] = power[k] >= clipPower ? Math.sqrt(Math.max(model[k], power[k])) : linear[k];
    }
    this.resample(this.source, this.values);
    for (let k = 0; k < bins; k += 1) {
      const fresh = Math.max(recovered[k] * 0.04, (recovered[k] - UNDO * before[k]) / (1 - UNDO));
      before[k] = recovered[k];
      power[k] = fresh * fresh;
    }
    this.solve(this.liveSource, Infinity);
    this.resample(this.liveSource, live);
  }
  /** Explains `power` as tones on the fine grid; the result stays in `source`, its spectrum in `model`. */
  solve(source, clipPower) {
    const { bins, cells, model, ratio, power, kernel, gain, first, last } = this;
    for (let c = 0; c < cells; c += 1) {
      const at = 0.4 + c / OVERSAMPLE;
      const k = Math.min(bins - 2, at | 0);
      const f = at - k;
      source[c] = source[c] * 0.5 + 0.25 * (power[k] * (1 - f) + power[k + 1] * f) + 1e-12;
    }
    for (let iteration = 0; iteration <= ITERATIONS; iteration += 1) {
      model.fill(1e-13);
      for (let c = 0; c < cells; c += 1) {
        const s = source[c];
        const base = c * bins;
        for (let k = first[c]; k <= last[c]; k += 1) model[k] += kernel[base + k] * s;
      }
      if (iteration === ITERATIONS) break;
      for (let k = 0; k < bins; k += 1) {
        const r = power[k] / model[k];
        ratio[k] = power[k] >= clipPower && r < 1 ? 1 : r;
      }
      for (let c = 0; c < cells; c += 1) {
        const base = c * bins;
        let sum = 0;
        for (let k = first[c]; k <= last[c]; k += 1) sum += kernel[base + k] * ratio[k];
        source[c] *= sum / gain[c];
      }
    }
  }
  resample(source, values) {
    const { cells, outFirst, outLast, outWeight } = this;
    for (let i = 0; i < LOW_COUNT; i += 1) {
      const base = i * cells;
      let sum = 0;
      for (let c = outFirst[i]; c <= outLast[i]; c += 1) sum += outWeight[base + c] * source[c];
      values[i] = Math.sqrt(sum);
    }
  }
  reset() {
    this.source?.fill(1e-9);
    this.liveSource?.fill(1e-9);
    this.before?.fill(0);
    this.values.fill(0);
    this.live.fill(0);
  }
  /** Lets everything sink, for when the host stops delivering. */
  fade(keep) {
    for (let i = 0; i < LOW_COUNT; i += 1) {
      this.values[i] *= keep;
      this.live[i] *= keep;
    }
  }
  /** Measured magnitude at `hz`, linearly interpolated. */
  at(hz) {
    return read(this.values, hz);
  }
  /** The same without the analyser's smoothing. */
  show(hz) {
    return read(this.live, hz);
  }
};
var read = (values, hz) => {
  const x = (hz - LOW_MIN) / LOW_STEP;
  if (x <= 0) return values[0] * Math.max(0, hz / LOW_MIN);
  if (x >= LOW_COUNT - 1) return values[LOW_COUNT - 1];
  const i = x | 0;
  return values[i] + (values[i + 1] - values[i]) * (x - i);
};

// src/audio/strings.js
var RATE = 1200;
var VOICES = 8;
var PEAKS = 6;
var FAINT = 0.05;
var REACH = 55;
var FALL = 0.024;
var USUAL = 54;
var Tones = class {
  constructor() {
    this.hz = new Float32Array(VOICES);
    this.level = new Float32Array(VOICES);
    this.goalHz = new Float32Array(VOICES);
    this.goalLevel = new Float32Array(VOICES);
    this.cos = new Float32Array(VOICES).fill(1);
    this.sin = new Float32Array(VOICES);
    this.used = new Uint8Array(VOICES);
    this.peakHz = new Float32Array(PEAKS);
    this.peak = new Float32Array(PEAKS);
    this.re = new Float32Array(Math.ceil(RATE * 0.1) + 1);
    this.im = new Float32Array(this.re.length);
    this.own = { re: this.re, im: this.im, length: 0, frame: 0 };
    this.mixed = { re: new Float32Array(this.re.length), im: new Float32Array(this.re.length) };
    this.witness = new Witness();
    this.lead = { hz: 0, goalHz: 0, level: 0, goalLevel: 0, cos: 1, sin: 0 };
    this.led = 0;
    this.back = 1;
    this.top = 330;
    this.bottom = 42;
    this.length = 0;
    this.rest = 0;
    this.frame = 0;
    this.note = 56;
    this.noteAge = 0;
  }
  reset() {
    this.level.fill(0);
    this.length = 0;
    this.rest = 0;
    this.noteAge = 0;
    this.witness.reset();
    this.led = 0;
    this.back = 1;
    this.lead.level = this.lead.goalLevel = 0;
  }
  /** `spectrum`: LowBand's display spectrum of this frame; `full`: the level that counts as loud in it. */
  step(spectrum, full, dt, kick = null, blind = 0) {
    this.frame += 1;
    this.assign(this.findPeaks(spectrum), dt);
    this.learnNote(full, dt);
    this.re = this.own.re;
    this.im = this.own.im;
    this.sing(Math.min(dt, 0.1));
    this.own.length = this.length;
    this.own.frame = this.frame;
    if (!kick) return;
    this.witness.step(this.own, this.main(full), full, kick, blind, dt);
    this.guide(kick, full, dt);
  }
  /** The pitch of the loudest voice in octaves, or 0 when nothing sounds. */
  main(full) {
    const { goalHz, goalLevel } = this;
    let main = 0;
    for (let v = 1; v < VOICES; v += 1) if (goalLevel[v] > goalLevel[main]) main = v;
    return goalLevel[main] > 0.25 * full ? Math.log2(goalHz[main]) : 0;
  }
  /** The lead voice of a muddled passage, laid over the measured ones. Without it their signal passes untouched. */
  guide(kick, full, dt) {
    const { lead, length, own, mixed } = this;
    const { age, interval, strength } = kick;
    const present = kick.count ? 1 - smoothstep(1.6, 4, age / interval) : 0;
    this.led = this.witness.muddle * present;
    if (kick.hit) {
      lead.hz = this.top;
      lead.level = 0;
    }
    const land = clamp(mix(this.note, USUAL, 0.5), this.bottom, 72);
    lead.goalHz = land + (this.top - land) * Math.exp(-(age + dt) / FALL);
    const ringing = Math.exp(-Math.max(0, age - 0.1) / (0.9 * interval));
    lead.goalLevel = full * this.led * mix(0.6, 1, strength) * ringing * mix(2.1, 1.35, smoothstep(0.02, 0.09, age));
    const wanted = 1 - this.led * mix(0.74, 0.58, smoothstep(0.5, 1, age / interval));
    const from = this.back;
    this.back = wanted;
    if (from > 0.999 && wanted > 0.999 && lead.level < 1e-6 && lead.goalLevel < 1e-6) {
      lead.hz = lead.goalHz;
      lead.level = 0;
      return;
    }
    const { re, im } = mixed;
    const turn = 2 * Math.PI / RATE;
    let { cos: a, sin: b } = lead;
    for (let i = 0; i < length; i += 1) {
      const t = (i + 1) / length;
      const angle = turn * mix(lead.hz, lead.goalHz, t);
      const loud = mix(lead.level, lead.goalLevel, t);
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const next = a * c - b * s;
      b = a * s + b * c;
      a = next;
      const others = mix(from, wanted, t);
      re[i] = own.re[i] * others + loud * a;
      im[i] = own.im[i] * others + loud * b;
    }
    const size = 1 / Math.hypot(a, b);
    lead.cos = a * size;
    lead.sin = b * size;
    lead.hz = lead.goalHz;
    lead.level = lead.goalLevel;
    this.re = re;
    this.im = im;
  }
  /** Loud and steady tones teach the note, gliding ones hardly; lower ones sooner than higher ones. */
  learnNote(full, dt) {
    const { hz, level, goalHz, goalLevel } = this;
    let main = -1;
    for (let v = 0; v < VOICES; v += 1) {
      if (goalLevel[v] > 0 && level[v] > 0 && goalHz[v] > 26 && goalHz[v] < 115 && (main < 0 || goalLevel[v] > goalLevel[main])) main = v;
    }
    if (main < 0 || dt <= 0) return;
    this.noteAge += dt;
    const glide = Math.log2(goalHz[main] / hz[main]) / dt / 3;
    const trust = Math.min(1, goalLevel[main] / full) ** 2 / (1 + glide * glide);
    const pace = (goalHz[main] < this.note ? 3 : 9) * Math.min(1, 0.15 + this.noteAge / 8);
    this.note += (goalHz[main] - this.note) * trust * ease(dt, pace);
  }
  /** The highest peaks, tallest first; returns how many. */
  findPeaks(spectrum) {
    const { peak, peakHz } = this;
    let crest = 0;
    for (let i = 1; i < LOW_COUNT - 1; i += 1) if (spectrum[i] > crest) crest = spectrum[i];
    const floor = Math.max(crest * FAINT, 1e-7);
    let n = 0;
    for (let i = 1; i < LOW_COUNT - 1; i += 1) {
      const here = spectrum[i];
      const left = spectrum[i - 1];
      const right = spectrum[i + 1];
      if (here <= floor || here < left || here <= right) continue;
      if (n === PEAKS && peak[n - 1] >= here) continue;
      let at = Math.min(n, PEAKS - 1);
      while (at > 0 && peak[at - 1] < here) {
        peak[at] = peak[at - 1];
        peakHz[at] = peakHz[at - 1];
        at -= 1;
      }
      const bend = left - 2 * here + right;
      peak[at] = here;
      peakHz[at] = LOW_MIN + (i + (bend < 0 ? 0.5 * (left - right) / bend : 0)) * LOW_STEP;
      n = Math.min(PEAKS, n + 1);
    }
    return n;
  }
  /** Every peak continues the nearest voice within reach, or wakes a new one; voices without a peak end. */
  assign(count, dt) {
    const { hz, level, goalHz, goalLevel, used, peak, peakHz } = this;
    used.fill(0);
    goalLevel.fill(0);
    goalHz.set(hz);
    const reach = clamp(REACH * dt, 0.35, 1.2);
    for (let p = 0; p < count; p += 1) {
      let nearest = -1;
      let distance = reach;
      let faintest = -1;
      for (let v = 0; v < VOICES; v += 1) {
        if (used[v]) continue;
        if (faintest < 0 || level[v] < level[faintest]) faintest = v;
        if (level[v] <= 0) continue;
        const d = Math.abs(Math.log2(peakHz[p] / hz[v]));
        if (d < distance) {
          distance = d;
          nearest = v;
        }
      }
      const voice = nearest >= 0 ? nearest : faintest;
      used[voice] = 1;
      goalHz[voice] = peakHz[p];
      goalLevel[voice] = peak[p];
      if (nearest < 0) {
        hz[voice] = peakHz[p];
        level[voice] = 0;
      }
    }
  }
  sing(dt) {
    const { hz, level, goalHz, goalLevel, cos, sin, re, im } = this;
    const exact = dt * RATE + this.rest;
    const length = Math.min(re.length, exact | 0);
    this.rest = exact - length;
    this.length = length;
    if (!length) return;
    re.fill(0, 0, length);
    im.fill(0, 0, length);
    const turn = 2 * Math.PI / RATE;
    for (let v = 0; v < VOICES; v += 1) {
      if (level[v] <= 0 && goalLevel[v] <= 0) continue;
      let a = cos[v];
      let b = sin[v];
      const hzStep = (goalHz[v] - hz[v]) / length;
      const levelStep = (goalLevel[v] - level[v]) / length;
      for (let i = 0; i < length; i += 1) {
        const angle = turn * (hz[v] + hzStep * (i + 1));
        const loud = level[v] + levelStep * (i + 1);
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        const next = a * c - b * s;
        b = a * s + b * c;
        a = next;
        re[i] += loud * a;
        im[i] += loud * b;
      }
      const size = 1 / Math.hypot(a, b);
      cos[v] = a * size;
      sin[v] = b * size;
      hz[v] = goalHz[v];
      level[v] = goalLevel[v];
    }
  }
};
var Strings = class {
  constructor(centers, ring, { variety = 0, pure = false } = {}) {
    const n = centers.length;
    this.values = new Float32Array(n);
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    this.cos = new Float64Array(n);
    this.sin = new Float64Array(n);
    this.gain = new Float64Array(n);
    this.loudness = new Float64Array(n).fill(1);
    this.second = pure ? { re: new Float64Array(n), im: new Float64Array(n) } : null;
    this.frame = -1;
    for (let i = 0; i < n; i += 1) {
      const hz = centers[i];
      if (!(hz > 0) || hz >= 425) continue;
      const gaps = [centers[i - 1], centers[i + 1]].filter((other) => other > 0).map((other) => Math.abs(other - hz));
      const gap = gaps.length ? Math.max(...gaps) : 10;
      const character = 2 * ((i * 0.618 + 0.37) % 1) - 1;
      this.loudness[i] = 1 + variety * character;
      const keep = Math.exp(-1 / (Math.min(ring, 1 / (Math.PI * gap)) * (1 + 1.5 * variety * character) * RATE));
      const angle = 2 * Math.PI * hz / RATE;
      this.cos[i] = keep * Math.cos(angle);
      this.sin[i] = keep * Math.sin(angle);
      this.gain[i] = 1 - keep;
    }
  }
  /** The strings' amplitudes after this frame's signal, in the units of the spectrum it came from. */
  read(tones) {
    const { values, re, im, cos, sin, gain, loudness, second } = this;
    if (this.frame === tones.frame) return values;
    this.frame = tones.frame;
    const { length } = tones;
    for (let i = 0; i < values.length; i += 1) {
      const g = gain[i];
      if (!g) continue;
      const c = cos[i];
      const s = sin[i];
      let a = re[i];
      let b = im[i];
      if (second) {
        let a2 = second.re[i];
        let b2 = second.im[i];
        for (let k = 0; k < length; k += 1) {
          const next = a * c - b * s + g * tones.re[k];
          b = a * s + b * c + g * tones.im[k];
          a = next;
          const next2 = a2 * c - b2 * s + g * a;
          b2 = a2 * s + b2 * c + g * b;
          a2 = next2;
        }
        second.re[i] = a2;
        second.im[i] = b2;
        values[i] = Math.sqrt(Math.hypot(a, b) * Math.hypot(a2, b2)) * loudness[i];
      } else {
        for (let k = 0; k < length; k += 1) {
          const next = a * c - b * s + g * tones.re[k];
          b = a * s + b * c + g * tones.im[k];
          a = next;
        }
        values[i] = Math.hypot(a, b) * loudness[i];
      }
      const still = Math.abs(a) + Math.abs(b) < 1e-12;
      re[i] = still ? 0 : a;
      im[i] = still ? 0 : b;
    }
    return values;
  }
};
var PLACES = Array.from({ length: 11 }, (_, i) => 98 - 7.1 * i);
var LEAP = 3;
var Witness = class {
  constructor() {
    this.strings = new Strings(PLACES, 0.04);
    this.reset();
  }
  reset() {
    this.crest = -1;
    this.pitch = 0;
    this.leaps = 0;
    this.changes = 0;
    this.blindness = 0;
    this.muddle = 0;
  }
  step(signal, pitch, full, kick, blind, dt) {
    if (dt <= 0) return;
    const values = this.strings.read(signal);
    let crest = 0;
    for (let i = 1; i < values.length; i += 1) if (values[i] > values[crest]) crest = i;
    let leap = 0;
    if (values[crest] > 0.3 * full) {
      if (this.crest >= 0 && Math.abs(crest - this.crest) >= LEAP && kick.age > 0.07) leap = 1;
      this.crest = crest;
    }
    let change = 0;
    if (pitch) {
      if (this.pitch && Math.abs(pitch - this.pitch) > 0.33) change = 1;
      this.pitch = pitch;
    }
    const rate = Math.sqrt(60 * dt) / dt;
    this.leaps += (leap * rate - this.leaps) * ease(dt, 0.8);
    this.changes += (change * rate - this.changes) * ease(dt, 0.8);
    this.blindness += (blind - this.blindness) * ease(dt, mix(1.3, 0.5, smoothstep(0.65, 0.85, blind)));
    const now = this.judge();
    this.muddle += (now - this.muddle) * ease(dt, now > this.muddle ? 0.2 : 0.7);
  }
  judge() {
    return smoothstep(2.2, 4.4, this.leaps) * smoothstep(12, 20, this.changes) * smoothstep(0.46, 0.58, this.blindness);
  }
};

// src/audio/engine.js
var BAND_NAMES = ["sub", "bass", "lowMid", "mid", "highMid", "treble"];
var BAND_EDGES = [20, 60, 150, 500, 2e3, 6e3, 16e3];
var AIR_EDGES = [1850,2600,3700,5300,7600,11000,15500];
var CHIRP_SPLIT = 112;
var FADER = 0.015;
var WINDOW_LAG = 0.021;
var GUESS_FADES = 18;
var softLimit = (x) => x <= 0 ? 0 : x / Math.sqrt(Math.sqrt(1 + x * x * x * x));
var ceiling = (x) => {
  if (x <= 0) return 0;
  const x4 = x * x * x * x;
  return x / Math.sqrt(Math.sqrt(Math.sqrt(1 + x4 * x4)));
};
var Reference = class {
  /** `typical` is the peak of a loud master in this region, measured on a dozen tracks. */
  constructor(typical, floor, { attack = 0.22, release = 7, span = 0.045 } = {}) {
    this.typical = typical;
    this.floor = floor;
    this.attack = attack;
    this.release = release;
    this.span = span;
    this.reset();
  }
  reset() {
    this.value = this.typical * 1.3;
    this.seen = 0;
    this.peak = this.typical;
    this.age = 0;
  }
  step(level, dt) {
    this.age += dt;
    const release = this.age < 12 ? this.release * 0.42 : this.release;
    if (level > this.value) this.value += (level - this.value) * ease(dt, this.attack);
    else this.value += (level - this.value) * ease(dt, release);
    if (level > this.seen) this.seen += (level - this.seen) * ease(dt, 0.6);
    else this.seen *= Math.exp(-dt / 120);
    this.peak = Math.max(this.seen, this.typical * Math.exp(-this.age / GUESS_FADES), this.floor);
    this.value = Math.max(this.value, this.floor, this.peak * this.span);
    return this.value;
  }
};
var Onset = class {
  constructor({ refractory, share, floor, decay }) {
    this.refractory = refractory;
    this.share = share;
    this.floor = floor;
    this.baseDecay = decay;
    this.reset();
  }
  reset() {
    this.pulse = 0;
    this.strength = 0;
    this.gain = 0;
    this.count = 0;
    this.age = 9;
    this.interval = 0.5;
    this.hit = false;
    this.armed = true;
    this.valley = 0;
    this.crest = 0;
    this.reference = this.floor * 4;
  }
  step(novelty, allowed, sensitivity, dt) {
    this.age += dt;
    this.hit = false;
    this.gain = 0;
    this.reference = Math.max(this.floor * 2, this.reference * Math.exp(-dt / 1.1));
    const needed = (this.floor + this.share * this.reference) / sensitivity;
    if (this.armed) {
      this.valley = Math.min(this.valley, novelty);
      const rise = novelty - this.valley;
      if (allowed && rise > needed && this.age > this.refractory) {
        const gap = Math.min(this.age, 1);
        this.interval += (gap - this.interval) * (gap < this.interval ? 0.5 : 0.28);
        this.age = 0;
        this.count += 1;
        this.hit = true;
        this.armed = false;
        this.crest = novelty;
        this.strength = 0;
      }
    } else {
      this.crest = Math.max(this.crest, novelty);
      if (novelty < this.crest - 0.4 * (this.crest - this.valley)) {
        this.armed = true;
        this.valley = novelty;
      }
    }
    if (this.age < 0.05) {
      const height = this.crest - Math.min(this.valley, this.crest);
      this.reference = Math.max(this.reference, height * 0.92);
      const share = clamp((height / Math.max(this.reference, 1e-3) - 0.2) / 0.8);
      const strength = Math.max(this.strength, 0.25 + 0.75 * share ** 1.3);
      this.gain = strength - this.strength;
      this.strength = strength;
    }
    const decay = clamp(this.interval * 0.3, 0.024, this.baseDecay);
    this.pulse *= Math.exp(-dt / decay);
    if (this.age < 0.034) this.pulse = Math.max(this.pulse, this.strength);
  }
};
// One authority for impacts. The camera follows the same K events as the diagnostic log.
var KickEnvelope = class {
  reset() {
    this.count = this.strength = this.known = this.pulse = this.gain = 0;
    this.hit = false;
    this.charge = this.sway = 1;
    this.gap = this.age = 9;
    this.interval = 0.5;
  }
  follow(events, dt) {
    this.age += dt;
    this.charge = Math.min(1, this.charge + dt / 0.19);
    this.hit = false;
    this.gain = 0;
    this.pulse *= Math.exp(-dt / clamp(this.interval * 0.3, 0.024, 0.12));
    for (const e of events) {
      if (e.kind !== "kick") continue;
      this.gap = Math.max(0.04, this.age - e.age);
      this.interval = mix(this.interval, Math.min(1, this.gap), this.gap < this.interval ? 0.5 : 0.28);
      this.age = e.age;
      this.count++;
      this.hit = true;
      this.known = e.score;
      this.strength = this.gain = Math.max(this.gain, e.force);
      this.sway = 0.3 + 0.7 * this.charge ** 1.5;
      this.charge *= 1 - 0.8 * this.sway;
    }
    if (this.age < 0.034) this.pulse = Math.max(this.pulse, this.strength);
  }
};
var Bed = class {
  constructor() {
    this.reset();
  }
  reset() {
    this.age = this.db = this.spread = this.value = 0;
  }
  step(level, reference, dt) {
    const db = 20 * Math.log10(level + 1e-7);
    if (level < reference * 0.2) this.age = 0;
    const k = this.age > 0 ? ease(dt, 0.2) : 1;
    this.spread += (Math.min((db - this.db) ** 2, 60) - this.spread) * k;
    this.db += (db - this.db) * k;
    this.age += dt;
    const still = smoothstep(0.25, 0.6, this.age) * (1 - smoothstep(1, 3, this.spread));
    this.value += (still - this.value) * ease(dt, still > this.value ? 0.12 : 0.03);
    return this.value;
  }
};
var SpectrumView = class {
  constructor(centers, width, ring = 0.026) {
    this.centers = Float32Array.from(centers);
    this.width = width;
    this.strings = new Strings(centers.map((hz) => hz < 400 ? hz : 0), ring);
    this.values = new Float32Array(this.centers.length);
    this.from = new Uint16Array(this.centers.length);
    this.to = new Uint16Array(this.centers.length);
    this.tilt = new Float32Array(this.centers.length);
    this.binWidth = 0;
  }
  read(engine) {
    const { values, centers, from, to, tilt } = this;
    if (engine.binWidth !== this.binWidth) {
      this.binWidth = engine.binWidth;
      const top = engine.linear.length - 1;
      for (let i = 0; i < centers.length; i += 1) {
        const a = centers[i] / this.width;
        const b = centers[i] * this.width;
        from[i] = clamp(Math.floor(a / this.binWidth), 1, top);
        to[i] = clamp(Math.ceil(b / this.binWidth), from[i] + 1, top);
        tilt[i] = (centers[i] / 420) ** 0.62;
      }
    }
    const { live, showRef, midRef } = engine;
    const bass = this.strings.read(engine.tones);
    for (let i = 0; i < centers.length; i += 1) {
      if (centers[i] < 400) {
        values[i] = bass[i] / showRef.value;
        continue;
      }
      let peak = 0;
      let sum = 0;
      for (let k = from[i]; k <= to[i]; k += 1) {
        const v = live[k];
        sum += v * v;
        if (v > peak) peak = v;
      }
      values[i] = (0.55 * peak + 0.45 * Math.sqrt(sum / (to[i] - from[i] + 1))) * tilt[i] / midRef.value;
    }
    return values;
  }
};
/** Sixty times a second out of whatever rate the picture has. The remainder is kept, so that 90 and 144 Hz come to 60 as well, not to 45 and 48. */
var Metronome = class {
  constructor() {
    this.reset();
  }
  /** The next call is due at once. */
  reset() {
    this.phase = TICK;
    this.span = 0;
  }
  /** The time that has really passed since the last beat if one is due now, otherwise 0. */
  step(dt) {
    this.phase += dt;
    this.span += dt;
    // A frame may come a little early without being put off to the next.
    if (this.phase < TICK - Math.min(4e-3, dt * 0.4)) return 0;
    const { span } = this;
    this.span = 0;
    this.phase -= TICK;
    // After a stall one beat stands for all that were missed.
    if (this.phase >= TICK - 1e-6) this.phase = 0;
    return span;
  }
};
/** The host's analyser smooths once per read, and the host reads it on every one of its frames, drawn here or not.
    So every read passes through here. Where reads were skipped by the frame limit, the spectrum is smoothed anew at the
    pace of the engine; undoing one step of smoothing where two went in would bend every attack. */
var Intake = class {
  constructor() {
    this.wave = this.fresh = this.seen = new Float32Array(0);
    this.bytes = new Uint8Array(0);
    this.reads = 0;
    this.reset();
  }
  /** The next spectrum is the first: nothing heard before it is taken off or mixed in. */
  reset() {
    this.steps = 0;
    this.start = true;
    this.primed = false;
    this.pure = true;
    this.single = 0;
    this.still = 0;
  }
  take(raw, dt = 0) {
    const n = raw.length;
    if (this.bytes.length !== n) {
      this.bytes = new Uint8Array(n);
      this.seen = new Float32Array(n);
      this.fresh = new Float32Array(n);
      this.wave = new Float32Array(n);
      this.reset();
    }
    const { bytes, seen, fresh } = this;
    if (this.primed) {
      let k = 0;
      while (k < n && bytes[k] === raw[k]) k += 1;
      // The same spectrum once more is no new sound. One that stays is a steady tone, or silence.
      this.still = k === n ? this.still + dt : 0;
      if (k === n && this.still < 0.05) return;
    }
    if (this.still === 0) this.reads += 1;
    bytes.set(raw);
    for (let k = 0; k < n; k += 1) {
      const x = BYTE_TO_LINEAR[raw[k]];
      fresh[k] = this.primed ? Math.max(x * 0.05, (x - SMOOTHING * seen[k]) / (1 - SMOOTHING)) : x;
      seen[k] = x;
    }
    this.primed = true;
    this.steps += 1;
  }
  /** Brings `wave` up to date. False: nothing new has come since the last time. */
  give() {
    const { wave, fresh, seen, steps } = this;
    this.steps = 0;
    if (!steps) return false;
    if (this.start) {
      this.start = false;
      this.single = 0;
      this.pure = true;
      wave.set(seen);
      return true;
    }
    this.single = steps === 1 ? this.single + 1 : 0;
    if (steps > 1) this.pure = false;
    else if (this.single > 12) this.pure = true;
    if (this.pure) wave.set(seen);
    else for (let k = 0; k < wave.length; k += 1) wave[k] = SMOOTHING * wave[k] + (1 - SMOOTHING) * fresh[k];
    return true;
  }
};
var AudioEngine = class {
  constructor(sampleRate = probeSampleRate()) {
    this.intake = new Intake();
    this.sampleRate = sampleRate;
    this.low = new LowBand();
    this.tones = new Tones();
    this.binWidth = 0;
    this.linear = new Float32Array(1024);
    this.previous = new Float32Array(1024);
    this.sharp = new Float32Array(1024);
    this.live = new Float32Array(1024);
    this.full = new Uint8Array(1024);
    this.lowRef = new Reference(0.042, 24e-4);
    this.showRef = new Reference(0.047, 28e-4);
    this.midRef = new Reference(0.024, 11e-4);
    this.highRef = new Reference(8e-3, 5e-4);
    this.totalRef = new Reference(0.075, 4e-3, { attack: 0.4, release: 40, span: 0.2 });
    this.levels = new Float32Array(BAND_NAMES.length);
    this.bands = {};
    for (const name of BAND_NAMES) {
      this.bands[name] = {
        now: 0,
        fast: new Envelope(6e-3, 0.07),
        level: new Envelope(0.03, 0.22),
        slow: new Envelope(0.6, 1.4)
      };
    }
    this.kick = new KickEnvelope();
    this.bed = new Bed();
    this.airTimes = new Float64Array(32);
    this.airFlux = new Float32Array(32*6);
    this.airRef = new Float32Array(6);
    this.hat = new Onset({ refractory: 0.045, share: 0.36, floor: 0.09, decay: 0.055 });
    this.ear = new Ear();
    this.drums = this.ear.drums = new Drums();
    this.punch = new Spring(5.2, 0.42);
    this.vigour = 0;
    this.sway = new Spring(2.4, 0.5);
    this.driveEnvelope = new Envelope(0.03, 0.42);
    this.loudEnvelope = new Envelope(0.12, 0.55);
    this.bassEnvelope = new Envelope(0.09, 0.4);
    this.presence = new Envelope(0.25, 1.1);
    this.power = new Envelope(0.15, 0.5);
    this.scaleEnvelope = new Envelope(0.03, 0.7, 0.5);
    this.airSlow = new Envelope(3.5, 3.5);
    this.density = new Envelope(0.8, 1.6);
    this.reset();
  }
  /** Called on every frame of the host, also on those that are not drawn. */
  feed(raw, dt) {
    if (isAnalyserFrame(raw)) this.intake.take(raw, dt);
    else this.intake.reset();
    this.fed = true;
  }
  reset() {
    this.time = 0;
    // Also within a frame that has been fed already: the step that follows takes its spectrum in anew.
    this.intake.reset();
    this.fed = false;
    this.signal = false;
    this.silent = 0;
    this.low.reset();
    this.tones.reset();
    this.previous.fill(0);
    this.linear.fill(0);
    for (const reference of [this.lowRef, this.showRef, this.midRef, this.highRef, this.totalRef]) reference.reset();
    this.kick.reset();
    this.hat.reset();
    this.texture=0;
    this.bed.reset();
    this.airHead=0;
    this.airTimes.fill(-9);
    this.airFlux.fill(0);
    this.airRef.fill(.02);
    this.ear.reset();
    this.drums.reset();
    this.drums.scored=false;
    this.cachedSource=false; this.analysisClock=null;
    this.fader = this.fading = this.seenAt = this.wanted = 0;
    this.moves = [];
    this.blind = 0;
    this.lead = 0;
    this.away = 0;
    this.opening = 0;
    this.thrust = 0;
    this.entry = 0;
    for (const name of BAND_NAMES) {
      const band = this.bands[name];
      band.now = 0;
      band.fast.value = band.level.value = band.slow.value = 0;
    }
    this.scale = 0.5;
    this.loud = 0;
    this.drive = 0;
    this.bassPresence = 0;
    this.lowPeak = 0;
    this.lowLevel = 0;
    this.lowBody = 0;
    this.bassShare = 1;
    this.punch.reset();
    this.vigour = 0;
    this.sway.reset();
    for (const envelope of [this.driveEnvelope, this.loudEnvelope, this.bassEnvelope, this.presence, this.power, this.airSlow, this.density]) envelope.value = 0;
    this.tension = 0;
    this.drop = 0;
    this.dropCount = 0;
    this.bassAway = 0;
    this.armedDrop = 0;
    this.flow = 0;
    this.breath = 0;
  }
  /**
   * @param {number} dt seconds since the last frame
   * @param {{ raw: Uint8Array | null, volume: number, gain: number, lowGain: number, highGain: number, beatSensitivity: number }} input
   */
  step(dt, input) {
    this.time += dt;
    const raw = input.raw;
    const analyser = isAnalyserFrame(raw);
    this.signal = Boolean(raw && raw.length);
    if (!this.fed) this.feed(raw, dt);
    this.fed = false;
    if (analyser) {
      if (this.intake.give() || this.linear.length !== raw.length) this.readAnalyser(this.intake.wave, input.volume, dt);
    }
    else if (raw && raw.length) this.readStandIn(raw);
    else this.fadeOut(dt);
    this.measure(dt, input);
    this.detect(dt, input, analyser);
    this.tones.step(this.low.live, this.showRef.value, dt, this.kick, this.blind);
    this.follow(dt);
  }
  readAnalyser(raw, volume, dt) {
    const n = raw.length;
    if (this.linear.length !== n) {
      this.linear = new Float32Array(n);
      this.previous = new Float32Array(n);
      this.sharp = new Float32Array(n);
      this.live = new Float32Array(n);
      this.full = new Uint8Array(n);
    }
    this.binWidth = this.sampleRate / (2 * n);
    this.low.configure(this.binWidth);
    const { linear, previous, sharp } = this;
    const wanted = clamp(volume, 1e-3, 1);
    if (!this.fader) this.fader = this.fading = wanted;
    if (wanted !== this.wanted) {
      this.wanted = wanted;
      this.moves.push({ at: this.time + WINDOW_LAG - dt, wanted });
    }
    let left = dt;
    while (this.moves.length && this.moves[0].at <= this.time) {
      const { at, wanted: next } = this.moves.shift();
      const rest = clamp(this.time - at, 0, left);
      this.fader = this.fading + (this.fader - this.fading) * Math.exp(-(left - rest) / FADER);
      this.fading = next;
      left = rest;
    }
    this.fader = this.fading + (this.fader - this.fading) * Math.exp(-left / FADER);
    this.seenAt = this.seenAt ? this.fader + SMOOTHING * (this.seenAt - this.fader) : this.fader;
    const scale = 1 / this.seenAt;
    const reach = Math.round(210 / this.binWidth);
    let full = 0;
    for (let k = 0; k < n; k += 1) {
      previous[k] = linear[k];
      const level = raw[k] * scale;
      linear[k] = level < CLIP_LEVEL * 0.985 ? level : CLIP_LEVEL;
      this.full[k] = level < CLIP_LEVEL * 0.985 ? 0 : 1;
      if (k > 0 && k <= reach) full += this.full[k];
    }
    this.blind = full / reach;
    this.low.update(linear, CLIP_LEVEL);
    const { recovered, bins } = this.low;
    for (let k = 0; k < bins; k += 1) linear[k] = recovered[k];
    const { live } = this;
    for (let k = 0; k < n; k += 1) {
      const least = linear[k] * 0.05;
      const x = (linear[k] - SMOOTHING * previous[k]) / (1 - SMOOTHING);
      sharp[k] = x > least ? x : least;
      const y = 2 * linear[k] - previous[k];
      live[k] = y > least ? y : least;
    }
  }
  /** The preview's 64 values, low to high: spread them over the axis so every style still moves. */
  readStandIn(raw) {
    const { linear, previous, sharp, live } = this;
    this.binWidth = this.sampleRate / (2 * linear.length);
    this.low.configure(this.binWidth);
    for (let k = 0; k < linear.length; k += 1) {
      previous[k] = linear[k];
      const hz = Math.max(20, k * this.binWidth);
      const x = clamp(Math.log(hz / 20) / Math.log(800)) * (raw.length - 1);
      const i = Math.min(raw.length - 2, x | 0);
      const v = (raw[i] + (raw[i + 1] - raw[i]) * (x - i)) / 255;
      linear[k] = v * v * 0.1 * (90 / (90 + hz)) ** 0.75;
      sharp[k] = live[k] = linear[k];
    }
    this.low.update(linear, 1);
  }
  fadeOut(dt) {
    const keep = Math.exp(-dt / 0.09);
    const { linear, previous, sharp, live } = this;
    this.binWidth ||= this.sampleRate / (2 * linear.length);
    this.low.configure(this.binWidth);
    for (let k = 0; k < linear.length; k += 1) {
      linear[k] *= keep;
      previous[k] = linear[k];
      sharp[k] = live[k] = linear[k];
    }
    this.low.fade(keep);
  }
  bandLevel(from, to) {
    const { linear, binWidth } = this;
    const a = clamp(Math.round(from / binWidth), 1, linear.length - 2);
    const b = clamp(Math.round(to / binWidth), a + 1, linear.length - 1);
    let sum = 0;
    for (let k = a; k < b; k += 1) sum += linear[k] * linear[k];
    return Math.sqrt(sum);
  }
  measure(dt, input) {
    const { bands, low } = this;
    let lowPeak = 0;
    let showPeak = 0;
    let lowBody = 0;
    for (let hz = 28; hz <= 320; hz += 4) {
      const v = low.at(hz);
      if (hz <= 200) {
        if (v > lowPeak) lowPeak = v;
        const fresh = low.show(hz);
        if (fresh > showPeak) showPeak = fresh;
      }
      if (hz < CHIRP_SPLIT && v > lowBody) lowBody = v;
    }
    this.lowBody = lowBody;
    const mid = this.bandLevel(400, 2600) * 0.42;
    const high = this.bandLevel(2600, 15e3) * 0.3;
    const still = !this.signal;
    if (!still) {
      this.lowRef.step(lowPeak, dt);
      this.showRef.step(showPeak, dt);
      this.midRef.step(mid, dt);
      this.highRef.step(high, dt);
    }
    this.lowPeak = lowPeak;
    this.lowLevel = lowPeak / this.lowRef.value;
    this.bassShare += (smoothstep(0.3, 1, this.lowRef.peak / Math.max(this.midRef.peak, 1e-6)) - this.bassShare) * ease(dt, 1.5);
    const stand = 1 - this.bassShare;
    const leadNow = Math.max(lowPeak / this.lowRef.value, stand * mid / this.midRef.value);
    const lead = Math.max(lowPeak / this.lowRef.peak, 0.8 * stand * mid / this.midRef.peak);
    this.away = this.lowLevel < 0.42 ? this.away + dt : 0;
    const open = smoothstep(0.03, 0.06, this.away) * smoothstep(0.55, 0.25, this.lowLevel) * smoothstep(0.35, 0.8, mid / this.midRef.value);
    this.opening += (open - this.opening) * ease(dt, open > this.opening ? 0.012 : 0.03);
    const lowGain = input.gain * input.lowGain;
    const highGain = input.gain * input.highGain;
    const values = this.levels;
    values[0] = this.bandLevel(BAND_EDGES[0], BAND_EDGES[1]) / (this.lowRef.value * 1.5) * lowGain;
    values[1] = this.bandLevel(BAND_EDGES[1], BAND_EDGES[2]) / (this.lowRef.value * 1.5) * lowGain;
    values[2] = this.bandLevel(BAND_EDGES[2], BAND_EDGES[3]) / (this.lowRef.value * 0.9) * input.gain;
    values[3] = this.bandLevel(BAND_EDGES[3], BAND_EDGES[4]) * 0.42 / this.midRef.value * input.gain;
    values[4] = this.bandLevel(BAND_EDGES[4], BAND_EDGES[5]) * 0.34 / this.highRef.value * highGain;
    values[5] = this.bandLevel(BAND_EDGES[5], BAND_EDGES[6]) * 0.55 / this.highRef.value * highGain;
    for (let i = 0; i < BAND_NAMES.length; i += 1) {
      const band = bands[BAND_NAMES[i]];
      band.now = softLimit(values[i]);
      band.fast.step(band.now, dt);
      band.level.step(band.now, dt);
      band.slow.step(band.now, dt);
    }
    const total = Math.sqrt(lowPeak * lowPeak + (mid * 2.2) ** 2 + (high * 3) ** 2);
    if (!still) this.totalRef.step(total, dt);
    const db = 20 * Math.log10((total + 1e-6) / Math.max(this.totalRef.value, this.totalRef.peak * 0.8));
    this.loudEnvelope.step(still ? 0 : smoothstep(-30, -2, db), dt);
    this.loud = this.loudEnvelope.value;
    const bassNow = clamp(leadNow * lowGain);
    this.bassEnvelope.step(bassNow, dt);
    this.presence.step(smoothstep(0.16, 0.7, lowPeak / this.lowRef.peak), dt);
    this.bassPresence = this.presence.value;
    this.scale = this.scaleEnvelope.step(mix(0.5, 1, smoothstep(0.12, 0.7, lead)), dt);
    this.lead = lead;
    if (this.entry > 0) {
      this.power.value += (smoothstep(0.15, 1.05, lead) - this.power.value) * Math.max(0, ease(dt, 0.035) * this.entry);
      this.loudEnvelope.value = this.loud = Math.max(this.loud, this.entry * smoothstep(0.3, 0.9, lead));
    }
    const power = this.power.step(smoothstep(0.15, 1.05, lead), dt);
    const force = (0.72 * smoothstep(0.06, 0.55, bassNow) + 0.28) * this.loud * mix(0.25, 1, power);
    this.driveEnvelope.step(still ? 0 : force ** 1.4, dt);
    this.drive = this.driveEnvelope.value;
  }
  /**
   * Light for the background, 0..1. `bass` says whether the bass carries it at this moment, each style in its
   * own way; it counts as much as the song's own strength is there. `rest` is what remains in a loud passage
   * while the bass is silent. Songs without a bass, and listeners who asked for less flashing, get the slow
   * measure instead.
   */
  lightOf(bass, rest, flash) {
    const slow = clamp(this.drive * 1.1);
    const struck = clamp(bass) * this.power.value;
    return mix(slow, struck + (1 - struck) * rest * this.drive, this.bassShare * Math.min(1, flash));
  }
  // Sample on the training clock. Keep visual spectra at display rate.
  sampleDrums(dt) {
    const {binWidth,ear,drums,intake}=this;
    const n=this.linear.length;
    if(this.listenPrev?.length!==n) {
      this.listenLow=new LowBand();
      this.listenLow.configure(binWidth);
      this.listenPrev=new Float32Array(n);
      this.listenSharp=new Float32Array(n);
      this.listenWave=new Float32Array(n);
      this.listenFull=new Uint8Array(n);
      this.analysisClock=null;
    }
    const reset=this.analysisClock===null || dt>.075;
    if(reset){
      this.listenPrev.fill(0);
      this.listenLow.reset();
      this.analysisClock=0;
      this.modelPure=true;
    } else {
      this.analysisClock+=dt;
      if(this.analysisClock<TICK-.001)return;
      this.analysisClock-=TICK;
      if(this.analysisClock>=TICK-.000001)this.analysisClock=0;
    }
    // Reverse smoothing once per host read. Reapply it once per model tick,
    // before recovering clipped bass bins. Never reuse the visual reconstruction.
    const linear=this.listenWave, full=this.listenFull;
    const scale=1/Math.max(.001,this.seenAt);
    if (!reset && intake.reads-this.lastReads>1) this.modelPure=false;
    this.lastReads=intake.reads;
    for(let i=0;i<n;i++){
      const value=this.modelPure ? intake.seen[i]*scale :
        linear[i]*SMOOTHING + (1-SMOOTHING)*intake.fresh[i]*scale;
      full[i]=value>=CLIP_LEVEL*.985 ? 1 : 0;
      linear[i]=full[i]?CLIP_LEVEL:value;
    }
    const listener=this.listenLow;
    this.modelTicks=(this.modelTicks||0)+1;
    for(let i=0;i<listener.bins;i++)this.listenSharp[i]=Math.min(CLIP_LEVEL,linear[i]);
    listener.update(this.listenSharp,CLIP_LEVEL);
    const sharp=this.listenSharp, prev=this.listenPrev;
    let sub=0,mid=0,high=0,top=0,body=0, shellEnergy=0, noiseEnergy=0;
    for(let i=0;i<linear.length;i++){
      const x=i<listener.bins?listener.recovered[i]:linear[i];
      sharp[i]=Math.max(.05*x,(x-SMOOTHING*prev[i])/(1-SMOOTHING));
      prev[i]=x;
      const hz=i*binWidth;
      if(hz>=145 && hz<330) shellEnergy+=sharp[i]*sharp[i];
      if(hz>=1600 && hz<9000) noiseEnergy+=sharp[i]*sharp[i];
      if(hz<115)sub=Math.max(sub,x);
      else if(hz<310)body=Math.max(body,x);
      else if(hz<900)mid=Math.max(mid,x);
      else if(hz<3200)high=Math.max(high,x);
      else if(hz<14000)top=Math.max(top,x);
    }
    const tone=Math.max(sub,body)>.0008 && top<.00006 && (high<.000115 || (high<.00024 && sub>1.15*body)) && (mid<.16*Math.max(sub,body) || sub>body*1.22);
    const upper = Math.max(linear[Math.round(94/binWidth)],linear[Math.round(117/binWidth)],linear[Math.round(141/binWidth)]);
    const lower = Math.max(linear[Math.round(47/binWidth)],linear[Math.round(70/binWidth)]);
    const previous = drums.pitchHead;
    drums.pitchHead = upper > .002 && upper > lower*1.10 ? upper : 0;
    drums.falling = tone && previous > 0 && lower > .004 && lower > previous*.56 && lower > upper*.61 && lower > drums.lastLow*1.45;
    drums.lastLow=lower;
    drums.tone=tone && !drums.falling;
    const subClipped = full[Math.round(47/binWidth)] && full[Math.round(70/binWidth)];
    drums.clipped = subClipped ? drums.clipped + 1 : 0;
    drums.masked = drums.clipped>=3 && shellEnergy < Math.max(.00055,drums.shellPeak*.105);
    drums.shellPeak=Math.max(shellEnergy,drums.shellPeak*.98);
    drums.shellRise = shellEnergy > .00002 && shellEnergy > drums.lastShell*1.8 &&
      noiseEnergy > .000008 && noiseEnergy > drums.lastNoise*1.55;
    drums.lastNoise=noiseEnergy;
    drums.lastShell=shellEnergy;
    drums.layer=sub>.003 && top>.00055 && sub>top*4 && body>top*3;
    ear.look(dt>.026 ? Math.min(dt,2*TICK) : TICK,listener,sharp,full,binWidth);
  }
  detect(dt, input, analyser) {
    const s = input.beatSensitivity;
    const drums=this.drums;
    if (this.cachedSource && !drums.scored) {
      this.ear.reset();
      const count=drums.pump.count;
      drums.reset();
      drums.pump.count=count;
    }
    this.cachedSource=drums.scored;
    if (!analyser && !drums.scored && this.analysisClock!==null) {
      this.ear.reset();
      drums.pitchHead=drums.lastLow=drums.clipped=drums.shellPeak=0;
      drums.lastNoise=drums.lastShell=Infinity;
      for(const net of drums.nets)net.state.fill(0);
      drums.kick.reset();
      drums.snare.reset();
    }
    if(drums.scored || !analyser)this.analysisClock=null;
    else this.sampleDrums(dt);
    this.vigour += (this.drive - this.vigour) * ease(dt, 0.6);
    drums.step(dt, this.vigour * 1.4, s, analyser);
    this.kick.follow(drums.struck, dt);
    const flat=this.bed.step(this.lowBody,this.lowRef.value,dt);
    const held=this.kick.age<.4 ? flat*(1-smoothstep(.13,.22,this.kick.interval)) : 0;
    this.texture+=(held-this.texture)*ease(dt,.15);
    // Treble texture affects the bars only, never the beat clock.
    this.hat.step(this.trebleRise(dt),analyser,s,dt);
    this.density.step(drums.hit || this.hat.hit ? 1 / Math.max(dt, 8e-3) / 12 : 0, dt);
  }
  trebleRise(dt) {
    const {airFlux,airTimes,airRef,binWidth,sharp}=this;
    let back=this.airHead;
    while(this.time-airTimes[back]<.027 && back!==((this.airHead+1)&31)) back=(back+31)&31;
    const head=this.airHead=(this.airHead+1)&31;
    airTimes[head]=this.time;
    const attack=ease(dt,.4),release=Math.exp(-dt/9);
    let rise=0;
    for(let b=0;b<6;b++){
      const from=clamp(Math.round(AIR_EDGES[b]/binWidth),1,sharp.length-2);
      const to=clamp(Math.round(AIR_EDGES[b+1]/binWidth),from+1,sharp.length-1);
      let sum=0;
      for(let i=from;i<to;i++)sum+=sharp[i]*sharp[i];
      const level=Math.sqrt(sum/(to-from));
      const ref=airRef[b]=Math.max(.0004,level>airRef[b]?mix(airRef[b],level,attack):airRef[b]*release);
      const value=Math.log1p(9*level/ref);
      airFlux[head*6+b]=value;
      rise+=Math.max(0,value-airFlux[back*6+b]);
    }
    return rise/6;
  }
  follow(dt) {
    const { kick, bands } = this;
    if (kick.hit) this.thrust = 0;
    const own = kick.age < 0.09 ? kick.known * smoothstep(0.35, 0.85, this.lead) : 0;
    this.thrust = Math.max(this.drive, this.thrust * (kick.age < 0.09 ? 1 : 0), 0.95 * own);
    this.entry = Math.max(own, this.entry * Math.exp(-dt / 0.12) - (kick.age > 0.3 ? 1 : 0));
    const air = 0.5 * bands.highMid.level.value + 0.5 * bands.mid.level.value;
    this.airSlow.step(air, dt);
    const rising = clamp((air - this.airSlow.value) * 4);
    const away = 1 - smoothstep(0.25, 0.6, this.bassPresence);
    this.bassAway = away > 0.5 ? this.bassAway + dt : Math.max(0, this.bassAway - dt * 6);
    const target = away * clamp(0.18 + rising * 0.7 + clamp(this.density.value - 0.35) * 0.9) * smoothstep(0.25, 0.6, this.loud);
    this.tension += (target - this.tension) * ease(dt, target > this.tension ? 2.2 : 0.5);
    this.drop *= Math.exp(-dt / 0.85);
    if (kick.age < 0.12 && this.armedDrop > 1.8 && this.lowBody > this.lowRef.peak * 0.46) {
      const force = clamp(0.45 + this.tension * 0.6 + clamp((this.armedDrop - 1.8) / 8) * 0.35);
      if (force > this.drop + 0.2) {
        this.drop = force;
        this.dropCount += 1;
      }
      this.armedDrop = 0;
      this.tension *= 0.2;
    }
    this.armedDrop = this.bassPresence < 0.35 ? this.armedDrop + dt : Math.max(0, this.armedDrop - dt * 0.4);
    const x = kick.age / clamp(kick.interval * 0.27, 0.035, 0.074);
    const swell = x * Math.exp(1 - x);
    this.breath = kick.count ? kick.strength * (swell * swell - 0.4 * Math.exp(-kick.age / 0.5)) : 0;
    if (kick.gain > 0) this.punch.kick((kick.hit ? 9 : 0) + 13 * kick.gain);
    this.punch.step(0, dt);
    this.sway.step(kick.pulse * 0.6 + bands.sub.level.value * 0.4, dt);
    this.flow += dt * (0.12 + 0.5 * this.loud + 0.8 * kick.pulse * this.bassPresence + 1.2 * this.drop);
  }
};

// src/audio/demo-signal.js
var BINS = 1024;
var BPM = 174;
var NOTES = [0, 7, 12, 15, 19, 12, 10, 7, 3, 10, 15, 22, 19, 15, 12, 10];
var magnitude = new Float32Array(BINS);
var bytes = new Uint8Array(BINS);
var tone = (hz, level, width) => {
  const at = hz / width;
  for (let k = Math.max(0, Math.floor(at) - 3); k <= at + 3 && k < BINS; k += 1) magnitude[k] = Math.hypot(magnitude[k], level * blackmanLobe(k - at));
};
var demoFrame = (time, sampleRate = 48e3) => {
  const width = sampleRate / (2 * BINS);
  const beat = time * BPM / 60;
  const bar = Math.floor(beat / 4) % 8;
  const within = beat % 1 * (60 / BPM);
  const rest = bar === 7 && beat % 4 > 2;
  for (let k = 0; k < BINS; k += 1) magnitude[k] = magnitude[k] * 0.6 + 16e-5 * (60 / (60 + k)) * (0.6 + 0.4 * Math.sin(k * 12.9898 + Math.floor(time * 60) * 78.2)) ** 2;
  if (!rest) {
    const hz = 47 + 210 * Math.exp(-within / 0.03);
    const level = 0.12 * Math.min(1, within / 4e-3) * (within > 0.29 ? Math.exp(-(within - 0.29) / 0.012) : 0.62 + 0.38 * Math.exp(-within / 0.09));
    tone(hz, level, width);
    tone(hz * 2, level * 0.24, width);
    tone(hz * 3, level * 0.11, width);
    const click = Math.exp(-within / 8e-3) * 6e-3;
    for (let k = 20; k < 500; k += 1) magnitude[k] += click * (40 / (40 + k));
  }
  const half = (beat + 0.5) % 1 * 60 / BPM;
  const hat = Math.exp(-half / 0.035) * 16e-4;
  for (let k = 240; k < 700; k += 1) magnitude[k] += hat * (0.5 + 0.5 * Math.sin(k * 7.7 + Math.floor(time * 60)) ** 2);
  const step = Math.floor(beat * 4);
  const age = beat * 4 % 1 * (15 / BPM);
  const note = 220 * 2 ** ((NOTES[step % 16] + [0, 0, -4, -4, 3, 3, -2, -2][bar]) / 12);
  for (let h = 1; h < 7; h += 1) tone(note * h, 0.02 / h * Math.min(1, age / 0.03) * Math.exp(-age / 0.12), width);
  const scale = 255 / (MAX_DB - MIN_DB);
  for (let k = 0; k < BINS; k += 1) bytes[k] = Math.max(0, Math.min(255, (20 * Math.log10(magnitude[k] + 1e-9) - MIN_DB) * scale));
  return bytes;
};

// src/art/palette.js
var toLinear = (c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
var toGamma = (c) => c <= 31308e-7 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
var rgbToOklch = (r, g, b) => {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), (Math.atan2(B, A) * 180 / Math.PI + 360) % 360];
};
var oklabToRgb = (L, A, B) => {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  ];
};
var oklch = (L, C, h) => {
  const angle = h * Math.PI / 180;
  let low = 0;
  let high = C;
  let best = oklabToRgb(L, 0, 0);
  const inside = (rgb) => rgb.every((c) => c >= -2e-3 && c <= 1.002);
  const full = oklabToRgb(L, C * Math.cos(angle), C * Math.sin(angle));
  if (inside(full)) best = full;
  else {
    for (let i = 0; i < 14; i += 1) {
      const middle = (low + high) / 2;
      const rgb = oklabToRgb(L, middle * Math.cos(angle), middle * Math.sin(angle));
      if (inside(rgb)) {
        low = middle;
        best = rgb;
      } else high = middle;
    }
  }
  return best.map((c) => clamp(toGamma(clamp(c))));
};
var parseColor = /* @__PURE__ */ (() => {
  let probe = null;
  return (color, fallback = "#4adedf") => {
    if (typeof document === "undefined") return [0.3, 0.87, 0.87];
    probe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    probe.fillStyle = fallback;
    probe.fillStyle = color || fallback;
    const text = probe.fillStyle;
    if (text.startsWith("#")) return [1, 3, 5].map((i) => parseInt(text.slice(i, i + 2), 16) / 255);
    const parts = text.match(/[\d.]+/g) ?? ["74", "222", "223"];
    return parts.slice(0, 3).map((part) => Number(part) / 255);
  };
})();
var BLUE = 268;
var pairFor = (hue) => {
  const away = (hue - BLUE + 540) % 360 - 180;
  const towards = away > 0 ? -1 : 1;
  const step = Math.min(40, Math.abs(away));
  const halo = hue + towards * step;
  return { halo: (halo + 360) % 360, accent: (halo - towards * 52 + 360) % 360 };
};
var paletteFromHue = (hue, chroma = 1) => {
  const { halo, accent } = pairFor(hue);
  return {
    hue,
    accent: oklch(0.85, 0.15 * chroma, accent),
    glow: oklch(0.56, 0.25 * chroma, halo),
    deep: oklch(0.36, 0.23 * chroma, halo),
    mist: oklch(0.62, 0.09 * chroma, halo)
  };
};
var STYLE_HUES = { prism: 250 };
var paletteFromColor = (color, style) => {
  const [r, g, b] = parseColor(color);
  const [, C, h] = rgbToOklch(r, g, b);
  return C < 0.025 ? paletteFromHue(STYLE_HUES[style], 0.45) : paletteFromHue(h, clamp(0.55 + C * 4, 0.6, 1.1));
};
var analyseCover = (pixels, size) => {
  const hues = new Float32Array(72);
  const n = size * size;
  const luma = new Float32Array(n);
  let sum = 0;
  let colorful = 0;
  for (let i = 0; i < n; i += 1) {
    const r = pixels[4 * i] / 255;
    const g = pixels[4 * i + 1] / 255;
    const b = pixels[4 * i + 2] / 255;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    luma[i] = y;
    sum += y;
    const [L, C, h] = rgbToOklch(r, g, b);
    if (C < 0.03 || L < 0.12) continue;
    const weight = C ** 1.7 * clamp((L - 0.1) * 2.4) * clamp((1.02 - L) * 5);
    colorful += weight;
    const slot = h / 5;
    const a = Math.floor(slot) % 72;
    hues[a] += weight * (1 - slot % 1);
    hues[(a + 1) % 72] += weight * (slot % 1);
  }
  const mean = sum / n;
  const sorted = luma.sort();
  const bright = sorted[Math.floor(n * 0.94)];
  let best = -1;
  let hue = 0;
  for (let i = 0; i < 72; i += 1) {
    let around = 0;
    for (let k = -4; k <= 4; k += 1) around += hues[(i + k + 72) % 72] * Math.exp(-(k * k) / 7);
    if (around > best) {
      best = around;
      hue = i * 5;
    }
  }
  const strength = colorful / n;
  return { hue, strength, mean, bright };
};
var paletteFromCover = (analysis, style) => {
  if (!analysis || analysis.strength < 9e-4) return paletteFromHue(STYLE_HUES[style], analysis ? 0.42 : 1);
  return paletteFromHue(analysis.hue, clamp(0.7 + analysis.strength * 26, 0.72, 1.08));
};
var mixColor = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
var css = (c, alpha = 1) => `rgba(${c.map((v) => Math.round(v * 255)).join(",")},${alpha})`;

// src/art/cover.js
var PATIENCE = 420;
var SHARP = 1024;
var SOFT = 640;
var PROBE = 48;
var hashText = (text) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
};
var paintPlaceholder = (seedText, hue) => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 768;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  const seed = hashText(seedText || "pulse");
  const rnd = (i) => hash(i + seed * 997);
  const colors = paletteFromHue((hue + (rnd(1) - 0.5) * 70 + 360) % 360);
  g.scale(768, 768);
  const base = g.createLinearGradient(0, 0, 1, 1);
  base.addColorStop(0, "#04060d");
  base.addColorStop(0.5, css(colors.deep));
  base.addColorStop(1, "#030409");
  g.fillStyle = base;
  g.fillRect(0, 0, 1, 1);
  g.globalCompositeOperation = "lighter";
  const tilt = -0.9 + rnd(2) * 1.8;
  for (let layer2 = 0; layer2 < 3; layer2 += 1) {
    const phase = rnd(3 + layer2) * 6.28;
    const lift = 0.3 + rnd(7 + layer2) * 0.4;
    for (let i = 0; i < 46; i += 1) {
      const t = i / 45;
      g.beginPath();
      for (let j = 0; j <= 72; j += 1) {
        const u = j / 72;
        const fold = Math.exp(-((u - 0.5 - 0.22 * Math.sin(phase + t * 2.4)) ** 2) / 0.03);
        const y = lift + (t - 0.5) * 0.36 * (1 - 0.75 * fold) - fold * (0.2 + 0.09 * layer2) + tilt * (u - 0.5) * 0.34 + 0.025 * Math.sin(u * 9 + phase + t * 5);
        if (j) g.lineTo(u * 1.1 - 0.05, y);
        else g.moveTo(-0.05, y);
      }
      const edge = Math.abs(t - 0.5) * 2;
      g.lineWidth = 16e-4 + 4e-3 * (1 - edge) * rnd(i + layer2 * 50);
      g.strokeStyle = css(i % 9 === 0 ? [1, 1, 1] : layer2 === 1 ? colors.accent : colors.glow, (0.1 + 0.55 * (1 - edge)) * (i % 9 === 0 ? 0.8 : 0.5));
      g.stroke();
    }
  }
  const light = g.createRadialGradient(0.35 + rnd(20) * 0.4, 0.3 + rnd(21) * 0.3, 0, 0.5, 0.45, 0.62);
  light.addColorStop(0, css(colors.accent, 0.34));
  light.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = light;
  g.fillRect(0, 0, 1, 1);
  return canvas;
};
var CoverArt = class {
  constructor(renderer, style, hue, onChange) {
    this.renderer = renderer;
    this.style = style;
    this.hue = hue;
    this.onChange = onChange;
    this.request = 0;
    this.key = null;
    this.current = null;
    this.previous = null;
    this.fade = 1;
    this.foreignUrl = null;
    this.blur = renderer.program("cover-blur", FULLSCREEN, `
in vec2 vUv;
uniform sampler2D uSource;
uniform vec2 uStep;
void main() {
  vec2 uv = vUv;
  vec4 sum = texture(uSource, uv) * 0.2270270270;
  sum += (texture(uSource, uv + uStep * 1.3846153846) + texture(uSource, uv - uStep * 1.3846153846)) * 0.3162162162;
  sum += (texture(uSource, uv + uStep * 3.2307692308) + texture(uSource, uv - uStep * 3.2307692308)) * 0.0702702703;
  outColor = sum;
}`);
  }
  /** `url` null means the song has no cover. */
  load(url, seedText) {
    const key = url || `none:${seedText}`;
    if (key === this.key) return;
    this.key = key;
    this.request += 1;
    const request = this.request;
    this.foreignUrl = null;
    clearTimeout(this.timer);
    const mine = () => request === this.request && this.renderer;
    const fallback = () => {
      clearTimeout(this.timer);
      if (mine()) this.accept(paintPlaceholder(seedText, this.hue), true);
    };
    if (!url) {
      if (this.current) this.timer = setTimeout(fallback, PATIENCE);
      else fallback();
      return;
    }
    if (!this.current) {
      this.timer = setTimeout(() => {
        if (mine() && !this.current) this.accept(paintPlaceholder(seedText, this.hue), true);
      }, PATIENCE);
    }
    const attempt = (cors) => {
      const image = new Image();
      if (cors) image.crossOrigin = "anonymous";
      image.decoding = "async";
      image.onload = () => {
        if (!mine()) return;
        if (!image.naturalWidth) {
          fallback();
          return;
        }
        if (!cors) this.foreignUrl = url;
        if (cors) {
          clearTimeout(this.timer);
          // Unpacked beside the main thread, so that a change of song does not hold up a frame.
          const show = () => {
            if (mine()) this.take(image, mine);
          };
          if (image.decode) image.decode().then(show, show);
          else show();
        } else fallback();
      };
      image.onerror = () => {
        if (!mine()) return;
        if (cors) attempt(false);
        else fallback();
      };
      image.src = url;
    };
    if(this.current)this.timer=setTimeout(()=>{if(mine())attempt(true);},85);
    else attempt(true);
  }
  /** Cut to size beside the main thread as well: a large cover drawn small takes longer than several frames. Then one step for each frame. */
  async take(image, mine) {
    const pause = () => new Promise((resolve) => setTimeout(resolve, 24)), side = Math.min(image.naturalWidth, image.naturalHeight), size = Math.min(this.eco?704:SHARP, side);
    let small=image;
    await pause();
    if(!mine())return;
    try {
      if(side>size || image.naturalWidth!==image.naturalHeight)
        small=await createImageBitmap(image,Math.round((image.naturalWidth-side)/2),Math.round((image.naturalHeight-side)/2),side,side,{resizeWidth:size,resizeHeight:size,resizeQuality:"high"});
    } catch {}
    if (!mine()) return small.close?.();
    await pause();
    if(!mine())return small.close?.();
    const ready = timed("cover", () => this.prepare(small));
    small.close?.();
    await pause();
    if (mine()) timed("cover", () => this.accept(small, false, ready));
  }
  /** The square cut, on a canvas, and what its colours say. */
  prepare(source) {
    const width = source.naturalWidth || source.width;
    const height = source.naturalHeight || source.height;
    const side = Math.min(width, height);
    const size = Math.min(this.eco?704:SHARP, side);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.imageSmoothingQuality = "high";
    context.drawImage(source, (width - side) / 2, (height - side) / 2, side, side, 0, 0, size, size);
    let analysis = null;
    try {
      const probe = document.createElement("canvas");
      probe.width = probe.height = PROBE;
      const small = probe.getContext("2d", { willReadFrequently: true });
      small.imageSmoothingQuality = "high";
      small.drawImage(canvas, 0, 0, PROBE, PROBE);
      analysis = analyseCover(small.getImageData(0, 0, PROBE, PROBE).data, PROBE);
    } catch {
      analysis = null;
    }
    return { canvas, analysis };
  }
  accept(source, placeholder, ready = this.prepare(source)) {
    const { renderer } = this, { gl } = renderer, { canvas, analysis } = ready;
    const sharp = renderer.createTexture();
    try {
      renderer.upload(sharp, canvas, { mipmap: true });
    } catch {
      renderer.deleteTexture(sharp);
      if (!placeholder) this.accept(paintPlaceholder(this.key, this.hue), true);
      return;
    }
    const soft = renderer.createTarget();
    const work = renderer.createTarget();
    const side=this.eco?352:SOFT;
    soft.resize(side,side);
    work.resize(side,side);
    renderer.blend("none");
    let from = sharp;
    for (const radius of [0.8, 1.35]) {
      renderer.to(work);
      let u = renderer.use(this.blur);
      renderer.bind(0, from);
      u.uSource(0);
      u.uStep([radius / side, 0]);
      renderer.fullscreen();
      renderer.to(soft);
      u = renderer.use(this.blur);
      renderer.bind(0, work.texture);
      u.uStep([0, radius / side]);
      renderer.fullscreen();
      from = soft.texture;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.drop(work);
    this.release(this.previous);
    this.previous = this.current;
    this.current = { sharp, soft, analysis, placeholder };
    this.fade = this.previous ? 0 : 1;
    this.onChange?.(this.current);
  }
  drop(target) {
    const at = this.renderer.targets.indexOf(target);
    if (at >= 0) this.renderer.targets.splice(at, 1);
    target.dispose();
  }
  release(entry) {
    if (!entry) return;
    this.renderer.deleteTexture(entry.sharp);
    this.drop(entry.soft);
  }
  step(dt) {
    if (this.fade >= 1) return;
    this.fade = Math.min(1, this.fade + dt / 0.9);
    if (this.fade >= 1) {
      this.release(this.previous);
      this.previous = null;
    }
  }
  /** Makes any pending load arrive nowhere. */
  dispose() {
    clearTimeout(this.timer);
    this.request += 1;
    this.renderer = null;
  }
};

var archivo_data = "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";
// src/art/type.js
var FACE = "Shardlight Display";
var COVERED = /[ -~¡-ÿıŒœ–—‘’“”•…€™]/;
var KANA = /[\u3040-\u30ff\uff66-\uff9d]/;
var HANGUL = /[\uac00-\ud7af\u1100-\u11ff]/;
var WIDE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f\u{20000}-\u{3ffff}]/u;
var CHINESE = '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC","Noto Sans SC",sans-serif';
var JAPANESE = '"Hiragino Sans","Hiragino Kaku Gothic ProN","Yu Gothic","Noto Sans CJK JP","Noto Sans JP",sans-serif';
var KOREAN = '"Apple SD Gothic Neo","Malgun Gothic","Noto Sans CJK KR",sans-serif';
var OTHER = '"Avenir Next","Helvetica Neue",Arial,"Noto Sans",sans-serif';
var face = null;
var loadFace = () => {
  if (typeof FontFace === "undefined" || !globalThis.document?.fonts) return Promise.resolve(false);
  if (!face) {
    const bytes2 = Uint8Array.from(atob(archivo_data), (c) => c.charCodeAt(0));
    const loading = new FontFace(FACE, bytes2.buffer, { weight: "100 900", stretch: "62% 125%" });
    face = { font: loading, ready: loading.load().then((font) => {
      document.fonts.add(font);
      return true;
    }, () => false) };
  }
  return face.ready;
};
var releaseFace = () => {
  if (face) document.fonts.delete(face.font);
  face = null;
};
var segmenter = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(void 0, { granularity: "grapheme" }) : null;
var graphemes = (text) => segmenter ? Array.from(segmenter.segment(text), (s) => s.segment) : Array.from(text);
var measureContext = null;
var measurer = () => {
  measureContext ??= document.createElement("canvas").getContext("2d");
  return measureContext;
};
var shape = (text, size, weight, tracking) => {
  const japanese = KANA.test(text);
  const context = measurer();
  const runs = [];
  let current = null;
  for (const piece of graphemes(text)) {
    const kind = COVERED.test(piece) && piece.length === 1 ? "latin" : HANGUL.test(piece) ? "korean" : WIDE.test(piece) || KANA.test(piece) ? "wide" : "other";
    if (!current || current.kind !== kind) {
      current = { kind, text: "" };
      runs.push(current);
    }
    current.text += piece;
  }
  let width = 0;
  for (const run of runs) {
    if (run.kind === "latin") {
      run.font = `${weight} expanded ${size}px "${FACE}",${OTHER}`;
      run.stretch = 1;
      run.space = tracking * size;
      run.rise = 0;
    } else {
      const family = run.kind === "korean" ? KOREAN : run.kind === "other" ? OTHER : japanese ? JAPANESE : CHINESE;
      const heavier = Math.min(900, weight + 100);
      run.font = `${heavier} ${size * 0.9}px ${family}`;
      run.stretch = run.kind === "other" ? 1.04 : 1.07;
      run.space = (tracking + 0.035) * size;
      run.rise = run.kind === "wide" ? 0.045 * size : 0;
    }
    context.font = run.font;
    run.count = graphemes(run.text).length;
    run.width = context.measureText(run.text).width * run.stretch + run.count * run.space;
    width += run.width;
  }
  return { runs, width, size };
};
var drawLine = (context, line, x, y) => {
  let pen = x;
  for (const run of line.runs) {
    context.save();
    context.font = run.font;
    context.textBaseline = "alphabetic";
    context.textAlign = "left";
    context.translate(pen, y - run.rise);
    context.scale(run.stretch, 1);
    if (run.space && "letterSpacing" in context) {
      context.letterSpacing = `${run.space / run.stretch}px`;
      context.fillText(run.text, 0, 0);
    } else if (run.space) {
      let at = 0;
      for (const piece of graphemes(run.text)) {
        context.fillText(piece, at, 0);
        at += context.measureText(piece).width + run.space / run.stretch;
      }
    } else context.fillText(run.text, 0, 0);
    context.restore();
    pen += run.width;
  }
};
var truncate = (text, size, weight, tracking, width) => {
  const pieces = graphemes(text);
  let low = 0;
  let high = pieces.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (shape(`${pieces.slice(0, middle).join("").trimEnd()}…`, size, weight, tracking).width <= width) low = middle;
    else high = middle - 1;
  }
  return shape(`${pieces.slice(0, low).join("").trimEnd()}…`, size, weight, tracking);
};
var breakInTwo = (text) => {
  const pieces = graphemes(text);
  const middle = pieces.length / 2;
  let best = -1;
  let cost = Infinity;
  for (let i = 1; i < pieces.length; i += 1) {
    const before = pieces[i - 1];
    const natural = /[\s/・·,、&+)\]】』」~〜-]/.test(before) || /[([【『「]/.test(pieces[i]);
    const wide = WIDE.test(before) || KANA.test(before);
    const c = Math.abs(i - middle) / pieces.length + (natural ? 0 : wide ? 0.16 : 0.6);
    if (c < cost) {
      cost = c;
      best = i;
    }
  }
  return best < 0 ? [text, ""] : [pieces.slice(0, best).join("").trim(), pieces.slice(best).join("").trim()];
};
var setText = (text, { size, min, width, weight = 500, tracking = 0, lines = 1 }) => {
  const clean = String(text ?? "").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\ufeff]+/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return { lines: [], size, width: 0 };
  const natural = shape(clean, size, weight, tracking);
  if (natural.width <= width) return { lines: [natural], size, width: natural.width };
  const shrunk = Math.max(min, size * width / natural.width);
  const single = shape(clean, shrunk, weight, tracking);
  if (single.width <= width * 1.002) return { lines: [single], size: shrunk, width: single.width };
  if (lines > 1) {
    const small = min * 0.94;
    const set = breakInTwo(clean).map((part) => {
      const line = shape(part, small, weight, tracking);
      return line.width <= width ? line : truncate(part, small, weight, tracking, width);
    });
    return { lines: set, size: small, width: Math.max(...set.map((line) => line.width)) };
  }
  const cut = truncate(clean, min, weight, tracking, width);
  return { lines: [cut], size: min, width: cut.width };
};

// ---- settings
// Folia falls back to zh-CN before en, so the languages it has besides Chinese are named one by one.
var label = (zh, en) => ({ "zh-CN": zh, en, in: en, vi: en });
var isChinese = (locale) => !locale || /^zh/i.test(locale);
var GROUPS = {
  form: label("样式", "Style"),
  look: label("画面", "Picture"), words: label("歌词", "Lyrics"), bridge: label("歌词与画面的切换", "Lyrics and picture"), audio: label("音频响应", "Audio response"),
  effects: label("动效与光效", "Motion and light"), elements: label("显示元素", "Elements"), performance: label("性能与舒适", "Performance and comfort")
};
var described = (hint) => hint ? { description: label(...hint) } : {};
var number = (group, key, zh, en, min, max, step, defaultValue, hint) => ({ key, type: "number", group: GROUPS[group], label: label(zh, en), min, max, step, defaultValue, ...described(hint) });
var toggle = (group, key, zh, en, defaultValue, hint) => ({ key, type: "boolean", group: GROUPS[group], label: label(zh, en), defaultValue, ...described(hint) });
var select = (group, key, zh, en, options, defaultValue, hint) => ({ key, type: "select", group: GROUPS[group], label: label(zh, en), options: options.map(([value, a, b]) => ({ value, label: label(a, b) })), defaultValue, ...described(hint) });
/** The one choice that makes the most of a difference. */
var FORM_FIELDS = [
  select("form", "edge", "频谱样式", "Bars", [["slices", "细横格", "Thin slices"], ["blocks", "斜切条", "Slanted cuts"], ["fuse", "叠影条", "Overprint"], ["needles", "细竖线", "Fine lines"], ["blades", "倾斜条", "Leaning bars"], ["sheets", "层叠山峰", "Layered peaks"], ["dots", "圆点", "Dots"]], "slices", ["马上生效，不用重启", "Takes effect at once"])
];
var LOOK_BASE = {
  director:true, phraseMotion:1, single:true, glide:true, slant:true,
  colors:"cover", customColor:"#4f8bff", sensitivity:1, bass:1, treble:1, beat:1, mapping:"hybrid"
};
var LOOK_FIELDS = [
  select("look", "framing", "背景取景", "Framing of the backdrop", [["centre", "原构图", "Centred"], ["upper", "偏上", "Higher"], ["top", "靠近顶部", "Near the top"]], "centre", ["放大的背景裁掉人物头部时选「偏上」。左侧小封面不变", "Choose Higher when the enlarged cover loses a head. The small cover stays as it is"]),
  toggle("look", "letterbox", "上下黑边", "Black bars", true, ["音频条就位时合进来，歌词出现时退出去", "They close in with the bars and open for the lyrics"]),
  toggle("look", "showPoster", "顶部装饰", "Wordmark, wave and tiles on top", true, ["专辑名做成的字标、一根白色波形线和随鼓点变化的图形", "The album as a wordmark, a white wave line and tiles that change on the drums"]),
  select("look", "backdrop", "背景", "Background", [["cover", "专辑封面", "Album cover"], ["host", "Folia 原生背景", "Folia background"]], "cover", ["选 Folia 原生背景时只画前景。改动后重启 Folia 生效", "With the Folia background only the foreground is drawn. Takes effect after a restart of Folia"]),
  toggle("elements", "showCover", "显示封面", "Cover", true),
  toggle("elements", "showInfo", "显示歌曲信息", "Song info", true),
  toggle("elements", "showSpectrum", "显示声谱图", "Spectrogram", true),
  toggle("elements", "showRhythm", "BPM 与拍号", "BPM and meter", true, ["在进度条中间显示估计值。? 表示推测，– 表示依据不足。","Estimates under the progress bar. ? marks inferred meter, – means insufficient evidence."]),
  toggle("elements", "showProgress", "显示进度条", "Progress", true),
  select("performance", "quality", "渲染质量", "Render quality", [["auto", "自动", "Automatic"], ["high", "高", "High"], ["medium", "中", "Medium"], ["low", "低性能模式", "Low power"]], "auto", ["自动：掉帧时降低特效分辨率，文字和封面始终保持清晰", "Automatic lowers the resolution of the effects when frames are missed; text and cover stay sharp"]),
  select("performance", "fps", "帧率上限", "Frame rate limit", [["smart","智能（推荐）","Smart (high refresh / 60 on battery / 30 low power)"],["120", "120", "120"],["display", "跟随屏幕", "Display"], ["60", "60", "60"], ["30", "30", "30"]], "smart", ["智能：屏幕和 Folia 都给到高刷、并且接着电源时画到 120，跟不上时回到 60。选 120 则不看电源。读不到电源状态时按接着电源处理，想省电请选 60。Folia 自己的帧率上限更低时以它为准","Smart draws up to 120 where the display and Folia allow it and the computer is plugged in, and returns to 60 when that cannot be held. 120 ignores the power source. If the power source cannot be told it counts as plugged in; choose 60 to save power. A lower limit set in Folia itself still applies."]),
  toggle("performance", "saver", "电池供电时限 60 帧", "Smart: 60 on battery", true, ["只影响「智能」。关掉后用电池也会画到 120，更费电","Only for Smart. When off, it draws up to 120 on battery too, which uses more power"]),
];
var WORD_BASE = {"weight": 800, "font": "theme", "move": 1, "camera": 1, "feel": 1, "charms": true, "outline": true, "ghost": 1, "calm": 0.42, "strength": 0.62, "keen": 1, "gap": 8, "rest": 4, "edges": true, "onBeat": true, "wait": 5, "leave": 1.6, "estimate": true, "hold": 5, "cues": ""};
var WORD_FIELDS = [
  number("words", "size", "歌词大小", "Size", 0.6, 1.4, 0.05, 1),
  toggle("words", "translation", "显示翻译", "Translation", true, ["也认得写在歌词行尾括号里的翻译", "Also finds translations written in brackets at the end of a line"]),
  select("words","chorus","大字何时收起","When to tuck large lyrics away",[
    ["auto","自动","Automatic"], ["always","间奏和副歌","Breaks and choruses"],
    ["words","仅间奏","Breaks only"], ["never","始终显示大字","Keep large lyrics"]
  ],"auto",["自动模式在歌词密集的副歌保留大字。副歌判断需要本地分析。","Auto keeps large lyrics in dense choruses. Chorus detection requires local analysis."])
];
var LEVEL = select("form","effectsLevel","特效档位","Effects",[
  ["off","关 · 固定暗背景","Off · steady, dim background"],
  ["low","低 · 柔和","Low · gentle"],
  ["normal","中 · 正常","Medium · standard"],
  ["high","高 · 增强","High · strong"]
], "normal", ["低档减弱光效，频谱更平滑。关档保留歌词和频谱，使用静态暗封面。","Low softens light and smooths bars. Off keeps lyrics and bars on a dim cover."]);
var simpleSettings = top => [LEVEL,...FORM_FIELDS,...LOOK_FIELDS.filter(f=>f.group===GROUPS.look),
  ...WORD_FIELDS.filter(f=>!top || f.key==="size" || f.key==="translation"),
  ...LOOK_FIELDS.filter(f=>f.group===GROUPS.elements || f.group===GROUPS.performance)];
var readOptions = (base,fields,values) => {
  const opt={...base};
  for(const f of fields) opt[f.key]=values[f.key] ?? f.defaultValue;
  return opt;
};
var backlight = (settings,gain,live,max) => {
  const base=clamp(gain*.36,.17,.43);
  return settings.fixed ? base : settings.gentle ? mix(base,clamp(live,0,.75),.18) : clamp(live,0,max);
};
var LEVELS = {
  off:    {motion:0, shake:0, flash:0, glow:0, chroma:0, zoom:0, warp:0, trail:0, particles:0, mirror:0, beams:0},
  low:    {motion:.55, shake:.08, flash:.16, glow:.32, chroma:.08, zoom:.15, warp:.12, trail:.24, particles:40, mirror:.25, beams:.8},
  normal: {motion:1, shake:1, flash:1, glow:1, chroma:1, zoom:1, warp:1, trail:.8, particles:160, mirror:1, beams:1},
  high:   {motion:1.2, shake:1.45, flash:1.15, glow:1.18, chroma:1.45, zoom:1.5, warp:1.4, trail:.96, particles:208, mirror:1, beams:1}
};
var levelOf = v => Object.hasOwn(LEVELS,v.effectsLevel) ? v.effectsLevel : v.reduceFlash || v.preset==="calm" ? "low" : "normal";
var resolveSettings = (values = {}) => {
  const raw=readOptions(LOOK_BASE,LOOK_FIELDS,values);
  const level=levelOf(values), p=LEVELS[level], fixed=level==="off", gentle=level==="low";
  return {
    ...raw, ...p, fixed, gentle, reduceFlash:fixed||gentle,
    backdrop:fixed?"cover":raw.backdrop,
    edge: Object.hasOwn(ROWS,values.edge) ? values.edge : "slices",
    audio: { gain: raw.sensitivity, lowGain: raw.bass, highGain: raw.treble, beatSensitivity: raw.beat },
    bars: { spikes:fixed?0:gentle?.36:1, gain:raw.sensitivity, lowGain:raw.bass, highGain:raw.treble,
      smoothing:fixed?.82:gentle?.72:.25, fall:fixed?.8:gentle?.88:level==="high"?1.15:1, elasticity:fixed?.04:gentle?.12:.5 },
    particles:Math.round(p.particles*(raw.quality==="low"?.55:1)),
    // `fps` is what holds without looking at the computer; for "smart" the stage may raise it. 0: every frame of the host.
    smart: raw.fps==="smart" && raw.quality!=="low",
    fps: raw.fps==="smart" ? (raw.quality==="low"?30:60) : raw.fps === "display" ? 0 : Number(raw.fps)
  };
};
/** Window size to layout units: 1280 x 720 or more, 720 x 860 or more when upright. */
var fitView = (width, height) => {
  const portrait = width / height < 1.12, scale = portrait ? Math.min(width / 720, height / 860) : Math.min(width / 1280, height / 720);
  return { portrait, scale, w: width / scale, h: height / scale };
};
// src/gl/post.js
var ECHO = `
in vec2 vUv;
uniform sampler2D uLayer;
uniform vec2 uThrow;      // uv, distance to the outermost copy
uniform float uCount;     // copies on the leading side; the last one fades in
uniform vec2 uShift;      // uv, where the layer itself sits now
uniform float uTrail;     // strength of the copies
uniform vec2 uEnds;       // what is left of the outermost copy, how far the trailing side reaches
uniform vec2 uSplit;      // uv, red/blue offset
uniform vec3 uAccent;
uniform vec3 uGlow;
const int STEPS = 7;
void main() {
  vec2 at = vUv - uShift;
  vec4 centre = texture(uLayer, at);
  vec4 sum = vec4(texture(uLayer, at - uSplit).r, centre.g, texture(uLayer, at + uSplit).b, centre.a);
  float n = max(uCount, 1.0);
  for (int i = 1; i <= STEPS; i++) {
    float k = float(i);
    float there = saturate(uCount - k + 1.0);
    if (there <= 0.0 || uTrail <= 0.0) break;
    float f = k / n;
    float w = uTrail * there * mix(1.0, uEnds.x, f);
    vec4 ahead = texture(uLayer, at - uThrow * f);
    vec4 behind = texture(uLayer, at + uThrow * f * uEnds.y);
    float far = smoothstep(0.1, 1.0, f);
    vec4 copy = vec4(ahead.rgb * mix(vec3(1.0), mix(uAccent, vec3(0.62, 0.9, 0.86), 0.35), far), ahead.a) * w;
    sum += copy * (1.0 - sum.a);
    copy = vec4(behind.rgb * mix(vec3(1.0), mix(uAccent, uGlow, f), smoothstep(0.0, 0.7, f)), behind.a) * w * 0.85;
    sum += copy * (1.0 - sum.a);
  }
  outColor = sum;
}`;
var DOWN = `
in vec2 vUv;
uniform sampler2D uSource;
uniform vec2 uTexel;
uniform float uKnee;
void main() {
  vec4 a = texture(uSource, vUv + uTexel * vec2(-1, -1)) + texture(uSource, vUv + uTexel * vec2(1, -1))
         + texture(uSource, vUv + uTexel * vec2(-1, 1)) + texture(uSource, vUv + uTexel * vec2(1, 1));
  vec4 b = texture(uSource, vUv);
  vec4 c = texture(uSource, vUv + uTexel * vec2(-2, 0)) + texture(uSource, vUv + uTexel * vec2(2, 0))
         + texture(uSource, vUv + uTexel * vec2(0, -2)) + texture(uSource, vUv + uTexel * vec2(0, 2));
  vec4 s = a * 0.125 + b * 0.25 + c * 0.0625;
  float y = max(s.r, max(s.g, s.b));
  outColor = s * mix(1.0, smoothstep(uKnee * 0.6, uKnee * 1.4 + 0.001, y), step(0.001, uKnee));
}`;
var UP = `
in vec2 vUv;
uniform sampler2D uSource;
uniform sampler2D uBase;
uniform vec2 uTexel;
uniform float uSpread;
void main() {
  vec4 s = texture(uSource, vUv) * 4.0
    + (texture(uSource, vUv + uTexel * vec2(-1, 0)) + texture(uSource, vUv + uTexel * vec2(1, 0))
     + texture(uSource, vUv + uTexel * vec2(0, -1)) + texture(uSource, vUv + uTexel * vec2(0, 1))) * 2.0
    + texture(uSource, vUv + uTexel * vec2(-1, -1)) + texture(uSource, vUv + uTexel * vec2(1, -1))
    + texture(uSource, vUv + uTexel * vec2(-1, 1)) + texture(uSource, vUv + uTexel * vec2(1, 1));
  outColor = mix(texture(uBase, vUv), s / 16.0, uSpread);
}`;
var FINAL = `
in vec2 vUv;
in vec2 vDu;
uniform sampler2D uScene;
uniform sampler2D uFront;
uniform sampler2D uBloom;
uniform vec3 uGlow;
uniform vec3 uAccent;
uniform float uBloomGain;
uniform float uFlash;         // whole-frame light, already limited
uniform vec4 uFrame;          // x, y, w, h of the picture inside the black bars
uniform float uBars;          // 1 draws the black bars
uniform float uOpaque;        // 0: the host's background shows through
uniform float uGrain;
uniform vec2 uWarp;           // zoom about the centre, chroma
void main() {
  vec2 centred = vUv - 0.5;
  vec2 uv = 0.5 + centred * (1.0 - uWarp.x);
  vec4 scene = texture(uScene, uv);
  if (uWarp.y > 0.0001) {
    vec2 off = centred * uWarp.y * (0.4 + dot(centred, centred) * 2.2);
    scene.r = texture(uScene, uv + off).r;
    scene.b = texture(uScene, uv - off).b;
  }
  vec4 front = texture(uFront, vUv);
  vec4 bloom = texture(uBloom, vUv);
  // White bodies, colored halos: the halo takes the glow color and only its core stays pale.
  float energy = max(bloom.r, max(bloom.g, bloom.b));
  vec3 halo = (mix(uGlow, uAccent, saturate(energy * 0.9)) * energy * 1.25 + bloom.rgb * 0.22) * uBloomGain;
  float vignette = 1.0 - 0.34 * uOpaque * smoothstep(0.35, 1.05, length(centred * vec2(1.05, 1.2)) * 1.42);
  vec3 color = scene.rgb * vignette * (1.0 + uFlash);
  color = color + halo * (1.0 - 0.35 * color);
  float alpha = mix(scene.a, 1.0, uOpaque);
  color = color * (1.0 - front.a) + front.rgb + halo * front.a * 0.25;
  alpha = alpha + front.a * (1.0 - alpha);
  float grain = (hash21(vUv * uRes + fract(uTime) * 61.7) - 0.5) * uGrain;
  color += grain * uOpaque;
  vec2 inside = step(uFrame.xy, vDu) * step(vDu, uFrame.xy + uFrame.zw);
  float keep = mix(1.0, inside.x * inside.y, uBars);
  outColor = covered(vec4(max(color, 0.0) * keep, mix(1.0, alpha, keep)));
}`;
var Post = class {
  constructor(renderer) {
    this.renderer = renderer;
    this.echo = renderer.program("echo", FULLSCREEN, ECHO);
    this.down = renderer.program("bloom-down", FULLSCREEN, DOWN);
    this.up = renderer.program("bloom-up", FULLSCREEN, UP);
    this.final = renderer.program("final", FULLSCREEN, FINAL);
    this.levels = Array.from({ length: 5 }, () => renderer.createTarget({ half: renderer.half }));
    this.mix = Array.from({ length: 4 }, () => renderer.createTarget({ half: renderer.half }));
    this.texel = new Float32Array(2);
  }
  /** Blurs `source` into this.bloomTexture. */
  bloom(source,eco=false) {
    const { renderer, levels, mix: mix2, texel } = this;
    renderer.blend("none");
    let w = source.width / 2;
    let h = source.height / 2;
    let from = source;
    const depth=eco?3:levels.length;
    while (w > (eco?384:960)) {
      w /= 2;
      h /= 2;
    }
    for (let i = 0; i < depth; i += 1) {
      levels[i].resize(w, h);
      renderer.to(levels[i]);
      const u = renderer.use(this.down);
      renderer.bind(0, from.texture);
      texel[0] = 1 / from.width;
      texel[1] = 1 / from.height;
      if (i === 0) {
        texel[0] = 0.5 / w;
        texel[1] = 0.5 / h;
      }
      u.uSource(0);
      u.uTexel(texel);
      u.uKnee(0);
      renderer.fullscreen();
      from = levels[i];
      w = Math.max(2, w / 2);
      h = Math.max(2, h / 2);
    }
    for (let i = depth - 2; i >= 0; i -= 1) {
      mix2[i].resize(levels[i].width, levels[i].height);
      renderer.to(mix2[i]);
      const u = renderer.use(this.up);
      renderer.bind(0, from.texture);
      renderer.bind(1, levels[i].texture);
      texel[0] = 1 / from.width;
      texel[1] = 1 / from.height;
      u.uSource(0);
      u.uBase(1);
      u.uTexel(texel);
      u.uSpread(i === 0 ? 0.62 : 0.6);
      renderer.fullscreen();
      from = mix2[i];
    }
    this.bloomTexture = from.texture;
  }
};

// src/gl/parts.js
var SLEEVE = `
in vec2 vUv;
in vec2 vDu;
uniform vec4 uBox;        // x, y, side, margin
uniform sampler2D uArtA;
uniform sampler2D uArtB;
uniform float uFade;
uniform float uShadow;
uniform vec4 uRim;        // color, gain
uniform float uAlpha;
void main() {
  vec2 p = (vDu - uBox.xy) / uBox.z;
  vec2 q = abs(p - 0.5) - 0.5;
  float d = (length(max(q, 0.0)) + min(max(q.x, q.y), 0.0)) * uBox.z;
  float px = 1.0 / uView.x;
  float inside = 1.0 - smoothstep(-px * 0.5, px * 0.5, d);
  // A new cover arrives in slanted slices.
  float slice = floor((p.x * 0.8 + p.y) * 7.0);
  float turn = smoothstep(0.0, 1.0, (uFade * 1.9 - hash11(slice) * 0.55 - p.y * 0.35));
  vec3 art = mix(texture(uArtB, p + vec2((turn) * 0.06, 0.0)).rgb, texture(uArtA, p - vec2((1.0 - turn) * 0.06, 0.0)).rgb, turn);
  art += (1.0 - abs(turn * 2.0 - 1.0)) * step(0.001, 1.0 - uFade) * uRim.rgb * 0.35;
  float edge = exp(d / 1.6) * inside * 0.28;
  float shadow = exp(-max(d, 0.0) / 17.0) * uShadow;
  float rim = (exp(-max(d, 0.0) / 9.0) * 0.55 + exp(-max(d, 0.0) / 2.2) * 0.5) * uRim.a * (1.0 - inside);
  vec3 color = art * inside + edge * vec3(0.8, 0.88, 1.0) + uRim.rgb * rim;
  float a = max(inside, shadow * (1.0 - inside));
  outColor = covered(vec4(color, a) * uAlpha);
}`;
var PARTICLE_VERTEX = `
uniform int uRow;
uniform float uStretch;
uniform sampler2D uUnder;
uniform float uCounter;   // 1: dark on light, light on dark
out float vDark;
out vec2 vLocal;
out vec2 vShape;
flat out vec4 vInfo;
void main() {
  ivec2 at = ivec2(gl_InstanceID % ${DATA_WIDTH}, uRow + gl_InstanceID / ${DATA_WIDTH});
  vec4 a = texelFetch(uData, at, 0);
  vec4 b = texelFetch(uData, at + ivec2(0, 2), 0);
  vec2 velocity = b.xy * uStretch;
  float len = length(velocity);
  vec2 dir = len > 0.01 ? velocity / len : vec2(1, 0);
  float r = a.z;
  float grow = r * (1.0 + b.w * 1.6) + 1.5 / uView.x;
  vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  vec2 local = vec2(c.x * (grow + len * 0.5), c.y * grow);
  vLocal = local;
  vShape = vec2(len * 0.5, r);
  vInfo = vec4(a.w, b.z, b.w, 0.0);
  vec2 place = (a.xy * uView.xy + uView.zw) / uRes;
  float y = dot(textureLod(uUnder, vec2(place.x, 1.0 - place.y), 0.0).rgb, vec3(0.2126, 0.7152, 0.0722));
  vDark = uCounter * smoothstep(0.36, 0.52, y);
  gl_Position = toClip(a.xy + dir * local.x + vec2(-dir.y, dir.x) * local.y);
}`;
var PARTICLE_FRAGMENT = `
in vec2 vLocal;
in vec2 vShape;
in float vDark;
flat in vec4 vInfo;       // alpha, tint, softness
uniform vec3 uTintA;
uniform vec3 uTintB;
uniform float uSolid;     // 1: alpha coverage, 0: light only
void main() {
  float d = length(vec2(max(abs(vLocal.x) - vShape.x, 0.0), vLocal.y));
  float r = vShape.y;
  float soft = max(vInfo.z * r * 1.3, 1.0 / uView.x);
  float m = 1.0 - smoothstep(r - soft, r + soft, d);
  m *= vInfo.x / (1.0 + vShape.x / max(r, 0.5) * 0.35);
  vec3 c = mix(mix(uTintA, uTintB, vInfo.y), vec3(0.01, 0.012, 0.03), vDark);
  outColor = vec4(c * m, m * uSolid);
}`;
var Parts = class {
  constructor(renderer) {
    this.renderer = renderer;
    this.sleeveProgram = renderer.program("sleeve", RECT, SLEEVE);
    this.particleProgram = renderer.program("particles", PARTICLE_VERTEX, PARTICLE_FRAGMENT);
    this.rect = new Float32Array(4);
    this.box = new Float32Array(4);
    this.rim = new Float32Array(4);
  }
  sleeve(cover, x, y, side, { shadow = 0.6, rim, gain = 0, alpha = 1 }) {
    const entry = cover.current;
    if (!entry) return;
    const { renderer, rect, box } = this;
    const margin = 56;
    rect[0] = x - margin;
    rect[1] = y - margin;
    rect[2] = rect[3] = side + 2 * margin;
    box[0] = x;
    box[1] = y;
    box[2] = side;
    box[3] = margin;
    this.rim[0] = rim[0];
    this.rim[1] = rim[1];
    this.rim[2] = rim[2];
    this.rim[3] = gain;
    const u = renderer.use(this.sleeveProgram);
    renderer.bind(0, entry.sharp);
    renderer.bind(1, cover.previous ? cover.previous.sharp : entry.sharp);
    u.uRect(rect);
    u.uBox(box);
    u.uArtA(0);
    u.uArtB(1);
    u.uFade(cover.fade);
    u.uShadow(shadow);
    u.uRim(this.rim);
    u.uAlpha(alpha);
    renderer.rects();
  }
  particles(field, look) {
    if (!field.count) return;
    const { renderer } = this;
    const u = renderer.use(this.particleProgram);
    u.uRow(field.row);
    u.uStretch(look.stretch);
    u.uTintA(look.a);
    u.uTintB(look.b);
    u.uSolid(look.solid);
    renderer.bind(0, look.under ?? null);
    u.uUnder(0);
    u.uCounter(look.under ? 1 : 0);
    renderer.rects(field.count);
  }
};
var TAU = Math.PI * 2;
var ParticleField = class {
  constructor(renderer, row, seed = 1) {
    this.renderer = renderer;
    this.row = row;
    this.capacity = DATA_WIDTH * 2;
    this.count = 0;
    const n = this.capacity;
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.depth = new Float32Array(n);
    this.phase = new Float32Array(n);
    this.tint = new Float32Array(n);
    let s = seed * 1e3 + 17;
    this.random = () => {
      s = s * 16807 % 2147483647;
      return s / 2147483647;
    };
    for (let i = 0; i < n; i += 1) {
      this.x[i] = this.random();
      this.y[i] = this.random();
      this.depth[i] = 0.12 + 0.88 * this.random() ** 2.4;
      this.phase[i] = this.random() * TAU;
      this.tint[i] = this.random() < 0.16 ? 0.8 : this.random() * 0.25;
    }
    this.placed = false;
  }
  /** Spreads the particles over a new stage size. */
  place(width, height) {
    if (!this.placed) {
      for (let i = 0; i < this.capacity; i += 1) {
        this.x[i] *= width;
        this.y[i] *= height;
      }
    } else {
      for (let i = 0; i < this.capacity; i += 1) {
        this.x[i] *= width / this.width;
        this.y[i] *= height / this.height;
      }
    }
    this.placed = true;
    this.width = width;
    this.height = height;
  }
  /** A push away from (cx, cy), or towards it when `force` is negative; near ones feel it more. */
  burst(cx, cy, force, reach) {
    for (let i = 0; i < this.count; i += 1) {
      const dx = this.x[i] - cx;
      const dy = this.y[i] - cy;
      const d = Math.hypot(dx, dy) + 30;
      const f = force * this.depth[i] * Math.exp(-d / reach) * (0.6 + 0.8 * this.random()) / d;
      this.vx[i] += dx * f;
      this.vy[i] += dy * f;
    }
  }
  /** `wind`: x, y in units/s for the nearest particle; `size`: radius range; `sparkle` 0..1 from the hats. */
  step(dt, time, count, { windX, windY, swirl = 0, size, alpha, softness = 0.35, sparkle = 0, pull = null }) {
    this.count = Math.min(this.capacity, Math.round(count));
    const { x, y, vx, vy, depth, phase, tint, width, height } = this;
    const drag = Math.exp(-dt / 0.34);
    const { data } = this.renderer;
    const margin = 24;
    for (let i = 0; i < this.count; i += 1) {
      const z = depth[i];
      const wander = Math.sin(time * (0.5 + z) + phase[i]);
      const tx = windX * z + wander * swirl * z;
      const ty = windY * z + Math.cos(time * (0.4 + z * 0.8) + phase[i] * 1.7) * swirl * z * 0.7;
      vx[i] = tx + (vx[i] - tx) * drag;
      vy[i] = ty + (vy[i] - ty) * drag;
      if (pull) {
        const dx = pull.x - x[i];
        const dy = pull.y - y[i];
        const d = Math.hypot(dx, dy) + 60;
        vx[i] += dx / d * pull.force * z * dt;
        vy[i] += dy / d * pull.force * z * dt;
      }
      x[i] += vx[i] * dt;
      y[i] += vy[i] * dt;
      if (x[i] < -margin || x[i] > width + margin) {
        x[i] = x[i] < 0 ? width + margin : -margin;
        y[i] = this.random() * height;
        vx[i] = tx;
        vy[i] = ty;
      }
      if (y[i] < -margin || y[i] > height + margin) {
        y[i] = y[i] < 0 ? height + margin : -margin;
        x[i] = this.random() * width;
        vx[i] = tx;
        vy[i] = ty;
      }
      const column = i % DATA_WIDTH;
      const at = ((this.row + (i / DATA_WIDTH | 0)) * DATA_WIDTH + column) * 4;
      const twinkle = Math.max(0, Math.sin(time * (3 + 9 * z) + phase[i] * 5));
      data[at] = x[i];
      data[at + 1] = y[i];
      data[at + 2] = (size[0] + (size[1] - size[0]) * z * z) * (1 + 0.5 * sparkle * twinkle);
      data[at + 3] = alpha * (0.35 + 0.65 * z) * (0.72 + 0.28 * twinkle + 0.7 * sparkle * twinkle);
      const second = at + DATA_WIDTH * 2 * 4;
      data[second] = vx[i];
      data[second + 1] = vy[i];
      data[second + 2] = tint[i];
      data[second + 3] = softness * (z > 0.8 ? 1.5 : 1);
    }
  }
};

// src/art/sprite.js
var FRAGMENT = `
in vec2 vUv;
in vec2 vDu;
uniform vec4 uRect;
uniform sampler2D uInk;
uniform sampler2D uHalo;
uniform vec4 uTint;       // ink color multiplier, alpha
uniform vec4 uGlow;       // halo color, gain
uniform float uShade;     // how much the halo darkens what is behind
uniform float uReveal;    // 0 hidden .. 1 shown, a slanted wipe
uniform sampler2D uBack;  // what lies behind, to write dark on light and light on dark
uniform sampler2D uOver;
uniform vec4 uCounter;    // the dark ink, amount
uniform vec2 uFrom;       // brightness behind at which the ink starts to turn, and has turned
void main() {
  vec4 ink = texture(uInk, vUv);
  float halo = texture(uHalo, vUv).a;
  float across = (vUv.x * uRect.z + (1.0 - vUv.y) * uRect.w * 0.7) / (uRect.z + uRect.w * 0.7);
  float front = uReveal * 1.25 - 0.12;
  float shown = smoothstep(across - 0.1, across + 0.02, front);
  float edge = exp(-pow((across - front) * 16.0, 2.0)) * step(uReveal, 0.999);
  ink *= shown * uTint.a;
  halo *= shown * uTint.a;
  vec3 body = ink.rgb * uTint.rgb;
  float bright = 0.0;
  if (uCounter.a > 0.0) {
    vec2 at = gl_FragCoord.xy / uRes;
    vec4 over = texture(uOver, at);
    vec3 behind = texture(uBack, at).rgb * (1.0 - over.a) + over.rgb;
    bright = smoothstep(uFrom.x, uFrom.y, min(behind.g, max(behind.r, behind.b))) * uCounter.a;
    body = mix(body, uCounter.rgb * ink.a, bright);
  }
  vec3 light = uGlow.rgb * (halo * uGlow.a + edge * halo * 2.0) * (1.0 - ink.a * 0.6) * (1.0 - bright);
  float a = ink.a + halo * uShade * (1.0 - ink.a) * (1.0 - bright * 0.7);
  outColor = covered(vec4(body + light, a));
}`;
var SpriteSheet = class {
  constructor(renderer) {
    this.renderer = renderer;
    this.program = renderer.program("sprite", RECT, FRAGMENT);
    this.sprites = /* @__PURE__ */ new Map();
    this.rect = new Float32Array(4);
    this.dark = new Float32Array(4);
  }
  /**
   * (Re)draws sprite `name`. `rect` is x, y, w, h in design units; `scale` px per unit; `paint(g)` draws in
   * design units; `halo` { radius, strength } in design units.
   */
  set(name, rect, scale, paint, halo = null) {
    let sprite2 = this.sprites.get(name);
    if (!sprite2) {
      sprite2 = { ink: this.renderer.createTexture(), halo: null, rect: null, drawn: null };
      this.sprites.set(name, sprite2);
    }
    const limit = this.renderer.maxTexture;
    const s = Math.min(scale, limit / rect[2], limit / rect[3]);
    const w = Math.max(1, Math.round(rect[2] * s));
    const h = Math.max(1, Math.round(rect[3] * s));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext("2d");
    g.setTransform(w / rect[2], 0, 0, h / rect[3], -rect[0] * w / rect[2], -rect[1] * h / rect[3]);
    paint(g);
    this.renderer.upload(sprite2.ink, canvas);
    sprite2.rect = Float32Array.from(rect);
    if (halo) {
      sprite2.halo ??= this.renderer.createTexture();
      this.renderer.upload(sprite2.halo, blurred(canvas, halo.radius * w / rect[2], halo.strength ?? 1));
    } else if (sprite2.halo) {
      this.renderer.deleteTexture(sprite2.halo);
      sprite2.halo = null;
    }
  }
  remove(name) {
    const sprite2 = this.sprites.get(name);
    if (!sprite2) return;
    this.renderer.deleteTexture(sprite2.ink);
    this.renderer.deleteTexture(sprite2.halo);
    this.sprites.delete(name);
  }
  /** @param {{ x?: number, y?: number, zoom?: number, tint: number[], glow: number[], shade?: number, reveal?: number, counter?: number[], from?: number[], back?: WebGLTexture, over?: WebGLTexture }} look */
  draw(name, look) {
    const sprite2 = this.sprites.get(name);
    if (!sprite2 || look.tint[3] <= 2e-3) return;
    const { renderer, rect } = this;
    const u = renderer.use(this.program);
    const zoom = look.zoom ?? 1;
    rect[2] = sprite2.rect[2] * zoom;
    rect[3] = sprite2.rect[3] * zoom;
    rect[0] = sprite2.rect[0] + (sprite2.rect[2] - rect[2]) / 2 + (look.x ?? 0);
    rect[1] = sprite2.rect[1] + (sprite2.rect[3] - rect[3]) / 2 + (look.y ?? 0);
    renderer.bind(0, sprite2.ink);
    renderer.bind(1, sprite2.halo);
    u.uInk(0);
    u.uHalo(1);
    u.uRect(rect);
    u.uTint(look.tint);
    u.uGlow(look.glow);
    u.uShade(look.shade ?? 0);
    u.uReveal(look.reveal ?? 1);
    if (look.counter) {
      renderer.bind(2, look.back);
      renderer.bind(3, look.over);
      u.uBack(2);
      u.uOver(3);
      u.uFrom(look.from);
      this.dark[0] = look.counter[0];
      this.dark[1] = look.counter[1];
      this.dark[2] = look.counter[2];
      this.dark[3] = 1;
    } else {
      renderer.bind(2, null);
      renderer.bind(3, null);
      this.dark[3] = 0;
    }
    u.uCounter(this.dark);
    renderer.rects();
  }
};
var blurred = (canvas, radius, strength) => {
  const w = Math.max(1, canvas.width >> 1);
  const h = Math.max(1, canvas.height >> 1);
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const g = out.getContext("2d");
  for (const [r, a] of [[radius * 0.45, 0.8], [radius * 1.25, 0.75]]) {
    g.shadowColor = `rgba(255,255,255,${Math.min(1, a * strength)})`;
    g.shadowBlur = Math.max(1, r);
    g.shadowOffsetX = w * 2;
    g.drawImage(canvas, -w * 2, 0, w, h);
  }
  return out;
};

// src/audio/bars.js
var logSpace = (from, to, n) => Array.from({ length: n }, (_, i) => n < 2 ? from : from * (to / from) ** (i / (n - 1)));
var linSpace = (from, to, n) => Array.from({ length: n }, (_, i) => n < 2 ? from : from + (to - from) * i / (n - 1));
var barLayout = (mode, n) => {
  if (mode === "full") {
    return { low: Array.from({length:n}, (_, i) => i / n < 0.44 ? 34 * (400 / 34) ** (i / (n * 0.44)) : 0), melody: Array.from({ length: n }, (_, i) => i / n < 0.44 ? 0 : 420 * (12e3 / 420) ** ((i / n - 0.44) / 0.56)), melodyWeight: [1, 1] };
  }
  const hybrid = mode !== "reference";
  return {
    low: linSpace(46, 356, n),
    melody: logSpace(380, 5200, n),
    melodyWeight: hybrid ? [0.14, 0.46] : [0.05, 0.16],
    // The window ends in the middle of the music. Without a slope at either end it would look cut off.
    slope: Array.from({ length: n }, (_, i) => mix(0.4, 1, smoothstep(-0.03, 0.09, i / (n - 1))) * mix(0.2, 1, smoothstep(1.02, 0.91, i / (n - 1))))
  };
};
var CHARACTER = {
  // Many thin bars may move faster than a few heavy ones.
  prism: { ring: 0.012, variety: 0.12, pure: true, lift: 1.05, contrast: 1, breath: 0.3, pace: 1.3, voice: 0.36 }
};
// Fast attacks live outside the bass springs, panel motion and peak holds.
var BarSpikes = class {
  constructor(count, mode) {
    const full = mode === "full";
    this.first = Math.ceil(count * (full ? 0.44 : 0.21));
    this.end = full ? count : count - Math.ceil(count * 0.07);
    this.edges = new Float32Array(count + 1);
    for (let i = this.first; i <= this.end; i += 1) {
      const t = full ? ((i - 0.5) / count - 0.44) / 0.56 : (i - this.first) / (this.end - this.first);
      this.edges[i] = i === this.first ? 400 : i === this.end ? 14e3 : 420 * (12e3 / 420) ** t;
    }
    this.last = new Float32Array(count);
    this.noise = new Float32Array(count);
    this.crest = new Float32Array(count);
    this.cool = 0;
    this.rise = new Float32Array(count);
    this.height = new Float32Array(count);
    this.time = 0;
    this.beat = new Metronome();
  }
  step(engine, dt, motion) {
    const { sharp, binWidth, midRef, highRef, time, signal } = engine;
    const { first, end, edges, last, noise, rise, height } = this;
    const reset = !this.time || time <= this.time || binWidth !== this.width;
    const active = signal && motion.spikes !== 0;
    this.time = active ? time : 0;
    this.width = binWidth;
    if (reset || !active) {
      height.fill(0);
      noise.fill(0);
      this.crest.fill(0);
      this.cool = 0;
    }
    if (!active || !binWidth) return;
    const drop = dt * Math.sqrt(motion.fall) / (0.054 + 0.024 * motion.smoothing);
    for (let i = first; i < end; i += 1) height[i] = Math.max(0, height[i] - drop);
    this.cool -= dt;
    // How far a band rises is measured from one sixtieth to the next, however often the picture is drawn. The tips sink in every frame.
    if (reset) this.beat.reset();
    const span = this.beat.step(dt);
    if (!span) return;
    const learn = ease(span, 0.32), decay = Math.exp(-span / 0.082);
    let k = Math.ceil(edges[first] / binWidth);
    for (let i = first; i < end; i += 1) {
      const stop = Math.min(sharp.length, Math.ceil(edges[i + 1] / binWidth));
      let power = 0;
      for (; k < stop; k += 1) power += sharp[k] * sharp[k];
      const level = Math.sqrt(power);
      const high = edges[i] >= 2600;
      const gain = motion.gain * (high ? motion.highGain : 1);
      const ref = high ? highRef.value : midRef.value;
      const delta = reset ? 0 : level - last[i];
      // Require an abrupt increase above both the local bed and its usual fluctuation.
      // A random FFT dip followed by a recovery is not an attack.
      const excess = level - Math.max(1.12 * last[i], 1.14 * this.crest[i]) - 1.7 * noise[i];
      this.crest[i] = Math.max(level, this.crest[i] * decay);
      rise[i] = excess / (0.45 * Math.max(last[i], 0.7 * this.crest[i]) + 0.22 * ref / gain + 1e-6);
      // Keep a rapid roll from teaching the noise estimate to mask its next hit.
      const change = Math.min(Math.abs(delta), 0.22 * Math.min(level, last[i]));
      noise[i] += (change - noise[i]) * learn;
      last[i] = level;
    }
    // A broadband attack should draw a few narrow tips, never lift the whole row.
    if (this.cool > 1e-5) return;
    for (let pick = 0; pick < 2; pick += 1) {
      let best = first;
      for (let i = first + 1; i < end; i += 1) if (rise[i] > rise[best]) best = i;
      if (rise[best] < 0.38) break;
      const tip = smoothstep(0.25, 1.09, rise[best]);
      if (tip > 0.25) this.cool = 0.04;
      height[best] = Math.max(height[best], tip);
      rise.fill(0, Math.max(first, best - 2), Math.min(end, best + 3));
    }
  }
};
var BarField = class {
  constructor(style, mode, count) {
    this.style = style;
    this.mode = mode;
    this.count = count;
    const layout = barLayout(mode, count);
    this.layout = layout;
    this.character = CHARACTER[style];
    this.strings = new Strings(layout.low, this.character.ring, this.character);
    this.melodyView = new SpectrumView(layout.melody.map((hz) => hz || 1e3), 1.06);

    this.target = new Float32Array(count);
    this.value = new Float32Array(count);
    this.velocity = new Float32Array(count);
    this.peak = new Float32Array(count);
    this.peakSpeed = new Float32Array(count);
    this.peakHold = new Float32Array(count);
    this.ghost = new Float32Array(count);
    this.highlight = 0;
    this.recent = new Float32Array(count);
    this.usual = new Float32Array(count);
    this.spikes = mode === "reference" ? null : new BarSpikes(count, mode);
  }
  /**
   * @param {{ smoothing: number, fall: number, elasticity: number, gain: number, lowGain: number, highGain: number }} motion
   */
  step(engine, dt, motion) {
    const { count, layout, target, value, velocity, peak, peakSpeed, peakHold } = this;
    const bass = this.strings.read(engine.tones);
    const { pump } = engine.drums;
    const thump = pump.weight === 1 && pump.age < 0.13 && engine.signal
      ? 0.34 * pump.value * (1 - smoothstep(0.025, 0.13, pump.age)) * Math.sqrt(motion.lowGain * motion.gain) : 0;
    this.spikes?.step(engine, dt, motion);
    const melody = this.melodyView.read(engine);

    const room = 1 - engine.bassPresence * clamp(0.35 + engine.bassEnvelope.value);
    const melodyWeight = mix(mix(layout.melodyWeight[0], layout.melodyWeight[1], room) * mix(0.62, 1, engine.drive), 0.95, 1 - engine.bassShare);
    const showRef = engine.showRef.value;
    const { lift, contrast, pace } = this.character;
    const breath = 1 + this.character.breath * engine.breath * engine.bassPresence;

    const { opening, texture } = engine;
    let common = 0;
    let voices = 0;
    if (opening > 0.01 || texture > 0.01) {
      for (let i = 0; i < count; i += 1) if (layout.melody[i]) {
        common += melody[i];
        voices += 1;
      }
      common /= Math.max(1, voices);
    }
    const fade = Math.exp(-dt / 0.28);
    const learn = ease(dt, 1.1) * opening;
    let before = 0;
    for (let i = 0; i < count; i += 1) {
      let detail = 0;
      if (layout.melody[i]) {
        const here = melody[i];
        this.recent[i] = Math.max(here, this.recent[i] * fade);
        if (common > 0) {
          const alone = Math.max(0, here - 0.5 * common) * 1.5;
          const fresh = mix(0.45, 1, smoothstep(1.05, 1.7, here / (this.usual[i] + 1e-6)));
          detail = this.character.voice * alone * fresh * (here / (this.recent[i] + 1e-9)) ** 1.6 * Math.max(opening, 0.5 * texture);
          this.usual[i] += (here - this.usual[i]) * learn;
        }
      }
      let level = bass[i] / showRef * motion.lowGain * breath;
      if (layout.melody[i]) {
        const m = Math.max(melody[i] * melodyWeight, detail);
        level = Math.cbrt(level * level * level + m * m * m);
      }

      target[i] = ceiling(lift * (level * motion.gain) ** contrast) * engine.scale * (layout.slope ? layout.slope[i] : 1);
      if (thump && layout.low[i]) {
        const centre = mix(110, 63, smoothstep(0.01, 0.1, pump.age));
        const shape = Math.max(0, 1 - Math.abs(layout.low[i] - centre) / 48);
        target[i] += thump * shape * (1 - target[i] * 0.75);
      }
    }
    const spread = 0.2 * motion.smoothing;
    before = target[0];
    for (let i = 0; i < count; i += 1) {
      const here = target[i];
      const after = i + 1 < count ? target[i + 1] : here;
      target[i] = here * (1 - 2 * spread) + (before + after) * spread;
      before = here;
    }
    const up = 2 * Math.PI * mix(26, 9, motion.smoothing) * pace;
    const down = 2 * Math.PI * mix(15, 6, motion.smoothing) * motion.fall * pace;
    const upDamping = 1.02 - 0.42 * motion.elasticity;
    const downDamping = 1 - 0.3 * motion.elasticity;
    const steps = Math.max(1, Math.ceil(Math.min(dt, 0.1) * 300));
    const h = Math.min(dt, 0.1) / steps;
    for (let i = 0; i < count; i += 1) {
      let x = value[i];
      let v = velocity[i];
      const goal = target[i];
      for (let s = 0; s < steps; s += 1) {
        const rising = goal > x;
        const w = rising ? up : down;
        v += (w * w * (goal - x) - 2 * (rising ? upDamping : downDamping) * w * v) * h;
        x += v * h;
      }
      if (x < 0) {
        x = 0;
        v = 0;
      }
      value[i] = Math.min(x, 1.12);
      velocity[i] = v;
      if (value[i] >= peak[i]) {
        peak[i] = value[i];
        peakSpeed[i] = 0;
        peakHold[i] = 0.13;
        this.ghost[i] = 1;
      } else if (peakHold[i] > 0) peakHold[i] -= dt;
      else {
        peakSpeed[i] += dt * 5.5 * motion.fall;
        peak[i] = Math.max(value[i], peak[i] - peakSpeed[i] * dt);
        this.ghost[i] *= Math.exp(-dt / 0.2);
      }
    }
    this.highlight += dt * (3 + 25 * engine.loud * (0.35 + 0.65 * engine.bassPresence) + 14 * engine.tension);
  }
};
var Veil = class {
  constructor(count, { round = 0.8, frequency = 5, damping = 0.6, tension = 0.1 } = {}) {
    this.count = count;
    this.round = round;
    this.frequency = frequency;
    this.damping = damping;
    this.tension = tension;
    this.value = new Float32Array(count);
    this.velocity = new Float32Array(count);
    this.target = new Float32Array(count);
    this.weights = null;
  }
  /** What each bar counts for each point. It only depends on how many there are. */
  weigh(n) {
    const { count, round } = this;
    this.bars = n;
    this.weights = Array.from({ length: count }, (_, i) => {
      const at = i / (count - 1) * n - 0.5, from = Math.max(0, Math.ceil(at - 3 * round)), w = [];
      for (let j = from; j <= Math.min(n - 1, at + 3 * round); j += 1) w.push(Math.exp(-0.5 * ((j - at) / round) ** 2));
      return { from, w, sum: w.reduce((a, b) => a + b, 0) };
    });
  }
  /** `bars`: a BarField. */
  step(bars, dt) {
    const { count, target } = this;
    const heights = bars.target;
    if (this.bars !== bars.count) this.weigh(bars.count);
    for (let i = 0; i < count; i += 1) {
      const { from, w, sum: weight } = this.weights[i];
      let sum = 0;
      for (let j = 0; j < w.length; j += 1) {
        const v = heights[from + j];
        sum += w[j] * v * v * v;
      }
      target[i] = weight > 0 ? Math.cbrt(sum / weight) : 0;
    }
    follow(this, dt);
    return this.value;
  }
};
var follow = ({ count, value, velocity, target, frequency, damping, tension }, dt) => {
  const steps = Math.max(1, Math.ceil(Math.min(dt, 0.1) * 240));
  const h = Math.min(dt, 0.1) / steps;
  const w = frequency * Math.PI * 2;
  for (let s = 0; s < steps; s += 1) {
    for (let i = 0; i < count; i += 1) {
      const a = value[i > 0 ? i - 1 : i];
      const b = value[i + 1 < count ? i + 1 : i];
      const goal = target[i];
      const stiff = goal > value[i] ? 2.6 : 1;
      velocity[i] += (w * w * (stiff * (goal - value[i]) + tension * (a + b - 2 * value[i])) - 2 * damping * w * Math.sqrt(stiff) * velocity[i]) * h;
    }
    for (let i = 0; i < count; i += 1) value[i] = Math.max(0, value[i] + velocity[i] * h);
  }
};

/** `PITCH`: distance between two beams of the same side. */
var WAVES = 4, ROLL = 0.215, PITCH = 330;
var WORLD = `
in vec2 vDu;
uniform sampler2D uArtA;
uniform sampler2D uArtB;
uniform sampler2D uSharp;
uniform sampler2D uSharpB;
uniform float uFade;
uniform vec4 uMap;        // centre (du), 1 / size, rotation
uniform vec2 uFocus;
uniform float uLum;
uniform float uCalm;
uniform float uContrast;
uniform vec3 uDeep;
uniform vec3 uMist;
uniform vec3 uRipple;     // amplitude of the fine ripple, of the slow flow, time
uniform vec2 uHeart;
vec3 art(sampler2D s, vec2 uv) {
  vec2 t = vec2(0.5 / 640.0);
  return (texture(s, uv + t).rgb + texture(s, uv - t).rgb + texture(s, uv + vec2(t.x, -t.y)).rgb + texture(s, uv + vec2(-t.x, t.y)).rgb) * 0.25;
}
void main() {
  vec2 p = vDu;
  float far = smoothstep(150.0, 620.0, length(p - uHeart));
  vec2 slow = vec2(noise(p * 0.0062 + vec2(uRipple.z * 0.31, 3.0)), noise(p * 0.0062 + vec2(9.0, -uRipple.z * 0.27))) - 0.5;
  p += slow * uRipple.y * 60.0;
  // Fine water lines, strongest away from the centre, never evenly spread.
  float where = far * smoothstep(0.42, 0.78, noise(p * 0.004 + vec2(-uRipple.z * 0.2, uRipple.z * 0.13)));
  float phase = p.y * 0.34 + slow.x * 22.0 + noise(p * 0.014) * 6.0;
  p.x += sin(phase + uRipple.z * 7.0) * uRipple.x * where;
  p.y += cos(phase * 0.7 - uRipple.z * 5.0) * uRipple.x * 0.5 * where;
  float s = sin(uMap.w), c = cos(uMap.w);
  vec2 uv = mat2(c, -s, s, c) * (p - uMap.xy) * uMap.z + uFocus;
  uv = abs(1.0 - abs(1.0 - uv));       // mirrored past the edge
  vec3 a = mix(art(uArtA, uv), texture(uSharp, uv).rgb, 0.8);
  if (uFade < 1.0) a = mix(mix(art(uArtB, uv), texture(uSharpB, uv).rgb, 0.8), a, uFade);
  float y = dot(a, vec3(0.2126, 0.7152, 0.0722));
  a = max(mix(vec3(y), a, 1.18), 0.0);
  // In the calm the picture sinks into one color.
  a = mix(a, (uMist * 0.3 + uDeep * 1.1) * y * 1.35, uCalm * 0.74);
  a = mix(a, a * a * (3.0 - 2.0 * a), uContrast);
  vec3 color = a * uLum;
  // The dark end leans into the song's deep color.
  color += uDeep * (0.05 + 0.24 * (1.0 - y)) * (0.35 + 0.65 * uLum) * 0.55 * (1.0 - 0.8 * uCalm);
  color = mix(color, uMist * y * uLum, 0.08);
  outColor = vec4(color, 1.0);
}`;
var LENS = `
in vec2 vUv;
in vec2 vDu;
uniform sampler2D uWorld;
uniform vec2 uHeart;
uniform vec2 uStretch;    // du
uniform float uRadial;    // extra stretch away from the heart
uniform vec2 uBand;       // where red and blue sit along the pull (0..1), how sharp each color stays
uniform vec4 uFronts[${WAVES}]; // radius, strength, width
uniform vec2 uZoom;       // about the heart, twist
uniform vec4 uPaneA;      // a point on the edge, unit normal
uniform vec4 uPane;       // tint, amount
uniform float uWash;      // how much of its own color the pane adds
uniform vec4 uEdge;       // color, amount
uniform float uOpaque;
uniform float uCrest;
uniform vec3 uRim;       // light on the body's edge: radius, strength, angle
uniform vec3 uAccent;
uniform vec3 uGlow;
uniform sampler2D uCells;  // the mirror: slant of the piece (rg), distance to its edge, its number
uniform vec4 uMirror;      // how far the pieces lean, light on the cracks, light on single pieces, which ones
uniform vec4 uBeam;        // phase, turns, opacity, light
uniform float uBurst;      // light that breaks out behind the bars
const int TAPS = 9;
// Glass beams that only ever travel outwards. A pixel lies behind exactly one front, so there is nothing to loop over.
float strip(float back, float from, float to) { float px = 1.17 / uView.x; return smoothstep(from - px, from + px, back) * (1.0 - smoothstep(to - px, to + px, back)); }
vec2 toUv(vec2 du) { vec2 q = (du * uView.xy + uView.zw) / uRes; return vec2(q.x, 1.0 - q.y); }
void main() {
  vec2 p = vDu;
  float side = dot(vDu - uPaneA.xy, uPaneA.zw), px = 1.0 / uView.x;
  vec4 cell = texture(uCells, vUv);
  float glass = 1.0 - smoothstep(-px, px, side), lit = step(0.70, fract(cell.a * 17.0 + uMirror.w * 0.618));
  p += (cell.rg - 0.5) * uMirror.x * glass;
  vec2 mid = 0.5 * uRes / uView.xy, bq = abs(vDu - mid);
  float bd = bq.x + bq.y * 0.62, bk = ceil((bd - uBeam.x) / ${PITCH}.0), front = uBeam.x + bk * ${PITCH}.0, back = front - bd, far = mid.x + mid.y * 0.62;
  float beam = uBeam.z * (1.0 - smoothstep(front * 0.34, front * 0.74, bq.y)) * smoothstep(190.0, 420.0, front) * (1.0 - smoothstep(far * 0.82, far + 60.0, front));
  float plate = beam * strip(back, 0.0, 150.0) * (1.0 - back / 210.0);
  p.x -= sign(vDu.x - mid.x) * plate * 34.0;
  vec2 off = p - uHeart;
  float r = length(off) + 0.001;
  vec2 n = off / r;
  float crest = 0.0;
  for (int i = 0; i < ${WAVES}; i++) {
    if (abs(uFronts[i].y) < 0.0005) continue;
    float g = (r - uFronts[i].x) / uFronts[i].z;
    float bump = exp(-g * g) * uFronts[i].y;
    // Pushed out ahead of the crest and drawn in behind it.
    p -= n * bump * g * 30.0 + n * bump * 11.0;
    crest += bump;
  }
  float twist = uZoom.y * exp(-r / 260.0);
  vec2 around = vec2(-off.y, off.x) * twist;
  p = uHeart + (p - uHeart) * (1.0 - uZoom.x) + around;
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  vec2 pull = uStretch + n * uRadial * smoothstep(40.0, 520.0, r);
  pull *= 1.0 + crest * 1.4;
  vec3 sum = vec3(0.0), weight = vec3(0.0);
  float cover = 0.0;
  // Nothing pulls: all nine samples would fall on the same pixel.
  bool still = dot(pull, pull) * uView.x * uView.x < 0.09;
  if (still) {
    vec4 c = texture(uWorld, toUv(p));
    sum = c.rgb;
    weight = vec3(1.0);
    cover = c.a * float(TAPS);
  } else for (int i = 0; i < TAPS; i++) {
    float t = (float(i) + 0.5 + jitter * 0.8) / float(TAPS) * 2.0 - 1.0;
    vec4 c = texture(uWorld, toUv(p + pull * t));
    vec3 w = exp(-pow((vec3(t) - vec3(uBand.x, 0.0, -uBand.x)) * uBand.y, vec3(2.0)));
    sum += c.rgb * w;
    weight += w;
    cover += c.a;
  }
  vec3 color = sum / weight;
  float a = mix(cover / float(TAPS), 1.0, uOpaque);
  color += uAccent * crest * uCrest * 0.35;
  float beside = (r - uRim.x) / 9.0;
  float rim = exp(-beside * beside) * smoothstep(0.3, 0.95, dot(n, vec2(cos(uRim.z), sin(uRim.z)))) * uRim.y;
  color += mix(vec3(1.0), uAccent, 0.45) * rim;
  a = max(a, rim * uCrest);
  // Light, not paint: the picture under a beam or in a lit piece gets brighter and keeps its colours.
  vec3 ink = mod(bk - uBeam.y, 2.0) < 0.5 ? uAccent : uGlow;
  color *= 1.0 + plate * (0.65 + 0.75 * uBeam.w) + glass * ((cell.a - 0.5) * 0.34 + lit * uMirror.z * 1.5);
  color += beam * (strip(back, 0.0, 4.0) * mix(ink, vec3(1.0), 0.65) * (0.55 + 0.45 * uBeam.w) + strip(back, 10.0, 14.0) * ink * 0.6 + strip(back, 166.0, 170.0) * ink * 0.35 * smoothstep(320.0, 440.0, front));
  float crack = 1.0 - smoothstep(0.35, 0.35 + px * 1.5, cell.b * 24.0);
  vec3 prism = 0.5 + 0.5 * cos(6.2832 * (cell.a * 3.0 + vDu.y * 0.0016 + vec3(0.0, 0.33, 0.67)));
  color += glass * crack * mix(prism, vec3(1.0), 0.45) * uMirror.y * (0.35 + 0.65 * fract(cell.a * 29.0));
  float hd = length((vDu - uHeart) * vec2(0.8, 1.0));
  color = color * (1.0 + 1.5 * uBurst * exp(-hd / 260.0)) + mix(uAccent, vec3(1.0), 0.7) * uBurst * 0.46 * exp(-hd * hd / 32000.0);
  float pane = smoothstep(-px, px, side) * uPane.a * (0.72 + 0.28 * smoothstep(0.0, 260.0, side));
  float y = dot(color, vec3(0.2126, 0.7152, 0.0722));
  vec3 tinted = color * (0.12 + 0.36 * uPane.rgb / max(max(uPane.r, uPane.g), max(uPane.b, 0.001))) + uPane.rgb * uWash * (1.0 - 0.6 * y);
  color = mix(color, tinted, pane * mix(1.0, a, 1.0 - uOpaque));
  a = max(a, pane * 0.55 * (1.0 - uOpaque));
  if (uOpaque < 0.5) color += uPane.rgb * pane * 0.4;
  // The pane's edge: light on dark, dark on light.
  float line = 1.0 - smoothstep(1.3, 1.3 + px * 1.3, abs(side));
  // Its coloured twin on the dark side, and the light that leaks through the slit.
  color += uAccent * uEdge.a * ((1.0 - smoothstep(1.2, 1.2 + px * 1.3, abs(side - 13.0))) * 0.8 + step(0.0, side) * exp(-side / 46.0) * 0.30) * uOpaque;
  color = mix(color, abs(uEdge.rgb - color * 0.92), saturate(line) * uEdge.a);
  a = max(a, saturate(line) * uEdge.a * (1.0 - uOpaque));
  outColor = vec4(color, a);
}`;
var ENVELOPE = `
in vec2 vDu;
uniform vec4 uBox;        // x, w, baseline, height
uniform vec2 uCounts;     // points of the smooth curve, nodes of the second one
uniform vec3 uDeep;
uniform vec3 uGlow;
uniform vec3 uAccent;
uniform float uFill;
uniform float uLean;
uniform int uLayer;       // 0 the filled area, 1 the lines
float point(float i, int row, float n) { return texelFetch(uData, ivec2(int(clamp(i, 0.0, n - 1.0)), row), 0).x; }
float curve(float x) {
  float n = uCounts.x, t = saturate(x) * (n - 1.0), i = floor(t), f = t - i;
  float a = point(i - 1.0, 1, n), b = point(i, 1, n), c = point(i + 1.0, 1, n), d = point(i + 2.0, 1, n);
  return b + 0.5 * f * (c - a + f * (2.0 * a - 5.0 * b + 4.0 * c - d + f * (3.0 * (b - c) + d - a)));
}
float node(float i) { return point(i, 2, uCounts.y) * uBox.w * 1.2 + 13.0; }
void main() {
  float up = uBox.z - vDu.y;
  float x = (vDu.x - up * uLean - uBox.x) / uBox.y;
  float px = 1.0 / uView.x;
  float inside = step(0.0, x) * step(x, 1.0);
  float lift = 5.0;
  float h = curve(x) * uBox.w + lift;
  float e = 0.003;
  float g = (curve(x + e) - curve(x - e)) * uBox.w / (2.0 * e * uBox.y);
  float s = (up - h) / sqrt(1.0 + g * g);
  if (uLayer == 0) {
    float area = (1.0 - smoothstep(-px, px, s)) * step(0.0, up) * inside;
    float shade = saturate(up / max(h, 1.0));
    vec3 c = mix(uDeep * 0.42, mix(uDeep, uGlow, 0.16), shade);
    outColor = vec4(c, 1.0) * area * uFill;
    return;
  }
  float smoothLine = (1.0 - smoothstep(0.5, 0.5 + px * 1.3, abs(s))) * inside;
  // The second line runs above, with a node at every measured point.
  float n = uCounts.y;
  float t = (x * uBox.y + 1.0) / uBox.y * (n - 1.0);
  float i = floor(clamp(t, 0.0, n - 2.0));
  float step1 = uBox.y / (n - 1.0), d = 1e3, nodes = 1e3;
  float over = step(-0.002, x) * step(x, 1.002);
  // A line chart: straight from one measured point to the next. The neighbours count too, so that the corners close.
  for (float j = -1.0; j <= 1.0; j++) {
    float at = clamp(i + j, 0.0, n - 2.0);
    vec2 a = vec2(at * step1, node(at)), e = vec2(step1, node(at + 1.0) - a.y), q = vec2(t * step1, up) - a;
    d = min(d, length(q - e * saturate(dot(q, e) / dot(e, e))));
    nodes = min(nodes, min(length(q), length(q - e)));
  }
  float m = max(1.0 - smoothstep(0.42, 0.42 + px * 1.3, d), 1.0 - smoothstep(3.1 - px, 3.1 + px, nodes)) * over;
  float whole = max(smoothLine, m * 0.92);
  outColor = vec4(vec3(0.985, 0.99, 1.0), 1.0) * whole;
}`;

// The mirror's pieces: straight cracks, long along one slant. Drawn once for a window size.
var CELLS = `in vec2 vDu;
vec2 seedAt(vec2 c) { return c + 0.5 + 0.44 * (vec2(hash21(c + 3.7), hash21(c.yx * 1.3 + 19.1)) * 2.0 - 1.0); }
void main() {
  // lengthways 330, across 120
  vec2 q = mat2(0.829, 0.559, -0.559, 0.829) * vDu; q = vec2(q.x / 128.0, q.y / 300.0);
  vec2 g = floor(q), near = vec2(0.0), home = vec2(0.0); float best = 99.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 c = g + vec2(x, y), d = seedAt(c) - q; float l = dot(d, d); if (l < best) { best = l; near = d; home = c; } }
  float edge = 9.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { vec2 d = seedAt(home + vec2(x, y)) - q; if (dot(d - near, d - near) > 1e-5) { vec2 n = d - near; float l = length(n / vec2(128.0, 300.0)); edge = min(edge, dot(0.5 * (near + d), n) / max(l, 1e-6)); } }
  outColor = vec4(hash21(home + 7.0), hash21(home + 31.0), clamp(edge / 24.0, 0.0, 1.0), hash21(home + 53.0));
}`;
// ---- shaders of the picture: flat inks over the refracted cover
var HIST_W = 256, HIST_H = 56, HIST_EDGES = Float64Array.from({ length: HIST_H + 1 }, (_, b) => 45 * (13e3 / 45) ** (b / HIST_H));
var INK = `
vec3 inked(float t, float e, vec3 accent, vec3 glow) { t = fract(t);
  float a = smoothstep(0.0, e, t) * (1.0 - smoothstep(0.20, 0.20 + e, t)), b = smoothstep(0.20, 0.20 + e, t) * (1.0 - smoothstep(0.33, 0.33 + e, t)), d = smoothstep(0.60, 0.60 + e, t) * (1.0 - smoothstep(0.66, 0.66 + e, t));
  return mix(mix(vec3(0.99), accent, max(a, d)), glow, b); }
`;
// Time runs left to right, pitch upwards, loudness in five flat inks.
var SPECTRUM = `in vec2 vUv; in vec2 vDu; uniform vec4 uRect; uniform sampler2D uHist; uniform vec4 uRun; uniform vec3 uAccent, uGlow, uDeep;
void main() {
  float col = (1.0 - vUv.x) * 250.0, row = (1.0 - vUv.y) * ${HIST_H}.0 - 0.5; float r0 = floor(row), f = row - r0, v = 0.0;
  // a pixel can be wider than a moment: keep the loudest, not a random one
  for (int i = 0; i < 2; i++) { int x = int(mod(uRun.x - floor(col) - float(i) + ${HIST_W}.0 * 4.0, ${HIST_W}.0));
    v = max(v, mix(texelFetch(uHist, ivec2(x, int(max(r0, 0.0))), 0).r, texelFetch(uHist, ivec2(x, int(min(r0 + 1.0, ${HIST_H}.0 - 1.0))), 0).r, f)); }
  vec3 c = mix(uDeep * 0.16, uGlow * 0.75, smoothstep(0.10, 0.45, v)); c = mix(c, uAccent, smoothstep(0.42, 0.68, v)); c = mix(c, vec3(1.0), smoothstep(0.66, 0.92, v));
  float now = 1.0 - smoothstep(1.2, 2.4, col); outColor = vec4(mix(c * 0.84, vec3(1.0), now), 1.0) * mix(0.86, 1.0, max(now, smoothstep(0.1, 0.4, v)));
}`;
// Progress: a solid beam with the played part filled, no ticks.
var BEAM = `in vec2 vDu; uniform vec4 uBox; uniform vec4 uRun; uniform vec3 uAccent;
void main() { vec2 p = vDu - uBox.xy; float px = 1.0 / uView.x, at = uBox.z * uBox.w; float on = step(0.0, p.x) * step(p.x, uBox.z);
  float thin = on * (1.0 - smoothstep(0.6, 0.6 + px, abs(p.y))) * 0.55; float full = step(0.0, p.x) * (1.0 - smoothstep(at, at + px, p.x)) * (1.0 - smoothstep(3.0, 3.0 + px, abs(p.y)));
  float a = max(thin, full); outColor = vec4(vec3(0.99), 1.0) * a; }`;
// Both rows are drawn in one rectangle, column by column. Row 9 of the data holds what they leave behind.
var ROW_HEAD = INK + `in vec2 vDu; uniform vec4 uBox; uniform vec4 uBrush; uniform vec4 uCell; uniform vec4 uCount; uniform vec3 uAccent, uGlow, uDeep;
float upTo(float edge, float v) { float px = 1.0 / uView.x; return 1.0 - smoothstep(edge - px * 0.5, edge + px * 0.5, v); }
float span(float a, float b, float v) { return upTo(b, v) * (1.0 - upTo(a, v)); }
uniform vec4 uMore;  // opened by a hit, closed by a hit, 1 under the words, lean
vec4 over(vec4 a, vec4 b) { return a + b * (1.0 - a.a); }
uniform float uMelt;  // loud: the pieces run into columns
// What a bar leaves behind when it falls: a faint rest of the column, denser towards its end, and a thin bright edge on top. h the bar, g where its edge still hangs.
vec4 rest(float h, float g, float up, float pieces) {
  float tall = max(g - h, 0.0), t = saturate((up - h) / max(tall, 1.0)), in1 = upTo(g, up) * (1.0 - upTo(h, up)), cap = span(g - 1.7, g, up) * step(5.0, tall);
  return vec4(mix(mix(uGlow, uAccent, t), vec3(1.0), cap), 1.0) * max(pieces * in1 * 0.2 * (0.3 + 0.7 * t), cap * 0.6) * uCount.y;
}
#define COLUMN(P) vec2 at0 = P; float pitch = uBox.y / uCount.x, x = at0.x - uBox.x, i = floor(x / pitch), up = uBox.z - vDu.y; if (i < 0.0 || i >= uCount.x || up < 0.0) { outColor = vec4(0.0); return; } vec4 d = texelFetch(uData, ivec2(int(i), 0), 0), e = texelFetch(uData, ivec2(int(i), 9), 0); float wide = pitch * uCell.z, lx = x - (i + 0.5) * pitch, h = max(d.x * uBox.w, 2.2);
`;
// uCell: height of a piece, gap, share of the pitch that is filled, extra gap    uCount: bars, ghosts, seed
// Fine bars, and one set of slanted cuts that runs through all of them. A hit drives the slabs apart along the cuts and every other one aside.
var BLOCKS = ROW_HEAD + `void main() {
  float unit = uCell.x + uCell.y, grow = 1.0 + uCell.w / unit, y0 = (uBox.z - vDu.y) / grow, s0 = y0 + (vDu.x - uBox.x) * 0.36, k = floor(s0 / unit), f = s0 - k * unit;
  float aside = (mod(k, 2.0) * 2.0 - 1.0) * uCell.w * 0.5;
  COLUMN(vec2(vDu.x - aside, vDu.y))
  float slit = uCell.y + uCell.w * 0.5, whole = span(slit * 0.5, unit - slit * 0.5, f), col = span(-wide * 0.5, wide * 0.5, lx);
  // every slab takes one ink, so the brush runs along the cuts
  vec3 c = inked((i + 0.5) / uCount.x - uBrush.x + k * 0.085, 0.004, uAccent, uGlow);
  vec4 s = vec4(c, 1.0) * upTo(h, y0) * max(whole, step(h, 3.0));
  s = over(s, rest(h, e.x * uBox.w, y0, whole));
  outColor = s * col;
}`;
// Thin level slices, one above the other. A hit lifts them off each other; where it is loudest they almost run together.
var SLICES = ROW_HEAD + `void main() {
  COLUMN(vDu)
  // whole pixels, so that every slice is equally sharp
  float cell = max(1.0, floor(uCell.x * uView.x + 0.5)) / uView.x, each = cell + max(1.0, floor(uCell.y * uView.x + 0.5)) / uView.x, step1 = each * (1.0 + uCell.w / (uCell.x + uCell.y));
  float k = floor(up / step1), ly = up - k * step1, count = max(1.0, floor(h / each + 0.5)), col = span(-wide * 0.5, wide * 0.5, lx);
  vec3 c = inked((i + 0.5) / uCount.x - uBrush.x + (k + 0.5) * each / uBrush.y * 0.16, 0.004, uAccent, uGlow);
  float slice = upTo(cell, ly), grown = step1 / each;
  vec4 s = vec4(c, 1.0) * max(slice, uMelt) * step(k + 0.5, count) * upTo(count * step1, up);
  s = over(s, rest(count * step1, e.x * uBox.w * grown, up, slice));
  outColor = s * col;
}`;
// Hairlines that swell on a hit until they touch.
var NEEDLES = ROW_HEAD + `void main() {
  COLUMN(vDu)
  float w = mix(wide, pitch * 0.86, uMore.y), col = span(-w * 0.5, w * 0.5, lx), t = saturate(up / h);
  vec3 c = inked((i + 0.5) / uCount.x - uBrush.x + up / uBrush.y * 0.10, 0.004, uAccent, uGlow);
  float a = mix(0.42 + 0.58 * t * t, 1.0, uMore.y);
  vec4 s = vec4(c, 1.0) * a * upTo(h, up) * col;
  // a bright point rides on top; so close together, anything left behind would only be noise
  float r = pitch * 0.40; s = over(vec4(1.0) * (1.0 - smoothstep(r - 0.5 / uView.x, r + 0.5 / uView.x, length(vec2(lx, up - h - 3.0)))) * (1.0 - uMore.z), s);
  outColor = s;
}`;
// Leaning blades with a light and a dark side. Their points are cut against the lean.
var BLADES = ROW_HEAD + `void main() {
  COLUMN(vec2(vDu.x - (uBox.z - vDu.y) * uMore.w, vDu.y))
  float q = lx / wide + 0.5, tip = h - (1.0 - q) * wide * 1.9 * step(4.0, h), col = span(-wide * 0.5, wide * 0.5, lx), fold = upTo(0.0, lx - wide * 0.12);
  vec3 c = inked((i + 0.5) / uCount.x - uBrush.x + up / uBrush.y * 0.10, 0.004, uAccent, uGlow);
  c = mix(c * c * 0.62 + uDeep * 0.12, c, fold);
  vec4 s = vec4(c, 1.0) * upTo(max(tip, 2.0), up) * col;
  float cut = (1.0 - q) * wide * 1.9; s = over(s, rest(max(tip, 2.0), e.x * uBox.w - cut, up, mix(0.6, 1.0, fold)) * col);
  outColor = s;
}`;
// Paper cut along the last moments: six rows of the data hold them, each sheet lies behind and to the right of the one before.
var SHEETS = ROW_HEAD + `
const int SHEET[6] = int[6](3, 8, 10, 12, 13, 14);
float sheet(float x, int k) { int row = SHEET[k]; float t = saturate(x) * 39.0, i = floor(t), f = t - i;
  float a = texelFetch(uData, ivec2(int(max(i - 1.0, 0.0)), row), 0).x, b = texelFetch(uData, ivec2(int(i), row), 0).x, c = texelFetch(uData, ivec2(int(min(i + 1.0, 39.0)), row), 0).x, d = texelFetch(uData, ivec2(int(min(i + 2.0, 39.0)), row), 0).x;
  return max(0.0, b + 0.5 * f * (c - a + f * (2.0 * a - 5.0 * b + 4.0 * c - d + f * (3.0 * (b - c) + d - a)))) * uBox.w * 1.22 + 4.0; }
void main() {
  vec2 p = vDu; float up = uBox.z - p.y, side = uCell.x + uCell.w, rise = uCell.y + uCell.w * 0.8, w = uBox.y - side * 5.0; vec4 s = vec4(0.0);
  for (int j = 0; j < 6; j++) {
    float k = float(j), x = (p.x - uBox.x - k * side) / w, u = up - k * rise; if (x < 0.0 || x > 1.0) continue;
    float e = 0.004, h = sheet(x, j), g = (sheet(x + e, j) - sheet(x - e, j)) / (2.0 * e * w), d = (u - h) / sqrt(1.0 + g * g), px = 1.0 / uView.x;
    float body = (1.0 - smoothstep(-px, px, d)) * step(-k * rise, u), line = (1.0 - smoothstep(0.55, 0.55 + px * 1.2, abs(d))) * step(-k * rise, u);
    vec3 c = mix(mix(uGlow, uAccent, 0.35 * step(k, 1.5)), uDeep * 0.55, saturate((k - 1.0) / 4.5)); float solid = 1.0;
    if (j == 0) {
      // the first sheet is cut into fine bars
      float pitch = w / uCount.x, i = floor(x * uCount.x), lx = x * w - (i + 0.5) * pitch, half1 = pitch * mix(uCell.z, 1.0, uMore.y) * 0.5;
      c = mix(uDeep * 0.5, inked((i + 0.5) / uCount.x - uBrush.x + up / uBrush.y * 0.10, 0.004, uAccent, uGlow), uMore.y > 0.96 ? 1.0 : span(-half1, half1, lx));
    }
    s = over(s, vec4(mix(c, vec3(1.0), line * (j == 0 ? 1.0 : 0.75)), 1.0) * max(body * solid, line));
  }
  outColor = s;
}`;
// A printed halftone: the deeper under the edge, the larger the dot. A hit makes them run together.
var HALFTONE = ROW_HEAD + `void main() {
  COLUMN(vDu)
  float odd = mod(i, 2.0), j = floor(up / pitch - odd * 0.5), cy = (j + 0.5 + odd * 0.5) * pitch, deep = h - cy;
  float grow = 0.17 + 0.30 * smoothstep(-2.0, uBox.w * 0.34, deep) + 0.24 * uMore.y, r = pitch * grow * step(0.0, deep), px = 0.6 / uView.x;
  vec3 c = inked((i + 0.5) / uCount.x - uBrush.x + cy / uBrush.y * 0.16, 0.004, uAccent, uGlow);
  float dist = length(vec2(lx, up - cy)); vec4 s = vec4(c, 1.0) * (1.0 - smoothstep(r - px, r + px, dist)) * step(0.001, r);
  s = over(s, vec4(c, 1.0) * upTo(2.2, up));
  outColor = s;
}`;
// uCell.z runs to 1 on a hit: the bars close into one white mass, then split again
var FUSE = ROW_HEAD + `void main() {
  COLUMN(vDu)
  float col = uCell.z > 0.985 ? 1.0 : span(-wide * 0.5, wide * 0.5, lx);
  vec3 c = inked((i + 0.5) / uCount.x - uBrush.x + up / uBrush.y * 0.10, 0.004, uAccent, uGlow);
  vec4 s = vec4(c, 1.0) * upTo(h, up) * col;
  float flat1 = max(h, e.y * uBox.w); s = over(s, vec4(uAccent, 1.0) * upTo(flat1, up) * uCount.y);
  s = over(s, rest(flat1, e.x * uBox.w, up, 1.6));
  outColor = s;
}`;
// ---- the line along the top: the album as a cut wordmark, a white line that draws the sound, and printed tiles under the same brush as the bars
var TILE_KINDS = 10;
// uGrid: x, y, size of a tile, how many    uTurn: hits so far, how far the change has come, tiles shown, how bright the strokes are    uStroke: where the strokes begin, their foot, their height
var POSTER = INK + `in vec2 vDu; uniform vec4 uGrid, uTurn, uStroke; uniform vec2 uBrush; uniform float uKeep; uniform vec3 uAccent, uGlow;
float edge(float d) { return saturate(0.5 - d * uView.x); }
// one printed tile, p from 0 to 1, s its size
float tile(vec2 p, int kind, float s) {
  if (kind == 0) return edge((length(p - 0.5) - 0.5) * s);
  if (kind == 1) return edge((length(p) - 1.0) * s);
  if (kind == 2) return edge((length(p - vec2(1.0, 0.0)) - 1.0) * s);
  if (kind == 3) return edge((length(p - vec2(0.5, 1.0)) - 0.5) * s) + step(p.y, 0.5) * edge((abs(p.x - 0.5) - 0.5) * s) * 0.0;
  if (kind == 4) return edge((abs(length(p - 0.5) - 0.36) - 0.14) * s);
  if (kind == 5) return edge((abs(fract(p.x * 5.0) - 0.5) - 0.27) * s / 5.0);
  if (kind == 6) return edge((abs(fract(p.y * 5.0) - 0.5) - 0.27) * s / 5.0);
  if (kind == 7) { float r = length(p - vec2(0.0, 1.0)); return edge((abs(fract(r * 4.0) - 0.5) - 0.28) * s / 4.0) * edge((r - 1.0) * s); }
  if (kind == 8) return edge((p.x - p.y) * s * 0.707);
  return edge((max(length(p - vec2(0.0, 1.0)), length(p - vec2(1.0, 0.0))) - 1.0) * s);
}
void main() {
  vec2 p = vDu - uGrid.xy; float s = uGrid.z, i = floor(p.x / s), j = floor(p.y / s), a = 0.0, own = 0.0;
  if (i >= 0.0 && i < uTurn.z && j == 0.0) {
    float h = hash21(vec2(i, 3.0)), part = floor(h * 6.0), now = floor((uTurn.x + part) / 6.0), changed = step(mod(uTurn.x + part, 6.0), 0.5);
    vec2 q = fract(p / s); int fresh = int(hash21(vec2(i * 1.7, now + 5.0)) * ${TILE_KINDS}.0), old = int(hash21(vec2(i * 1.7, now + 4.0)) * ${TILE_KINDS}.0);
    float wipe = mix(1.0, step((q.x + q.y) * 0.5, uTurn.y), changed);
    a = mix(tile(q, old, s), tile(q, fresh, s), wipe) * uKeep; own = (hash21(vec2(i, now)) - 0.5) * 0.34;
  }
  // the same brush that runs over the bars, slanted
  vec3 c = inked(p.x / uBrush.y - uBrush.x + p.y / uBrush.y * 0.5 + own, 0.002, uAccent, uGlow);
  // three strokes in front of the wordmark, one after the other lit by a hit
  vec2 q = vec2(vDu.x - uStroke.x - (uStroke.y - vDu.y) * 0.38, uStroke.y - vDu.y); float pitch = uStroke.z * 0.62, k = floor(q.x / pitch), f = q.x - k * pitch;
  float m = step(0.0, k) * step(k, 2.0) * edge(abs(f - pitch * 0.27) - pitch * 0.27) * edge(abs(q.y - uStroke.z * 0.5) - uStroke.z * 0.5) * uStroke.w;
  vec3 l = mix(vec3(0.99), uAccent, step(abs(k - mod(uTurn.x, 3.0)), 0.5) * uTurn.w);
  // a soft shadow keeps them clear of a bright cover
  vec2 away = max(abs(q - vec2(pitch * 1.27, uStroke.z * 0.5)) - vec2(pitch * 1.27, uStroke.z * 0.5), 0.0); float shade = 0.5 * uStroke.w * exp(-dot(away, away) / 60.0) * (1.0 - m) * (1.0 - a);
  outColor = vec4(c * a + l * m, a + m + shade);
}`;
// Row 11 of the data holds the line. The nearest of a few pieces counts, so steep parts stay as thick as flat ones.
var SCOPE = `in vec2 vDu; uniform vec4 uBox; uniform vec3 uAccent; uniform float uKeep;
float at(float i) { return uBox.y - texelFetch(uData, ivec2(int(clamp(i, 0.0, 255.0)), 11), 0).x * uBox.w; }
void main() {
  float unit = uBox.z / 255.0, i = floor((vDu.x - uBox.x) / unit), d = 1e3;
  for (float k = -3.0; k <= 3.0; k++) { vec2 a = vec2(uBox.x + (i + k) * unit, at(i + k)), b = vec2(a.x + unit, at(i + k + 1.0)), q = vDu - a, e = b - a; d = min(d, length(q - e * saturate(dot(q, e) / dot(e, e)))); }
  float line = saturate((1.15 - d) * uView.x + 0.5), soft = exp(-d * d / 26.0) * 0.32;
  outColor = vec4(vec3(0.99) * line + uAccent * soft * (1.0 - line), line + soft * 0.5 * (1.0 - line)) * uKeep;
}`;
/** The host hands over loudness by pitch, not the sound itself. The line puts a wave of each pitch together again. */
var Scope = class {
  constructor() {
    this.count = 30;
    this.phase = Float64Array.from({ length: this.count }, (_, k) => hash(k * 3.3) * TAU);
    this.loud = new Float32Array(this.count);
    this.line = new Float32Array(DATA_WIDTH);
    this.sum = new Float64Array(DATA_WIDTH);
    this.taper = Float64Array.from({ length: DATA_WIDTH }, (_, i) => Math.max(0, Math.sin(Math.PI * i / (DATA_WIDTH - 1))) ** 0.4);
    this.turn = Array.from({ length: this.count }, (_, k) => {
      const a = TAU * 1.6 * 1.125 ** k / (DATA_WIDTH - 1);
      return [Math.cos(a), Math.sin(a)];
    });
    this.most = 0.02;
  }
  step(engine, dt, motion) {
    const { live, binWidth } = engine, { count, phase, loud, line } = this;
    let sum = 0;
    for (let k = 0; k < count; k += 1) {
      const lo = 40 * 150 ** (k / count), hi = 40 * 150 ** ((k + 1) / count);
      let v = 0;
      for (let b = Math.max(1, Math.round(lo / binWidth)); b <= Math.max(Math.round(lo / binWidth), hi / binWidth) && b < live.length; b += 1) v = Math.max(v, live[b]);
      loud[k] += (v - loud[k]) * ease(dt, v > loud[k] ? 0.012 : 0.05);
      sum += loud[k];
      phase[k] = (phase[k] + dt * (5 + k * 2.3) * (k % 2 ? 1 : -1) * Math.max(0.3, motion)) % TAU;
    }
    this.most = Math.max(sum, this.most * Math.exp(-dt / 6), 0.02);
    // Every wave is turned on from point to point instead of asking for a sine 7680 times a frame.
    const waves = this.sum.fill(0);
    for (let k = 0; k < count; k += 1) {
      if (loud[k] < 1e-9) continue;
      const [c, s] = this.turn[k];
      let a = loud[k] * Math.sin(phase[k]), b = loud[k] * Math.cos(phase[k]);
      for (let i = 0; i < DATA_WIDTH; i += 1) {
        waves[i] += a;
        const next = a * c + b * s;
        b = b * c - a * s;
        a = next;
      }
    }
    for (let i = 0; i < DATA_WIDTH; i += 1) line[i] = Math.tanh(4.5 * waves[i] / this.most * engine.scale) * this.taper[i];
    return line;
  }
};
/** The running brush over letters that are already there. */
var LETTERS = INK + `in vec2 vUv; in vec2 vDu; uniform sampler2D uInk; uniform vec4 uBrush; uniform float uAlpha; uniform vec3 uAccent, uGlow;
void main() { outColor = vec4(inked((vDu.x - uBrush.y + vDu.y * 0.5) / uBrush.z - uBrush.x, 0.003, uAccent, uGlow), 1.0) * texture(uInk, vUv).a * uAlpha; }`;
// ---- the picture
/** The row of bars, one entry per design. `bars`: how many, `h`: height of the row, `share`: width of a bar, `cell`/`seam`: size of a piece and of the cut between two,
    `rest`: whether a falling bar leaves something behind and the row smears when it is thrown; rows this dense stay clean without, `fill`: how dense the area under the curve is, `lean`: slant of the bars, `split`: how far the colours may part, as a share of the pitch,
    `small`: size of a piece under the words, `loose`: how far a hit drives the pieces apart. */
var ROWS = {
  blocks: { bars: 88, h: 346, share: 0.6, cell: 40, seam: 3, rest: 1, fill: 0.55, lean: 0, split: 0.12, small: 0.4, loose: 11 },
  slices: { bars: 54, h: 346, share: 0.72, cell: 2.6, seam: 2.2, rest: 1, fill: 0.9, lean: 0, split: 0.05, small: 0.75, loose: 1.3 },
  fuse: { bars: 76, h: 350, share: 0.5, cell: 0, seam: 0, rest: 1, fill: 0.5, lean: 0, split: 0.22 },
  needles: { bars: 132, h: 350, share: 0.3, cell: 0, seam: 0, rest: 0, fill: 0.4, lean: 0, split: 0.1 },
  blades: { bars: 46, h: 346, share: 0.84, cell: 0, seam: 0, rest: 1, fill: 0, lean: 0.3, split: 0.05 },
  sheets: { bars: 84, h: 300, share: 0.56, cell: 10, seam: 13, rest: 0, fill: 0, lean: 0, split: 0.12, small: 0.4, loose: 7 },
  dots: { bars: 80, h: 346, share: 1, cell: 0, seam: 0, rest: 0, fill: 0.45, lean: 0, split: 0.08 }
};
/** What the wordmark says when a song has neither an album nor a name. */
var UNNAMED = "Shardlight";
/** Height of one black bar above and below the picture. */
var barOf = (view, on) => on && !view.portrait ? Math.round(view.h * 0.0556) : 0;
/** Where everything sits. `full`: the row in the open picture, `low`: the row under the words, `cut`: a point on the slanted line and the direction to its dark side. */
var lookLayout = (view, edge, barred) => {
  const { w, h, portrait } = view, high = ROWS[edge].h, bar = barOf(view, barred);
  if (portrait) {
    const x = w * 0.075, wide = w * 0.85, base = h * 0.47, side = Math.min(wide * 0.36, h * 0.2), y = base + 78;
    return {
      bar, full: { x, w: wide, base, h: Math.min(high, h * 0.29) }, low: { x, w: wide, base: h - 80, h: 62 }, heart: [x + wide * 0.24, base - 40], cut: [0, base - 40, -0.309, 0.951],
      cover: [x, y, side], title: { x: x + side + 26, y: y + 70, width: wide - side - 26, size: 46, small: 20 }, spectrum: { x, y: y + side + 34, w: wide, h: 72 }, scale: { x, y: base + 18, w: wide },
      mark: { x, y: h * 0.075, cap: 24, width: wide * 0.6 }, tiles: { size: 34, count: 5, right: x + wide }, scope: { x, y: h * 0.075 + 42, w: wide, h: 20 },
      words: [x, h * 0.1, wide, h * 0.6], sub: h - 80 - 104
    };
  }
  // Left the sleeve with everything that is written about the song, right the bars; one thin line along the top.
  const y = (h - 720) / 2, x = 478, wide = w - 66 - x, low = h - 46, side = 336, lean = Math.atan2(0.5 * h, w * 0.33), line = y + 95;
  return {
    bar, full: { x, w: wide, base: y + 582, h: high }, low: { x: 84, w: w - 168, base: low, h: 56 }, heart: [x + wide * 0.22, y + 500], cut: [x - 30, y + 500, -Math.sin(lean), Math.cos(lean)],
    cover: [66, y + 146, side], title: { x: 66, y: y + 527, width: side, size: 47, small: 20 }, spectrum: { x: 66, y: y + 572, w: side, h: 54 }, scale: { x, y: y + 602, w: wide },
    mark: { x: 66, y: line + 9, cap: 18, width: side }, tiles: { size: 29, count: 8, right: w - 66 }, scope: { x: 0, y: line, w: 0, h: 15 },
    words: [84, 40, w - 168, low - 96 - 44 - 40], sub: low - 104
  };
};
/** What a moment of the song looks like between "words" and "full picture". Only the show writes one; without a show it is the full picture. */
var OPEN = { phase: "full", f: 1, squash: 1, show: 1, dim: 1, burst: 0, keep: 0 };
/** Drivers drop uniforms that a shader ends up not using. Setting one of those does nothing. */
var tolerant = (renderer) => {
  const kept = new Map(), none = () => {};
  return (program) => {
    const u = renderer.use(program);
    let safe = kept.get(u);
    if (!safe) kept.set(u, safe = new Proxy(u, { get: (all, name) => all[name] ?? none }));
    return safe;
  };
};
// Record only performance gestures. The automatic beam continues offscreen as a reference.
function safeTitle(name){return Array.from(String(name||"Untitled").normalize("NFC").replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g,"_").trim()).slice(0,52).join("")||"Untitled"}
class TapTake {
  constructor(){
    this.storage="shardlight.take.v1";this.views=new Set();
    this.keys={KeyF:"light",KeyJ:"heavy",KeyK:"roll",KeyD:"rest"};
    this.uniform=[0,0,0,0];
  }
  mount(stage,ctx,container){
    if(ctx.isPreview||ctx.staticMode)return ()=>{};
    this.detach?.();
    this.stage=stage;this.ctx=ctx;this.container=container;
    const down=e=>this.key(e,true),up=e=>this.key(e,false);
    const blur=()=>{if(this.take){this.release();this.event("blur");this.notice("失焦 · 回到播放器继续");}};
    const focus=()=>{if(this.take){this.event("focus");this.notice();}};
    document.addEventListener("keydown",down,true);document.addEventListener("keyup",up,true);
    window.addEventListener?.("blur",blur);window.addEventListener?.("focus",focus);
    const detach=()=>{
      if(this.detach!==detach)return;
      this.stop("unmount",false);
      document.removeEventListener("keydown",down,true);document.removeEventListener("keyup",up,true);
      window.removeEventListener?.("blur",blur);window.removeEventListener?.("focus",focus);
      clearTimeout(this.timeout);this.badge?.remove();this.badge=this.stage=this.ctx=this.container=this.detach=null;
    };
    return this.detach=detach;
  }
  notice(msg=""){
    clearTimeout(this.timeout);
    if(!this.badge){
      this.badge=document.createElement("div");
      this.badge.style.cssText="position:absolute;z-index:20;top:14px;left:50%;transform:translateX(-50%);max-width:95%;padding:7px 14px;border:1px solid #ffffff38;border-radius:12px;background:#141426df;color:#fff;font:600 13px/1.5 system-ui;pointer-events:none;text-align:center";
      this.container.appendChild(this.badge);
    }
    this.badge.textContent=this.take?"🔴 "+this.count+" · F 轻   J 重   K 连推   D 留白   Shift+R 结束  "+msg:msg;
    if(!this.take)this.timeout=setTimeout(()=>{this.badge?.remove();this.badge=null;},3800);
  }
  event(type,e,t=this.ctx.lyricTime.get()){
    const now=performance.now(),ms=Number.isFinite(t)?Math.round(t*1000):null;
    const row={type,ms,elapsed:Math.round(now-this.zero)};
    if(e && Number.isFinite(e.timeStamp) && e.timeStamp>0 && e.timeStamp<=now && now-e.timeStamp<5000)
      row.dispatchMs=Math.round(now-e.timeStamp);
    const local=this.stage.local,deck=local.matched && local.job?.deck;
    if(deck && Number.isFinite(deck.currentTime) && type!=="trackChange" && type!=="unmount"){
      row.deckMs=Math.round(deck.currentTime*1000);row.rate=deck.playbackRate;
    }
    this.take.events.push(row);return row;
  }
  start(){
    if(this.stage.flat || !this.stage.style){this.notice("需要 WebGL 才能显示三角");return;}
    const c=this.ctx,t=c.lyricTime.get();
    if(!Number.isFinite(t)||!c.song?.title){this.notice("请先打开歌曲");return;}
    this.zero=performance.now();this.songKey=this.stage.songKey;
    this.count=this.power=this.light=0;this.hold="";this.last=t;this.sample=-1;
    this.note=false;this.paused=c.isPaused();this.uniform.fill(0);
    this.take={format:"Shardlight/1",version:"0.14.3-beta",started:new Date().toISOString(),
      title:c.song.title,artist:c.song.artist,durationSec:c.getDuration(),earlyMs:Math.round(1000*(this.stage.local.early||0)),
      settings:Object.fromEntries(["director","single","glide","phraseMotion","motion","beams"].map(k=>[k,this.stage.style.settings?.[k]])),
      guide:"ms = raw lyric clock; deckMs = local audio clock if known; elapsed = session wall ms; dispatchMs = input queue delay only. No reaction correction. rest is intentional. Unmarked gaps are unknown.",
      engineColumns:["displayMs","hitMs","kind","force","beamWeight","cached","autoRoll","main","elapsedMs"],
      motionColumns:["displayMs","autoMelodySpeed","autoRollGapMs","autoMode","elapsedMs"],
      events:[],engine:[],motion:[]};
    this.event(this.paused?"armed":"start");this.stage.style.tapBeam=this.uniform;
    this.notice();this.stage.wake(.3);
  }
  release(e,t){
    if(!this.hold)return;
    this.event(this.hold+"End",e,t);this.hold="";this.notice();
  }
  silence(){
    this.power=this.light=0;this.uniform[2]=this.uniform[3]=0;
  }
  key(e,down){
    const action=this.keys[e.code];
    if(!down){
      if(this.take&&action===this.hold)this.release(e);
      return;
    }
    if(document.hidden||e.isComposing||e.metaKey||e.ctrlKey||e.altKey||
       e.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]'))return;
    const toggle=e.shiftKey&&e.code==="KeyR",save=e.shiftKey&&e.code==="KeyE";
    if(!toggle&&!save&&(!this.take||!action))return;
    if(save&&!this.take&&!this.read())return;
    e.preventDefault();e.stopImmediatePropagation();
    if(e.repeat)return;
    if(toggle){if(this.take)this.stop("stop",true);else this.start();return;}
    if(save){if(this.take)this.notice("先结束本局");else this.notice(this.download()?"已请求导出上一局":"请到本地鼓点缓存查看记录");return;}
    if(this.stage.songKey!==this.songKey){this.stop("trackChange",false);return;}
    if(this.ctx.isPaused()){this.notice("暂停中");return;}
    this.release(e);
    const hold=action==="rest"||action==="roll";
    this.event(action+(hold?"Start":""),e);
    if(hold){this.silence();this.hold=action;}
    else{
      const heavy=action==="heavy";
      this.power=Math.min(400,this.power+(heavy?156:59));this.light=heavy?1:.58;
    }
    this.count++;this.notice(({heavy:"重推",light:"轻推",roll:"连推",rest:"留白"})[action]);
  }
  frame(s,t,dt,jump){
    if(!this.take||this.stage!==s)return;
    if(s.songKey!==this.songKey||s.flat){this.stop("trackChange",false);return;}
    const w=s.style,d=s.engine.drums,u=this.uniform;
    w.tapBeam=u;
    const paused=this.ctx.isPaused();
    if(jump||paused!==this.paused){
      this.release(null,this.last);this.silence();
      if(jump)this.event("seek",null,t).fromMs=Math.round(this.last*1000);
      if(paused!==this.paused)this.event(paused?"pause":"play",null,t);
      this.paused=paused;this.sample=-1;this.notice(paused?"暂停中":"");
    }
    this.last=t;
    if(paused)return;
    const rolling=this.hold==="roll",step=this.power*(1-Math.exp(-dt/.085));
    this.power-=step;
    u[0]+=step+(rolling?1150*dt:0);
    while(u[0]>=PITCH){u[0]-=PITCH;u[1]=1-u[1];}
    this.light=rolling?1:this.light*Math.exp(-dt/.155);
    if(this.light<.003){this.light=0;this.power=0;}
    u[2]=Math.min(1,this.light*1.7);u[3]=this.light;
    const ms=Math.round(t*1000),elapsed=Math.round(performance.now()-this.zero);
    for(const h of d.struck){
      this.take.engine.push([ms,Number.isFinite(h.at)?Math.round(h.at*1000):ms,
        h.both?"KS":h.kind==="kick"?"K":"S",Math.round((h.force||0)*1000)/1000,beamWeight(w.settings,h),+!!d.scored,+!!w.rush,+!!w.director.main,elapsed]);
    }
    if(w.phrase.cooldown===.19 && !this.note)this.event("autoNote",null,t);
    this.note=w.phrase.cooldown===.19;
    if(ms>=this.sample){
      this.sample=ms+95;
      this.take.motion.push([ms,Math.round(w.phrase.speed),Math.round(w.rush*1000),w.director.mode,elapsed]);
    }
    if(this.take.engine.length+this.take.motion.length+this.take.events.length>=60000)this.stop("limit",false);
  }
  stop(reason,exportNow){
    if(!this.take)return;
    this.release(null,reason==="stop"?this.ctx.lyricTime.get():this.last);
    this.event(reason,null,reason==="stop"?this.ctx.lyricTime.get():this.last);
    this.take.gestures=this.count;
    this.latest=JSON.stringify(this.take);this.take=null;
    if(this.stage.style)this.stage.style.tapBeam=null;
    let kept=true;
    try{localStorage.setItem(this.storage,this.latest);}catch{kept=false;}
    for(const fn of this.views)fn();
    const ok=exportNow&&this.download();
    this.notice(this.count+" 次 · "+(ok?"已请求导出":"录制已结束")+" · "+(kept?"Shift+E 重导":"请尽快复制本局"));
    if(reason==="stop")this.stage.wake(.3);
  }
  read(){
    if(this.latest)return this.latest;
    try{return localStorage.getItem(this.storage);}catch{return null;}
  }
  download(){
    const data=this.read();if(!data)return false;
    try{
      const url=URL.createObjectURL(new Blob([data],{type:"application/json"}));
      setTimeout(()=>URL.revokeObjectURL(url),15000);
      const a=document.createElement("a");
      a.href=url;a.download="Shardlight-Take-"+safeTitle(JSON.parse(data).title)+"-"+Date.now()+".json";
      document.body.appendChild(a);try{a.click();}finally{a.remove();}
      return true;
    }catch{return false;}
  }
  panel(box,zh){
    const add=(tag,cn,en)=>{
      const e=document.createElement(tag);e.textContent=zh?cn:en;box.append(e);return e;
    };
    add("strong","手动打点 · 录一局","Manual beam performance");
    add("small","回到碎光播放画面，Shift+R 开始或结束。F 轻推，J 重推，按住 K 连推，按住 D 留白。仅在本机保存最近一局，含曲名、歌手和时间线。","In the player press Shift+R to start or stop. F light, J heavy, hold K for a roll or D for rest. Only the last take is stored locally with title, artist and timing.");
    const dl=add("button","导出上一局 JSON","Export last JSON"),copy=add("button","展开记录以便复制","Show text for copying"),text=add("textarea","","");
    dl.type=copy.type="button";text.readOnly=true;text.rows=6;
    const sync=()=>{text.hidden=true;text.value="";dl.disabled=copy.disabled=!this.read();};
    const reveal=()=>{text.hidden=false;text.value=this.read()||"";text.select();};
    dl.onclick=()=>{if(!this.download())reveal();};copy.onclick=reveal;
    this.views.add(sync);sync();return ()=>this.views.delete(sync);
  }
}

class DirectionMarks {
  constructor(folium){
    this.folium = folium;
    this.names=["main","phrase","hide","old"];
    this.key="";this.rows=[];this.next=0;
  }
  state(){
    try{return this.folium.playback.getState();}catch{return null;}
  }
  sync(s){
    const key=s?.source && s.id ? "shardlight.beams.v1."+JSON.stringify([s.source,s.id]):"";
    if(this.key===key)return;
    this.key=key;this.rows=[];this.failed=false;
    if(!key)return;
    try{
      const list=JSON.parse(localStorage.getItem(key)??"[]");
      let end=0;
      for(const [a,b,m] of list){
        if(!Number.isFinite(a)||!Number.isFinite(b)||a<end||b<=a||!this.names.includes(m))throw Error();
        this.rows.push([a,b,m]);end=b;
      }
    }catch{this.rows=[];this.failed=true;}
  }
  at(title,t){
    const now=performance.now();
    if(this.title!==title || now>=this.next){
      this.title=title;this.next=now+200;
      const s=this.state()?.song;
      this.sync(title && s?.title && title!==s.title ? null:s);
    }
    let l=0,r=this.rows.length;
    while(l<r){const mid=(l+r)>>>1;if(this.rows[mid][1]<=t)l=mid+1;else r=mid;}
    const row=this.rows[l];
    return row && row[0]<=t ? row[2]:null;
  }
  save(rows){
    if(!this.key||this.failed)return false;
    try{localStorage.setItem(this.key,JSON.stringify(rows));this.rows=rows;return true;}
    catch{return false;}
  }
  panel(box,zh){
    const say=(a,b)=>zh?a:b;
    const add=(root,tag,text="")=>{
      const e=document.createElement(tag);e.textContent=text;root.append(e);
      if(tag==="button")e.type="button";
      return e;
    };
    const group=add(box,"div");
    group.style.cssText="display:grid;gap:6px;border-top:1px solid #8885;padding-top:10px";
    add(group,"strong",say("三角导演 · 本机分段","Beam director · local sections"));
    const name=add(group,"div");
    add(group,"small",say("填写起止秒数，标记优先于自动设置。删除后恢复。","Enter seconds. Marks override automatic settings until removed."));
    const line=add(group,"div");
    line.style.cssText="display:flex;gap:6px;flex-wrap:wrap;align-items:center";
    const makeTime=label=>{
      const field=add(add(line,"label",label),"input");
      field.type="number";field.min="0";field.step="0.01";field.style.width="6em";
      add(line,"button",say("取当前","Now")).onclick=()=>{
        const s=refresh();
        if(this.key && Number.isFinite(s?.position))field.value=s.position.toFixed(2);
      };
      return field;
    };
    const start=makeTime(say("起 ","From ")),end=makeTime(say("止 ","To "));
    const choice=add(line,"select");
    const labels=zh?["只跟主底鼓","只留旋律轻推","隐藏三角","原版推力"]:["Main kicks","Melody only","Hide beams","Original"];
    this.names.forEach((m,i)=>add(choice,"option",labels[i]).value=m);
    const button=add(line,"button",say("保存","Save")),message=add(group,"small"),list=add(group,"div");
    let shown,drawn;
    const write=rows=>{
      if(this.save(rows)){refresh();message.textContent=say("已保存","Saved");}
      else message.textContent=say("本机存储不可用","Storage unavailable");
    };
    const refresh=()=>{
      const s=this.state();this.sync(s?.song);this.next=0;
      if(shown===this.key && drawn===this.rows)return s;
      if(shown!==this.key){start.value=end.value="";message.textContent="";}
      shown=this.key;drawn=this.rows;list.textContent="";
      name.textContent=shown?s.song.title:say("请先播放歌曲","Play a song first");
      button.disabled=!shown||this.failed;
      if(this.failed)message.textContent=say("无法读取本机标记","Cannot read marks");
      for(const row of this.rows){
        const [a,b,m]=row,entry=add(list,"div",a+" – "+b+" s · "+labels[this.names.indexOf(m)]+" ");
        add(entry,"button",say("删除","Remove")).onclick=()=>{
          refresh();if(this.rows.includes(row))write(this.rows.filter(v=>v!==row));
        };
      }
      return s;
    };
    button.onclick=()=>{
      refresh();
      const a=start.valueAsNumber,b=end.valueAsNumber;
      if(!(Number.isFinite(a)&&Number.isFinite(b)&&a>=0&&b>a)){
        message.textContent=say("结束秒数应大于起始秒数","Enter a valid range");return;
      }
      const rows=this.rows.filter(([x,y])=>x!==a||y!==b);
      if(rows.some(([x,y])=>a<y&&b>x)){
        message.textContent=say("区间重叠，请先删除旧标记","Remove overlapping sections first");return;
      }
      write([...rows,[a,b,choice.value]].sort((x,y)=>x[0]-y[0]));
    };
    refresh();const timer=setInterval(refresh,600);
    return ()=>clearInterval(timer);
  }
}
// The director owns beam motion only. Never synthesize a drum or move an event.
class BeamDirector {
  constructor(){this.reset();}
  reset(){
    this.mode="";
    this.period=this.until=this.rollUntil=this.roll=this.lastTime=0;
    this.anchor=this.lastPicked=this.verified=this.leadEnd=-100;this.main=false;
    this.live={at:[],kinds:[],size:[],minor:[]};
  }
  // Estimate the interval between alternating accents. Ignore isolated flams.
  // Prefer the stronger, more persistent lane; retain phase through short fills.
  choose(tr,t,manual){
    const a=tr.at;
    let l=tr.upTo ? tr.upTo(t-2.45):0;
    while(l<a.length && a[l]<t-2.45)l++;
    const r=tr.upTo ? tr.upTo(t+1.55):a.length;
    if(r-l<6 || a[r-1]-a[l]<.85)return;
    let fast=0, near=0, kicks=0;
    for(let i=l;i<r;i++){
      if(tr.kinds[i]&1)kicks++;
      if(i>l){
        const d=a[i]-a[i-1];
        if(d>=.116 && d<.235)fast++;
        if(d<.116)near++;
      }
    }
    const n=r-l;
    if(kicks<3 || near>n*.34 || fast<(manual ? .25:.5)*(n-1))return;
    const low=manual ? .245:.265, high=manual ? .57:.45;
    let best=0, period=0;
    // Vote with pairs of intervals so timing noise cancels on alternate beats.
    for(let p=low;p<=high;p+=.005){
      let fit=0;
      for(let i=l+2;i<r;i++){
        const error=Math.abs(a[i]-a[i-2]-p);
        fit+=Math.max(0,1-error/(p*.18));
      }
      if(fit>best){best=fit;period=p;}
    }
    if(!period || best<(n-2)*(manual ? .28:.43))return;
    let merit=0, anchor=0;
    const held=this.until>=t && Math.abs(this.period-period)<.035;
    for(let i=l;i<r;i++){
      if(!(tr.kinds[i]&1))continue;
      let strength=0, count=0, total=0, previous=-100;
      for(let j=l;j<r;j++){
        const k=Math.round((a[j]-a[i])/period);
        const residual=a[j]-a[i]-k*period;
        if(Math.abs(residual)>.19*period || k===previous || !(tr.kinds[j]&1))continue;
        previous=k;
        count++;total+=residual;
        strength+=(.48+.52*tr.size[j])*(tr.minor?.[j] ? .42 : 1)*(1-.4*Math.abs(residual)/(.19*period));
      }
      if(count<3 || count<.54*(a[r-1]-a[l])/period)continue;
      const ref=a[i]+total/count;
      if(held){
        const phase=(ref-this.anchor)/period;
        if(Math.abs(phase-Math.round(phase))<.22)strength*=1.65;
      }
      if(strength>merit){merit=strength;anchor=ref;}
    }
    if(!merit)return;
    this.anchor=anchor+Math.round((t-anchor)/period)*period;
    this.period=period;this.until=t+period*1.6;this.verified=t;
  }
  decide(drums,now,mode,glide,select=true){
    if(this.mode!==mode || this.cached!==drums.scored || now<this.lastTime-.06 || now-this.lastTime>.35){
      this.reset();this.mode=mode;this.cached=drums.scored;
    }
    this.lastTime=now;
    const auto=mode==="auto", main=mode==="main";
    const track=drums.scored ? drums.beamTrack : null;
    const clock=track ? drums.beamTime : now;
    let rush=glide && drums.scored && (auto || mode==="old") ? drums.rush : 0;
    for(const h of drums.struck){
      const t=Number.isFinite(h.at)?h.at:now-h.age;
      if(!track && (auto || main)){
        const q=this.live;
        if(t>(q.at.at(-1)??-1)+.025){
          q.at.push(t);q.kinds.push(h.kind==="kick"?1:2);q.size.push(h.force||.5);
          if(q.at.length>40){q.at.shift();q.kinds.shift();q.size.shift();}
          if(auto && glide && q.at.length>=5){
            const n=q.at.length, mean=(t-q.at[n-5])/4;
            let ok=mean>=.055 && mean<=.111, k=0;
            for(let j=n-5;j<n;j++){
              if(q.kinds[j]&1)k++;
              if(j>n-5 && Math.abs(q.at[j]-q.at[j-1]-mean)>mean*.23)ok=false;
            }
            if(ok && k>=2){this.roll=mean;this.rollUntil=t+mean*1.38;}
          }
        }
      }
      if((auto && select) || main)this.choose(track||this.live,t,main);
      // Bridge short gaps only while real kicks continue to confirm the phase.
      if(auto && select && h.kind==="kick" && t-this.verified<2.8 && t<=this.until && this.period){
        const phase=(t-this.anchor)/this.period;
        if(Math.abs(phase-Math.round(phase))<.16)this.until=t+this.period*2.22;
      }
      // Extend a confirmed cached roll to a matching first stroke, never into silence.
      if(auto && glide && !rush && track?.rush?.length){
        const i=track.upTo(t), a=track.at, r=track.rush;
        let l=0,u=r.length/3;
        while(l<u){const m=(l+u)>>>1;if(r[m*3]<=t)l=m+1;else u=m;}
        const gap=r[l*3+2], start=r[l*3];
        if(start-t<=gap && start>=t && start<=a[i] &&
           Math.abs(a[i]-t-gap)<gap*.28 && Math.abs(a[i+1]-a[i]-gap)<gap*.28){
          this.leadEnd=start;this.lead=gap;
        }
      }
      const locked=(main||auto && select) && this.period>0 && t<=this.until;
      if(locked || main){
        const x=locked?(t-this.anchor)/this.period:0;
        const take=h.kind==="kick" && (!locked || Math.abs(x-Math.round(x))<.22) &&
          t-this.lastPicked>=(locked?this.period*.62:.218);
        h.beamPick=take?1:0;
        if(take)this.lastPicked=t;
      }else if(mode==="hide" || mode==="phrase")h.beamPick=0;
    }
    if(auto && glide && track && !rush && clock<this.leadEnd)rush=this.lead;
    if(auto && glide && !track && now<this.rollUntil)rush=this.roll;
    this.main=main || (auto && select && this.period>0 && clock<=this.until && !rush);
    return rush||0;
  }
}
function beamWeight(settings, hit) {
  if(hit.beamPick!=null)return hit.beamPick;
  if (!settings.single) return 1;
  return hit.minor ? 0 : hit.between ? .2 : 1;
}
// Read-only motion analysis. The drum scorer, cache and transport never consume it.
// The spectrum is already smoothed by the host. Sample at 30 Hz, retain peaks
// spanning three observations and compare them to the surrounding noise floor.
class PhraseMotion {
  constructor() {
    this.reset();
  }
  reset(){
    this.clock=this.age=this.hold=this.note=this.speed=this.activity=0;
    this.confidence=this.novelty=this.cooldown=this.target=this.duck=0;
    this.reference=.006;
    this.ready=false;
    this.width=0;
    this.frames=0;
    this.previousLevel=0;
  }
  sample(engine,elapsed) {
    const x=engine.linear, hz=engine.binWidth;
    if(!hz || hz>100 || hz<1 || x.length<32 || 205/hz>380) {this.reset();return;}
    const end=Math.min(x.length-5,Math.ceil(3400/hz),384);
    const begin=Math.max(5,Math.ceil(205/hz));
    if(hz!==this.width || end!==this.end){
      this.width=hz;
      this.end=end;
      // Allocated once per analyser configuration, never per sample.
      if(this.last?.length!==end+5){
        this.last=new Float32Array(end+5);
        this.older=new Float32Array(end+5);
        this.floor=new Float32Array(end+5);
        this.ridges=new Float32Array(end+5);
        this.profile=new Float32Array(end+5);
      } else {
        this.last.fill(0); this.older.fill(0); this.profile.fill(0); this.ridges.fill(0);
      }
      this.frames=0;
    }
    const {floor,last,older,profile,ridges}=this;
    let sum=0, stable=0, top=0, clipped=0;
    for(let i=begin-4;i<end+5;i++){
      const v=x[i];
      floor[i]=Math.min(v,last[i],older[i]);
      older[i]=last[i];last[i]=v;
      if(i>=begin && i<end){
        sum+=v; stable+=floor[i]; top=Math.max(top,floor[i]);
        if(v>=CLIP_LEVEL*.98)clipped++;
      }
    }
    this.frames++;
    const alpha=ease(elapsed,.12);
    let salience=0, change=0, previous=0;
    for(let i=begin;i<end;i++){
      const v=floor[i];
      // Local contrast rejects a broadband rise even if its total energy is high.
      const side=(floor[i-4]+floor[i-3]+floor[i+3]+floor[i+4])*.25;
      const ridge=ridges[i]=Math.max(0,v-1.8*side-.00006);
      const prior=Math.max(profile[i],.86*profile[i-1],.86*profile[i+1]);
      salience+=ridge;
      change+=Math.max(0,ridge-prior);
      previous+=profile[i];
    }
    let cluster=0;
    for(let i=begin;i<end;i++){
      cluster=Math.max(cluster,ridges[i-1]+ridges[i]+ridges[i+1]);
      profile[i]+=(ridges[i]-profile[i])*alpha;
    }
    // Chords can fill the valleys around a peak. Look for persistent partials
    // at an integer ratio before relaxing the contrast requirement. A root
    // by itself or peaks spread uniformly through the band are insufficient.
    let harmonic=0;
    for(let i=begin;i*3+2<end;i++){
      if(floor[i]<top*.19 || floor[i]<floor[i-1] || floor[i]<=floor[i+1]) continue;
      const second=Math.max(ridges[2*i-1],ridges[2*i],ridges[2*i+1]);
      const third=Math.max(ridges[3*i-2],ridges[3*i-1],ridges[3*i],ridges[3*i+1],ridges[3*i+2]);
      harmonic=Math.max(harmonic,Math.min(floor[i],second*2.6,third*3.5));
    }
    const harmony=smoothstep(.12,.68,harmonic/(top+.0001));
    const coherence=stable/(sum+.0001);
    const contrast=salience/(stable+.0001);
    const clarity=Math.max(smoothstep(.075,.46,contrast),.78*harmony*smoothstep(.03,.18,contrast));
    const body=smoothstep(.00025,.0019,top)*smoothstep(.14,.57,coherence);
    const crowded=1-smoothstep(.04,.26,clipped/(end-begin));
    // A single stationary partial gets a small drift, not a choir-sized push.
    const variety=1-.77*smoothstep(.61,.96,cluster/(salience+.0001));
    const bassMask=1-.67*smoothstep(3,10,engine.lowPeak/(top+.0004));
    this.confidence=clarity*body*crowded*variety*bassMask;
    this.reference=Math.max(.0015,this.reference+(salience-this.reference)*ease(elapsed,salience>this.reference ? .18 : 2.2));
    const intensity=clamp(salience/this.reference);
    // A narrow, quickly dying ring can look tonal for just three frames.
    const falling=1-smoothstep(.48,.78,sum/(this.previousLevel+.0001));
    const rebound=this.solo && sum>this.previousLevel*1.25 && sum>this.valley*1.75 && this.valley>0;
    this.valley=Math.min(sum,(this.valley||sum)*Math.exp(elapsed/.22));
    this.previousLevel=sum;
    this.target=this.confidence*(.25+.75*intensity)*(1-.8*falling);
    this.novelty=change/(salience+.0001);
    // A note must persist before it can move anything. Ignore the initial
    // spectrum after a seek and do not turn a single click into a second hit.
    if(this.frames>8 && this.cooldown<=0 && this.duck<.45 && (this.novelty>.52 || rebound) && falling<.44 &&
       this.confidence>.21 && salience>.002 && previous<salience*2.4){
      this.note=Math.max(this.note,this.target*(rebound?1:smoothstep(.4,.85,this.novelty)));
      this.cooldown=.19;
    }
  }
  step(engine,dt,enabled,rush,solo) {
    if(!enabled || !engine.signal || !engine.binWidth || dt>.2){
      if(this.ready)this.reset();
      return;
    }
    if(!this.ready)this.valley=0;
    this.solo=solo;
    this.ready=true;
    this.cooldown-=dt;
    this.duck*=Math.exp(-dt/.105);
    if(!solo && (engine.drums.struck.length || rush)) {
      this.duck=1;
      this.note=this.activity=0;
    }
    this.clock+=dt;this.age+=dt;
    if(this.clock>=1/30-.00001){
      this.sample(engine,this.age);
      this.age=0;
      this.clock=Math.max(0,this.clock-1/30);
      if(this.clock>=1/30) this.clock=0;
    }
    const tau=this.target>this.hold ? .15 : .22;
    this.hold+=(this.target-this.hold)*ease(dt,tau);
    this.note*=Math.exp(-dt/.12);
    this.activity+=(this.note-this.activity)*ease(dt,.04);
  }
  mix(amount,push,glide,rush) {
    if(!this.ready || rush || !amount){
      this.speed=0;
      return 0;
    }
    // Use the headroom left by percussion. Never bank motion to replay later.
    const room=(1-clamp(push/95))*(1-clamp(glide/220))*(1-.8*this.duck);
    const velocity=Math.min(140,amount*(82*this.hold+122*this.activity));
    this.speed=room*velocity;
    return this.speed;
  }
}

var Look = class {
  constructor(renderer) {
    this.renderer = renderer;
    this.id = "prism";
    this.use = tolerant(renderer);
    this.post = new Post(renderer);
    this.parts = new Parts(renderer);
    this.sprites = new SpriteSheet(renderer);
    this.worldProgram = renderer.program("look-world", FULLSCREEN, WORLD);
    this.lens = renderer.program("look-lens", FULLSCREEN, LENS);
    this.envelope = renderer.program("look-envelope", RECT, ENVELOPE);
    this.cellsProgram = renderer.program("look-cells", FULLSCREEN, CELLS);
    this.cells = renderer.createTarget();
    this.spectrumProgram = renderer.program("look-spectrum", RECT, SPECTRUM);
    this.beamProgram = renderer.program("look-beam", RECT, BEAM);
    this.rows = {};
    this.sheets = Array.from({ length: 6 }, () => new Float32Array(40));
    this.sheetAt = 0;
    this.posterProgram = renderer.program("look-poster", RECT, POSTER);
    this.scopeProgram = renderer.program("look-scope", RECT, SCOPE);
    this.letters = renderer.program("look-letters", RECT, LETTERS);
    this.scope = new Scope();
    this.sinceDrum = 9;
    this.lastWeight = 0;
    this.struck = 0;
    this.sinceStruck = 9;
    this.world = renderer.createTarget();
    this.scene = renderer.createTarget();
    this.layer = renderer.createTarget();
    this.front = renderer.createTarget();
    this.particles = new ParticleField(renderer, 4, 11);
    this.smooth = new Veil(40, { round: 1.1, frequency: 12, damping: 0.68, tension: 0.12 });
    this.nodes = new Veil(18, { round: 1.3, frequency: 6.2, damping: 0.5, tension: 0.02 });
    this.lit = 0;
    this.lean = 0;
    this.pump = 0;
    this.throwX = new Spring(6.4, 0.26);
    this.throwY = new Spring(6.4, 0.26);
    this.light = new Envelope(0.012, 0.1);
    this.late = new Envelope(0.05, 0.32);
    this.split = new Envelope(4e-3, 0.13);
    this.fronts = new Float32Array(WAVES * 4);
    this.waves = Array.from({ length: WAVES }, () => ({ age: 9, force: 0 }));
    [this.wave] = this.waves;
    this.waveFast = false;
    this.ringAge = 9;
    this.rings = 0;
    this.rolling = false;
    this.debt = new Debt();
    this.top = 340;
    this.bottom = 55;
    this.reveal = 0;
    this.turn = 0;
    this.dragX = 0;
    this.dragY = 0;
    this.crest = 0.5;
    this.level = 0;
    this.pose = OPEN;
    this.phase = "full";
    this.sleeve = 1;
    // How far the wave and the tiles have made room for a line of words.
    this.quiet = 0;
    this.brush = 0;
    this.knock = 0;
    this.open = 0;
    this.shut = 0;
    this.seed = 0;
    this.side = 1;
    this.phrase=new PhraseMotion();
    this.director=new BeamDirector();
    this.snap=0;
    this.phaseAt = 0;
    this.turns = 0;
    this.push = 0;
    this.glide = 0;
    this.beamLight = 0;
    this.beamOn = 0;
    this.pop = 0;
    // Where the edge of each bar still hangs, how fast it falls, how long it waits; and the flat colour of the overprint.
    this.past = Array.from({ length: 4 }, () => new Float32Array(DATA_WIDTH));
    this.box = { x: 0, w: 1, base: 0, h: 1 };
    this.history = new Uint8Array(HIST_W * HIST_H);
    this.usual = new Float32Array(HIST_H).fill(4e-3);
    this.head = 0;
    // Columns of the scrolling spectrum the graphics card has not seen yet.
    this.stale = 0;
    this.column = new Uint8Array(HIST_H);
    this.bloomed = false;
    this.owed = 0;
    const { gl } = renderer;
    this.historyTexture = renderer.createTexture();
    if (!renderer.flat) {
      gl.bindTexture(gl.TEXTURE_2D, this.historyTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, HIST_W, HIST_H, 0, gl.RED, gl.UNSIGNED_BYTE, this.history);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    }
  }
  configure(settings) {
    this.settings = settings;
    this.edge = settings.edge;
    const key = `${settings.edge}|${settings.mapping}`;
    if (key === this.barKey) return;
    this.barKey = key;
    this.bars = new BarField("prism", settings.mapping, ROWS[this.edge].bars);
    for (const p of this.past) p.fill(0);
    // Only the row in use is compiled.
    this.rows[this.edge] ??= this.renderer.flat ? null : this.renderer.program(`look-${this.edge}`, RECT, { blocks: BLOCKS, slices: SLICES, fuse: FUSE, needles: NEEDLES, blades: BLADES, sheets: SHEETS, dots: HALFTONE }[this.edge]);
    if (this.view) this.place();
  }
  resize(view, pixels, barred) {
    this.view = view;
    this.barred = barred;
    this.pixels = pixels;
    this.particles.place(view.w, view.h);
    this.place();
  }
  place() {
    const own = lookLayout(this.view, this.edge, this.barred);
    this.layout = { ...own, orb: [...own.heart, 1], frame: [0, 0, this.view.w, this.view.h] };
    this.cellsFor = null;
    this.settle();
  }
  /** The row on its way between the two places. */
  settle() {
    const { low, full } = this.layout;
    for (const k of ["x", "w", "base", "h"]) this.box[k] = mix(low[k], full[k], this.pose.f);
    // The black bars close in while the row travels to its place, and open again on its way back.
    this.shutter = this.layout.bar * this.pose.f;
    this.layout.frame[1] = this.shutter;
    this.layout.frame[3] = this.view.h - this.shutter * 2;
  }
  setQuality(scale) {
    const { width, height } = this.renderer.canvas;
    const bg=this.settings?.quality==="low"?.65:.8;
    this.world.resize(width * scale * bg,height * scale * bg);
    this.scene.resize(width * scale, height * scale);
    this.cells.resize(width * scale, height * scale);
    this.cellsFor = null;
    this.layer.resize(width * scale, height * scale);
    this.front.resize(width * scale, height * scale);
    this.bloomed = true;
  }
  // ---------------------------------------------------------------- text
  text(name, x, y, text, { size, min = size * 0.6, width, weight, align = 0, halo = null, lines = 1 }) {
    const set = setText(text, { size, min, width, weight, lines });
    if (!set.lines.length) return this.sprites.remove(name);
    const up = (set.lines.length - 1) * set.size * 1.05;
    this.sprites.set(name, [x - align * set.width - 20, y - up - set.size - 16, set.width + 40, up + set.size * 1.4 + 32], this.pixels, (g) => {
      g.fillStyle = "#fff";
      set.lines.forEach((line, i) => drawLine(g, line, x - align * line.width, y - up + i * set.size * 1.05));
    }, halo);
  }
  paint(song, palette) {
    this.palette = palette;
    const T = this.layout.title;
    const M = this.layout.mark, name = String(song?.title || "Untitled");
    this.text("title", T.x - 2, T.y, name, { size: T.size, min: T.size * 0.5, width: T.width, weight: 800, halo: { radius: 12, strength: 0.7 } });
    // The album's name as a wordmark: leaning, and cut through once, behind three strokes. Without an album the song's name stands there, without either the mod's.
    const mark = (String(song?.album || "").trim() || String(song?.title || "").trim() || UNNAMED).toUpperCase(), strokes = M.cap * 2.05;
    this.markEnd = M.x + strokes;
    if (this.settings.showPoster) {
      const set = setText(mark, { size: M.cap / 0.7, min: M.cap / 0.7 * 0.62, width: M.width - strokes, weight: 800 }), { size } = set, cap = size * 0.7, lean = 0.2;
      const X = M.x + strokes;
      this.markEnd = X + set.width + cap * lean;
      this.markFoot = M.y;
      if (set.lines.length) this.sprites.set("mark", [X - 16, M.y - size - 12, set.width + 48, size * 1.4 + 24], this.pixels, (g) => {
        g.fillStyle = "#fff";
        for (const upper of [true, false]) {
          // Both halves part along a slanted cut.
          const [l, e, up, down] = [X - 16, X + set.width + 32, M.y - size - 12, M.y + size * 0.4 + 12], from = M.y - cap * 0.3, to = M.y - cap * 0.68, gap = Math.max(0.45, cap * 0.035) * (upper ? -1 : 1);
          g.save();
          g.beginPath();
          g.moveTo(l, from + gap);
          g.lineTo(e, to + gap);
          g.lineTo(e, upper ? up : down);
          g.lineTo(l, upper ? up : down);
          g.closePath();
          g.clip();
          g.translate(X + (upper ? cap * 0.05 : 0), M.y);
          g.transform(1, 0, -lean, 1, 0, 0);
          drawLine(g, set.lines[0], 0, 0);
          g.restore();
        }
      }, { radius: 12, strength: 0.7 });
      else this.sprites.remove("mark");
    } else this.sprites.remove("mark");
    // The wave fills what is left between the wordmark and the tiles.
    const Z = this.layout.scope, G = this.layout.tiles;
    this.wave1 = Z.w ? Z : { ...Z, x: this.markEnd + 16, w: G.right - G.size * G.count - 14 - (this.markEnd + 16) };
    this.text("artist", T.x, T.y + T.small * 1.45, String(song?.artist || song?.album || "").replace(/\s*\/\s*/g, ", "), { size: T.small, width: T.width, weight: 700, halo: { radius: 16, strength: 1 } });
    this.second = -1;
  }
  clock() {
    const { seconds = 0, duration = 0 } = this.input, S = this.layout.scale, now = Math.max(0, Math.floor(seconds));
    const label=S.w>=235 ? this.input.rhythm : "";
    if (this.second===-1 || label!==this.rhythmLabel) {
      this.rhythmLabel=label;
      if(label) this.text("rhythm", S.x+S.w/2, S.y+24, label, {size:15,width:S.w-130,weight:700,align:.5});
      else this.sprites.remove("rhythm");
    }
    if (now === this.second) return;
    const all = this.second === -1 || duration !== this.duration;
    this.second = now;
    this.duration = duration;
    const read = (x) => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, "0")}`;
    this.text("time-now", S.x, S.y + 24, read(now), { size: 14, width: 90, weight: 800 });
    if (all) this.text("time-all", S.x + S.w, S.y + 24, duration > 0 ? read(duration) : "", { size: 14, width: 90, weight: 500, align: 1 });
  }
  song() {
    this.reveal = 0;
    for (const wave of this.waves) wave.age = 9;
    this.ringAge = 9;
    this.phrase.reset();
    this.director.reset();
    this.snap=0;
    this.glide=0;
    this.push = 0;
    this.history.fill(0);
    this.stale = HIST_W;
    this.usual.fill(4e-3);
  }
  /** The song jumped: nothing that was still under way belongs to the new place. */
  leap() {
    this.phrase.reset();
    this.director.reset();
    this.snap=0;
    this.push = this.glide = this.beamLight = this.pop = this.knock = this.open = this.shut = 0;
    this.sinceDrum = 9;
    for (const wave of this.waves) wave.age = 9;
    for (const row of [...this.past, ...this.sheets]) row.fill(0);
  }
  coverChanged(entry) {
    const { mean = 0.25, bright = 0.6 } = entry?.analysis ?? {};
    this.coverGain = clamp(0.74 / (0.42 * bright + 0.85 * mean + 0.14), 0.36, 1.3);
  }
  // ---------------------------------------------------------------- movement
  update(dt, time, engine, input) {
    const { settings, bars, layout } = this, { kick, bands, thrust, drums } = engine, { motion } = settings;
    this.time = time;
    this.input = input;
    this.reveal = Math.min(1, this.reveal + dt / 1.1);
    this.passage();
    bars.step(engine, dt, settings.bars);
    this.smooth.step(bars, dt);
    this.nodes.step(bars, dt);
    if (kick.hit) {
      const n = kick.count;
      this.turn = [0.12, 2.9, 0.55, 2.5, 3.3, 5.9][n % 6] + (hash(n) - 0.5) * 0.4;
      this.rolling = kick.gap < ROLL;
    }
    // While strokes come too quickly to be told apart, the beams run on at one speed instead of being shoved by each.
    const mode=input.direction || (settings.director ? "auto":"old");
    if(this.director.mode && mode!==this.director.mode){
      this.push=this.snap=this.glide=this.lastWeight=0;
      this.phrase.reset();
    }
    this.rush=this.director.decide(drums,input.seconds,mode,settings.glide,settings.single);
    if((this.rush && mode==="auto") || mode==="phrase" || mode==="hide")this.push=this.snap=0;
    for (const hit of drums.struck) {
      const force = drums.scored ? hit.force : drums.pump.value;
      if (hit.kind === "kick" || drums.roll > 0) {
        this.rings += 1;
        this.wave = this.waves[this.rings % WAVES];
        this.wave.rapid = this.waveFast = this.ringAge < ROLL || drums.roll > 0;
        this.wave.age = this.ringAge = hit.age;
        this.wave.force = force * (this.waveFast ? 0.46 : 0.75) * (0.5 + 0.5 * thrust);
      }
      const same = this.sinceDrum < 0.045;
      if (!same) this.seed = (this.seed + 1) % 89;
      if (this.sinceStruck > 0.11) {
        this.struck = (this.struck + 1) % 3e3;
        this.sinceStruck = 0;
      }
      if (!same) this.side = -this.side;
      this.knock = Math.max(this.knock, force * (0.3 + 0.7 * thrust));
      this.open = this.shut = Math.max(this.open, force * (0.25 + 0.75 * thrust));
      const weight = force * (0.35 + 0.65 * thrust) * (hit.kind === "snare" ? 0.6 : 1);
      // What strikes within a few frames is one blow: the strongest counts, they do not add up.
      const fresh = (same ? Math.max(0, weight - this.lastWeight) : weight);
      if(hit.beamPick!==0)this.lastWeight = same ? Math.max(weight, this.lastWeight) : weight;
      else if(!same)this.lastWeight=0;
      this.sinceDrum = 0;
      // A sound between two strokes of a repeating drum moves the bars, but gives the beams no second shove.
      const own = beamWeight(settings,hit);
      if (!this.rush) {
        const before=this.push;
        this.push=Math.min(before+135*fresh*own*motion,Math.max(before,270));
        // Faster release for bright snares. Allocate a fraction of the accepted
        // impulse to the short envelope instead of adding a second impulse.
        if(settings.phraseMotion>0 && settings.beams>0 && hit.kind==="snare" && !hit.both && input.spectral){
          const edge=clamp(.5+bands.highMid.fast.value-bands.lowMid.fast.value);
          this.snap+=(this.push-before)*(.2+.4*edge)*Math.min(1,settings.phraseMotion);
        }
      }
      this.beamLight = Math.max(this.beamLight, weight * own * (this.rush ? 0.6 : 1));
      this.pop = Math.max(this.pop, weight * (this.rush ? 0.45 : 1));
    }
    const share = this.debt.due(kick, kick.strength * (0.3 + 0.7 * thrust) * 1e3) / 1e3;
    if (share > 0) {
      const calm = Math.min(kick.sway, this.rolling ? 0.6 : 1), push = 700 * share * settings.shake * motion * (0.12 + 0.88 * thrust ** 2) * calm;
      this.throwX.kick(Math.cos(this.turn) * push);
      this.throwY.kick(Math.sin(this.turn) * push * 0.6);
      if(settings.particles) this.particles.burst(layout.orb[0], layout.orb[1], 460 * share * (1 + 1.8 * engine.drop) * motion * calm, 380);
    }
    this.ringAge += dt;
    this.sinceStruck += dt;
    this.sinceDrum += dt;
    this.throwX.step(0, dt);
    this.throwY.step(0, dt);
    this.drag(dt, motion);
    this.light.step(kick.pulse, dt);
    this.late.step(kick.pulse, dt);
    this.split.step(kick.pulse, dt);
    this.lit = engine.lightOf((engine.lowLevel - 0.42) / 0.3, 0.12, settings.flash);
    this.lean += (0.32 * engine.drop - 0.4 * engine.tension - this.lean) * ease(dt, engine.drop > 0.2 ? 0.06 : 0.45);
    this.pump = drums.pump.value;
    for (const wave of this.waves) wave.age += dt;
    if (settings.showPoster) this.scope.step(engine, dt, motion);
    this.writeData(engine, dt);
    this.knock *= Math.exp(-dt / 0.095);
    this.open *= Math.exp(-dt / 0.13);
    this.shut *= Math.exp(-dt / 0.1);
    this.phrase.step(engine,dt,settings.phraseMotion>0 && settings.beams>0 && motion>0 && input.spectral && !this.director.main && mode!=="hide",this.rush,mode==="phrase");
    this.travel(dt);
    this.brush += dt * (0.1 + 0.34 * engine.loud + 1.9 * this.pump * engine.drive) * motion;
    this.hear(engine, dt);
    const speed = 0.4 + 0.6 * engine.loud;
    this.particles.step(dt, time, settings.particles, {
      windX: -(64 + 120 * engine.drive) * speed * motion,
      windY: 7 * motion,
      swirl: 26 * motion,
      size: [mix(1.9, 0.8, engine.drive), mix(7.4, 3.4, engine.drive)],
      alpha: 0.9,
      softness: 0.28,
      sparkle: clamp(engine.hat.pulse * 0.7 + bands.treble.fast.value * 0.2),
      pull: engine.tension > 0.05 ? { x: this.view.w / 2, y: this.view.h / 2, force: 620 * engine.tension * motion } : null
    });
  }
  passage() {
    const { phase } = this.pose, before = this.phase;
    this.phase = phase;
    this.settle();
    this.sleeve = this.pose.show;
    if (phase === "full" && (before === "squeeze" || before === "words" && this.pose.late)) {
      // The first beat throws the beams out of the middle.
      const power = this.pose.power ?? 1;
      this.phaseAt = 40;
      this.snap=0;
      this.push = 620 * power * Math.min(1, this.settings.motion);
      this.beamLight = this.pop = power;
      this.beamOn = 1;
    }
  }
  /** The beams' way is a sum that only grows: a hit adds to it, spent fast at first and then slowly. Close hits add up, so the old beams leave sooner. */
  travel(dt) {
    const { motion } = this.settings;
    const snap=this.settings.phraseMotion>0 ? Math.min(this.push,this.snap) : 0;
    const tick=snap*(1-Math.exp(-dt/.052));
    const step=(this.push-snap)*(1-Math.exp(-dt/.085))+tick;
    this.snap=snap-tick;
    this.push -= step;
    // As fast as single hits would have gone, never faster than the eye can follow; it is taken up and let go without a jolt.
    const wanted = this.rush ? clamp(95 / this.rush, 900, 1500) * motion : 0;
    const quick=wanted && this.director.mode==="auto";
    if(quick)this.glide=Math.max(this.glide,wanted*.6);
    this.glide += (wanted - this.glide) * ease(dt, wanted ? (quick ? .020:.05) : .07);
    const soft=this.phrase.mix(this.settings.phraseMotion,this.push,this.glide,this.rush);
    this.phaseAt += step + ((52+soft) * motion + this.glide) * dt;
    while (this.phaseAt >= PITCH) {
      this.phaseAt -= PITCH;
      this.turns = (this.turns + 1) % 2;
    }
    this.beamLight = Math.max(this.beamLight * Math.exp(-dt / 0.16), 0.55 * clamp(this.glide / 900));
    this.pop *= Math.exp(-dt / 0.13);
    const goal = this.pose.phase === "full" ? 1 : 0;
    this.beamOn += (goal - this.beamOn) * ease(dt, goal ? 0.25 : 0.05);
  }
  /** One column of the scrolling spectrum for every sixtieth of a second. */
  hear(engine, dt) {
    if (!this.settings.showSpectrum) return;
    const { live, binWidth } = engine;
    this.owed = Math.min(this.owed + dt * 60, 8);
    while (this.owed >= 1) {
      this.owed -= 1;
      this.head = (this.head + 1) % HIST_W;
      this.stale += 1;
      for (let b = 0; b < HIST_H; b += 1) {
        const lo = HIST_EDGES[b], hi = HIST_EDGES[b + 1], last = Math.max(Math.ceil(lo / binWidth), Math.floor(hi / binWidth));
        let v = 0;
        for (let k = Math.max(1, Math.round(lo / binWidth)); k <= last && k < live.length; k += 1) v = Math.max(v, live[k]);
        this.usual[b] = Math.max(2e-4, v > this.usual[b] ? this.usual[b] + (v - this.usual[b]) * 0.12 : this.usual[b] * 0.9985);
        this.history[b * HIST_W + this.head] = 255 * clamp(clamp((20 * Math.log10(v / this.usual[b] + 1e-5) + 21) / 25) ** 1.35 * engine.scale);
      }
    }
  }
  /** The first beat is known beforehand: the row stands on the very frame of the hit, then the measured bars take over. */
  first(v, x) {
    const { burst } = this.pose;
    if (burst < 0.01) return v;
    const y = (x - 0.13) / 0.13;
    return Math.max(v, burst * (0.92 * Math.exp(-y * y) + 0.22 + 0.16 * Math.sin(x * 19) ** 2));
  }
  writeData(engine, dt) {
    const { bars, pose, past } = this, { data } = this.renderer, n = bars.count, fuse = this.edge === "fuse";
    const tips = bars.spikes?.height, lift = 0.62 * clamp(this.settings.bars.spikes ?? 1, 0, 1.5) * (1 - 0.45 * this.settings.bars.smoothing) * mix(0.25, 1, smoothstep(0.15, 0.7, engine.drive));
    const [edge, speed, wait, flat] = past, fade = Math.exp(-dt / 0.11);
    let top = 0;
    for (let i = 0; i < n; i += 1) {
      const h = bars.value[i], v = this.first((tips ? h + lift * tips[i] * (1 - h / 1.12) : h) * pose.squash, i / n), at = i * 4, o = (DATA_WIDTH * 9 + i) * 4;
      data[at] = v;
      data[at + 1] = bars.peak[i] * pose.squash;
      // It hangs for a moment, then falls ever faster.
      if (v >= edge[i]) {
        edge[i] = v;
        speed[i] = 0;
        wait[i] = 0.13;
      } else if (wait[i] > 0) wait[i] -= dt;
      else {
        speed[i] += dt * (pose.phase === "squeeze" ? 16 : 5.5) * this.settings.bars.fall;
        edge[i] = Math.max(v, edge[i] - speed[i] * dt);
      }
      flat[i] = Math.max(v * 1.1, flat[i] * fade);
      data[o] = edge[i];
      data[o + 1] = flat[i];
      top = Math.max(top, edge[i], fuse ? flat[i] : 0);
    }
    this.tallest = top;
    if (this.settings.showPoster) for (let i = 0; i < DATA_WIDTH; i += 1) data[(DATA_WIDTH * 11 + i) * 4] = this.scope.line[i];
    for (let i = 0; i < this.smooth.count; i += 1) data[(DATA_WIDTH + i) * 4] = this.first(this.smooth.value[i] * pose.squash, i / this.smooth.count);
    if (this.edge === "sheets") {
      // A new sheet every 45 ms; on the way there they slide.
      const { sheets } = this;
      this.sheetAt += dt / 0.045;
      while (this.sheetAt >= 1) {
        this.sheetAt -= 1;
        const last = sheets.pop();
        last.set(sheets[0]);
        sheets.splice(1, 0, last);
      }
      for (let i = 0; i < 40; i += 1) {
        sheets[0][i] = data[(DATA_WIDTH + i) * 4];
        for (let k = 0; k < 6; k += 1) data[(DATA_WIDTH * [3, 8, 10, 12, 13, 14][k] + i) * 4] = k ? mix(sheets[k][i], sheets[k - 1][i], this.sheetAt) : sheets[0][i];
      }
    }
    for (let i = 0; i < this.nodes.count; i += 1) {
      // The straight lines between the points must not cut through the curve below.
      let under = 0;
      for (let k = -1; k <= 1; k += 1) under = Math.max(under, this.smooth.value[clamp(Math.round((i + k * 0.4) / (this.nodes.count - 1) * (this.smooth.count - 1)), 0, this.smooth.count - 1)]);
      data[(DATA_WIDTH * 2 + i) * 4] = this.first(Math.max(this.nodes.value[i], under * 0.98) * pose.squash, i / this.nodes.count);
    }
  }
  /** The spectrum's own movement pulls at its panel: sideways with the wave, up and down with its mass. */
  drag(dt, motion) {
    const { bars } = this;
    let mass = 0;
    let moment = 0;
    for (let i = 0; i < bars.count; i += 1) {
      mass += bars.value[i];
      moment += bars.value[i] * (i / bars.count);
    }
    const crest = mass > 0.05 ? moment / mass : this.crest;
    const level = mass / bars.count;
    const pulled = 1 - Math.exp(-dt / 0.03);
    this.dragX += (clamp((crest - this.crest) / dt * 8 * clamp(mass), -34, 34) * motion - this.dragX) * pulled;
    this.dragY += (clamp(-(level - this.level) / dt * 5, -22, 22) * motion - this.dragY) * pulled;
    this.crest = crest;
    this.level = level;
  }
  /** Which part of the cover's height the backdrop is centred on. It stops where the picture would run out. */
  get focus() {
    const { w, h } = this.view;
    return Math.max({ upper: 0.36, top: 0.27 }[this.settings.framing] ?? 0.46, Math.min(0.46, h / 2 / Math.max(w * 1.2, h * 1.26) + 0.02));
  }
  coverScale(w, h) {
    return Math.max(w * 1.2, h * 1.26) * (1 + (0.04 * this.pump + 0.05 * this.lean + 0.016 * noise1(this.time * 0.21, 4)) * this.settings.zoom);
  }
  // ---------------------------------------------------------------- drawing
  draw(cover, frame) {
    const { renderer, use, layout, settings, palette, world, scene, layer: row, front, sprites, parts, post, pose, box, edge, time } = this;
    const { engine } = this.input, { opaque } = frame, { w, h } = this.view, { accent, glow, deep, mist } = palette, { motion, flash } = settings, entry = cover.current;
    if (!entry) return;
    this.clock();
    const { drive, drop, tension } = engine, [hx, hy] = layout.heart, beat = this.pump, storm = drive * drive;
    let u;
    if (this.cellsFor !== scene.width) {
      this.cellsFor = scene.width;
      renderer.to(this.cells);
      renderer.blend("none");
      use(this.cellsProgram);
      renderer.fullscreen();
    }
    renderer.to(world, { clear: !opaque });
    renderer.blend("none");
    if (opaque) {
      u = use(this.worldProgram);
      const size = this.coverScale(w, h), driftX = (noise1(time * 0.42, 1) * 20 + this.throwX.value * 0.6) * motion, driftY = (noise1(time * 0.36, 3) * 18 + this.throwY.value * 0.6) * motion;
      const lum = pose.dim * this.coverGain * 0.9 * (0.12 + 0.9 * Math.max(this.lit, pose.keep) + 0.07 * tension + flash * (0.1 * this.late.value * drive + 0.17 * drop));
      renderer.bind(0, entry.soft.texture);
      renderer.bind(1, cover.previous ? cover.previous.soft.texture : entry.soft.texture);
      renderer.bind(2, entry.sharp);
      renderer.bind(3, cover.previous ? cover.previous.sharp : entry.sharp);
      u.uArtA(0);
      u.uArtB(1);
      u.uSharp(2);
      u.uSharpB(3);
      u.uFade(cover.fade);
      const lightDrive=settings.fixed?.3:settings.gentle?.25+.18*drive:drive;
      u.uCalm(1 - smoothstep(0.1, 0.7, lightDrive));
      u.uMap([w / 2 + driftX, h / 2 + driftY, 1 / size, 0]);
      u.uFocus([0.5, this.focus]);
      u.uLum(backlight(settings,this.coverGain,lum,1.2));
      u.uContrast(0.25 + 0.4 * lightDrive);
      u.uDeep(deep);
      u.uMist(mist);
      u.uRipple([0, settings.warp * (0.25 + 0.4 * drive), time]);
      u.uHeart([hx, hy]);
      renderer.fullscreen();
    }
    const hides = opaque && this.shutter > 0.5, inside = [0, this.shutter - 3, w, h - this.shutter * 2 + 6];
    renderer.to(scene, { clear: !opaque });
    if (opaque) {
      u = use(this.lens);
      renderer.bind(0, world.texture);
      u.uWorld(0);
      u.uHeart([hx, hy]);
      u.uStretch([Math.min(60, settings.chroma * flash * (3.5 * drive + 20 * this.split.value * storm + 14 * drop) + settings.chroma * 4 * tension), 0]);
      u.uRadial(settings.chroma * flash * (3 * storm + 26 * this.split.value * storm + 12 * drop) * mix(0.3, 1, pose.f));
      u.uBand([0.72, 3.6]);
      this.waves.forEach((v, i) => {
        const fade = v.rapid ? Math.exp(-v.age * 11) : Math.exp(-v.age * 4.2) * (1 - smoothstep(0.42, 0.7, v.age));
        this.fronts[i * 4] = 130 + 1050 * (1 - Math.exp(-v.age * 2.1));
        this.fronts[i * 4 + 1] = v.force * fade * settings.warp * motion * 0.55 * pose.f;
        this.fronts[i * 4 + 2] = (v.rapid ? 26 : 40) + 130 * v.age;
      });
      u.uFronts(this.fronts);
      u.uZoom([0.03 * (0.6 * beat + this.lean) * settings.zoom, 0]);
      const pop = this.pop * flash, open = pose.f, awake = settings.fixed ? .75 : clamp(pose.dim * 1.6);
      renderer.bind(1, this.cells.texture);
      u.uCells(1);
      u.uMirror([(22 + 46 * this.pop * motion) * mix(0.55, 1, open) * settings.mirror, (0.1 + 0.75 * pop) * mix(0.5, 1, open) * awake * Math.min(1, settings.mirror), pop * mix(0.25, 1, open) * Math.min(1, settings.mirror), this.seed]);
      const tap=this.tapBeam;
      u.uBeam(settings.fixed ? [0,0,0,0] : tap && settings.gentle ? [tap[0],tap[1],tap[2]*.25,tap[3]*.4] : tap || [this.phaseAt, this.turns, Math.min(1, (this.director.mode==="hide"?0:this.beamOn) * settings.beams * clamp(flash * 1.6) * (0.4 + 0.25 * drive + 0.35 * this.beamLight)), this.beamLight]);
      u.uBurst(settings.reduceFlash ? 0 : pop * open * (0.35 + 0.65 * drive));
      u.uGlow(glow);
      const slip = 5 * this.pop * motion;
      u.uPaneA([layout.cut[0] - layout.cut[2] * slip, layout.cut[1] - layout.cut[3] * slip, layout.cut[2], layout.cut[3]]);
      u.uPane([...deep, settings.slant ? 0.9 : 0]);
      u.uWash(0.12);
      u.uEdge([1, 1, 1, settings.slant ? (0.6 + 0.4 * pop) * awake : 0]);
      u.uOpaque(1);
      u.uCrest(flash * 0.5);
      u.uRim([0, 0, 0]);
      u.uAccent(accent);
      if (hides) renderer.clip(inside);
      renderer.fullscreen();
      if (hides) renderer.clip(null);
    }
    renderer.blend("over");
    if (settings.showPoster && pose.show > 0 && this.quiet < 1) {
      // Behind everything else, so that the bars can rise in front of it.
      const G = layout.tiles, Z = this.wave1, left = G.right - G.size * G.count, up = (1 - pose.show) * -30;
      u = use(this.posterProgram);
      u.uRect([layout.mark.x, layout.mark.y - 60 + up, w - layout.mark.x, 90]);
      u.uGrid([left, Z.y - G.size / 2 + (this.view.portrait ? -42 : 0) + up, G.size, G.count]);
      u.uTurn(settings.fixed ? [0,1,Math.ceil(G.count * pose.show),0] : [this.struck, 1 - (1 - clamp(this.sinceStruck / 0.22)) ** 3, Math.ceil(G.count * pose.show), Math.exp(-this.sinceStruck / 0.2)]);
      u.uStroke([layout.mark.x, this.markFoot + up, layout.mark.cap, 0]);
      u.uBrush([this.brush, w]);
      u.uAccent(accent);
      u.uGlow(glow);
      u.uKeep(1 - this.quiet);
      renderer.rects();
      if (Z.w > 60) {
        u = use(this.scopeProgram);
        u.uRect([Z.x, Z.y - Z.h - 14, Z.w * pose.show, Z.h * 2 + 28]);
        u.uBox([Z.x, Z.y, Z.w, Z.h]);
        u.uKeep(1 - this.quiet);
        u.uAccent(accent);
        renderer.rects();
      }
    }
    if(settings.particles) parts.particles(this.particles, { stretch: 0.012 * motion, a: [0.9, 0.92, 0.97], b: [1, 1, 1], solid: 1, under: null });
    // The row on a layer of its own, so that it can be smeared when the picture is thrown.
    const n = this.bars.count, low = 1 - pose.f, design = ROWS[edge], flat = edge === "sheets" ? clamp(pose.squash) : 1, cell = design.cell * mix(1, design.small, low) * flat, seam = design.seam * mix(1, design.small, low) * flat, unit = cell + seam, lean = design.lean ? (design.lean + 0.16 * this.open * motion) * mix(1, 0.6, low) : 0;
    const loose = cell ? design.loose * this.open * motion * pose.squash * mix(1, 0.3, low) : 0, stretch = cell && edge !== "sheets" ? 1 + loose / unit : 1, reach = lean * box.h * 1.6;
    const tall = Math.min(box.h * 2.1, box.h * this.tallest * 1.24 * stretch + 40 + (edge === "sheets" ? 5 * (seam + loose) : 0)), area = [box.x - 8, box.base - box.h * 2.1 - 24, box.w + 16 + reach, box.h * 2.1 + 26];
    renderer.to(row, { clear: true });
    u = use(this.rows[edge]);
    u.uMelt(0.28 * clamp(0.12 + 0.8 * this.light.value) * storm * clamp(settings.trail) * pose.f);
    u.uRect([box.x, box.base - tall, box.w + reach, tall + 1]);
    u.uMore([this.open, clamp(this.shut * 1.1), low, lean]);
    u.uBox([box.x, box.w, box.base, box.h]);
    u.uBrush([this.brush, box.h, 0, 0]);
    u.uCell([cell, seam, edge === "fuse" ? mix(0.52, 1, clamp(this.shut * 1.25)) : design.share, loose]);
    u.uCount([n, smoothstep(0.2, 0.7, drive) * Math.min(1.2, settings.trail * 1.25), this.seed, time % 1e3]);
    u.uAccent(accent);
    u.uGlow(glow);
    u.uDeep(deep);
    renderer.rects();
    renderer.to(front, { clear: true });
    u = use(this.envelope);
    u.uRect(area);
    u.uBox([box.x, box.w, box.base, box.h * 1.22 * stretch]);
    u.uCounts([this.smooth.count, this.nodes.count]);
    u.uDeep(deep);
    u.uGlow(glow);
    u.uAccent(accent);
    u.uFill(design.fill);
    u.uLean(lean);
    u.uLayer(0);
    renderer.rects();
    u = use(post.echo);
    renderer.bind(0, row.texture);
    u.uLayer(0);
    // The row smears along the way it is thrown, as if the shutter stayed open.
    const shutter = 0.06 * settings.trail, tx = this.throwX.velocity * shutter * 0.4 + this.dragX * settings.shake, ty = (this.throwY.velocity + this.throwX.velocity * 0.4) * shutter + this.dragY * settings.shake, far = Math.hypot(tx, ty), limit = 52 / Math.max(52, far);
    u.uThrow([tx * limit / w, -ty * limit / h]);
    u.uCount(settings.quality==="low"?3:5);
    u.uShift([0, 0]);
    u.uTrail(design.rest * clamp((far - 1) / 7) * 0.85 * Math.min(1, settings.trail));
    u.uEnds([0.2, 0.75]);
    // Narrow bars lose their white if the colours part further than the gap between them.
    u.uSplit([Math.min(box.w / n * design.split, settings.chroma * flash * (0.8 * this.split.value * drive + 2 * drop)) / w, 0]);
    u.uAccent(accent);
    u.uGlow(glow);
    renderer.clip([box.x - 80, box.base - tall - 40, box.w + 160 + reach, tall + 90]);
    renderer.fullscreen();
    renderer.clip(null);
    u = use(this.envelope);
    u.uRect(area);
    u.uLayer(1);
    // The sheets carry their own edges.
    if (edge !== "sheets") renderer.rects();
    const S = pose.f < 0.5 ? { x: layout.low.x, y: layout.low.base + 18, w: layout.low.w } : layout.scale;
    if (settings.showProgress && (pose.f <= 0 || pose.show > 0)) {
      u = use(this.beamProgram);
      u.uRect([S.x - 4, S.y - 8, S.w + 8, 16]);
      u.uBox([S.x, S.y, S.w, this.input.progress]);
      renderer.rects();
    }
    // At high frame rates the blurred light follows on every other frame; how bright it is still changes on each.
    if (settings.glow > 0) {
      const reuse = this.rapid && !this.bloomed && post.bloomTexture;
      if (!reuse) post.bloom(front,settings.quality==="low");
      this.bloomed = !!reuse;
    } else this.bloomed = true;
    renderer.to(null);
    renderer.blend("none");
    u = use(post.final);
    renderer.bind(0, scene.texture);
    renderer.bind(1, front.texture);
    renderer.bind(2, settings.glow > 0 ? post.bloomTexture : front.texture);
    u.uScene(0);
    u.uFront(1);
    u.uBloom(2);
    u.uGlow(glow);
    u.uAccent(accent);
    u.uBloomGain(settings.glow * (0.2 + 0.5 * this.light.value + 0.4 * drop));
    u.uFlash(settings.reduceFlash ? 0 : flash * (0.1 * this.light.value * drive + 0.2 * drop));
    u.uFrame(layout.frame);
    u.uBars(opaque && this.shutter > 0.5 ? 1 : 0);
    u.uOpaque(opaque ? 1 : 0);
    u.uGrain(settings.reduceFlash ? 0 : 0.022);
    u.uWarp([0, 0]);
    if (hides) {
      renderer.black();
      renderer.clip(inside);
    }
    renderer.fullscreen();
    if (hides) renderer.clip(null);
    renderer.blend("over");
    const on = pose.show;
    if (on > 0) {
      const slide = (1 - on) * -90;
      if (settings.showSpectrum) {
        const { gl } = renderer, Q = layout.spectrum;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.historyTexture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        if (this.stale === 1) {
          for (let b = 0; b < HIST_H; b += 1) this.column[b] = this.history[b * HIST_W + this.head];
          gl.texSubImage2D(gl.TEXTURE_2D, 0, this.head, 0, 1, HIST_H, gl.RED, gl.UNSIGNED_BYTE, this.column);
        } else if (this.stale) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, HIST_W, HIST_H, gl.RED, gl.UNSIGNED_BYTE, this.history);
        this.stale = 0;
        u = use(this.spectrumProgram);
        u.uHist(0);
        u.uRect([Q.x, Q.y, Q.w * on, Q.h]);
        u.uRun([this.head, 0, 0, 0]);
        u.uAccent(accent);
        u.uGlow(glow);
        u.uDeep(deep);
        renderer.rects();
      }
      if (settings.showCover) parts.sleeve(cover, layout.cover[0] + slide, layout.cover[1], layout.cover[2], { shadow: 0.3, rim: glow, gain: 0, alpha: on });
      const ink = { tint: [1, 1, 1, on], glow: [...glow, 0.25], shade: 1, reveal: this.reveal, x: slide };
      if (settings.showInfo) for (const name of ["title", "artist"]) sprites.draw(name, ink);
      const title = sprites.sprites.get("title");
      if (settings.showInfo && title && this.reveal > 0.8) {
        u = use(this.letters);
        renderer.bind(0, title.ink);
        u.uInk(0);
        u.uRect([title.rect[0] + slide, title.rect[1], title.rect[2], title.rect[3]]);
        u.uBrush([this.brush, layout.title.x, layout.title.width * 1.6, 0]);
        u.uAlpha(on * smoothstep(0.8, 1, this.reveal));
        u.uAccent(accent);
        u.uGlow(glow);
        renderer.rects();
      }
      if (settings.showPoster) {
        sprites.draw("mark", ink);
        const M = layout.mark;
        u = use(this.posterProgram);
        u.uRect([M.x - 24, M.y - M.cap - 20, M.cap * 2 + 40, M.cap + 40]);
        u.uGrid([0, 0, 1, 0]);
        u.uKeep(1);
        u.uTurn(settings.fixed?[0,1,0,0]:[this.struck, 1, 0, Math.exp(-this.sinceStruck / 0.2)]);
        u.uStroke([M.x + slide, this.markFoot, M.cap, on]);
        renderer.rects();
      }
      ink.x = 0;
      if (settings.showProgress) for (const name of ["time-now", "time-all", "rhythm"]) sprites.draw(name, ink);
    }
    renderer.clip(null);
  }
};
// ---- the picture without WebGL2: the same places, plain rectangles
var paintFlat = (stage) => {
  const { style, view, look, frameLook, cover, renderer: { context: g } } = stage, { layout, settings, palette, bars, pose, box } = style, { w, h } = view, art = cover.current;
  const inks = ["#fcfcfc", css(palette.accent), css(palette.glow)];
  if (frameLook.opaque) {
    g.fillStyle = "#04050b";
    g.fillRect(0, 0, w, h);
    if (art?.sharp?.canvas) {
      const size = style.coverScale(w, h);
      const gain=style.coverGain ?? .7;
      g.globalAlpha = backlight(settings,gain,pose.dim * gain * (0.12 + 0.9 * Math.max(style.lit, pose.keep)),1);
      g.drawImage(art.sharp.canvas, (w - size) / 2, h / 2 - size * style.focus, size, size);
      g.globalAlpha = 1;
    }
  }
  if (settings.slant && frameLook.opaque) {
    // The dark side of the slanted line.
    const [x, y, nx, ny] = layout.cut, far = w + h;
    g.beginPath();
    g.moveTo(x - ny * far, y + nx * far);
    g.lineTo(x + ny * far, y - nx * far);
    g.lineTo(x + (ny + nx) * far, y + (ny - nx) * far);
    g.lineTo(x + (nx - ny) * far, y + (nx + ny) * far);
    g.closePath();
    g.fillStyle = "rgba(4,6,20,0.5)";
    g.fill();
  }
  const { data } = stage.renderer, n = bars.count, pitch = box.w / n, ink = (x) => {
    const k = ((x - style.brush) % 1 + 1) % 1;
    return inks[k < 0.2 ? 1 : k < 0.33 ? 2 : k > 0.6 && k < 0.66 ? 1 : 0];
  };
  const unit = style.edge === "slices" ? 5 : mix(9, 20, pose.f), gap = unit * 0.17 + unit * 0.5 * style.open * pose.f;
  for (let i = 0; i < n; i += 1) {
    const tall = Math.max(2.2, data[i * 4] * box.h);
    g.fillStyle = ink(i / n);
    if (!["blocks", "slices"].includes(style.edge) || tall < 4) g.fillRect(box.x + i * pitch, box.base - tall, pitch * Math.max(0.5, ROWS[style.edge].share), tall);
    else for (let k = 0; k * unit < tall; k += 1) {
      const piece = Math.min(unit * 0.83, tall - k * unit);
      g.fillRect(box.x + i * pitch, box.base - k * (unit * 0.83 + gap) - piece, pitch * 0.8, piece);
    }
  }
  g.strokeStyle = "#fcfcfc";
  g.lineWidth = 1.3;
  g.beginPath();
  for (let i = 0; i < style.smooth.count; i += 1) g.lineTo(box.x + box.w * i / (style.smooth.count - 1), box.base - 5 - data[(DATA_WIDTH + i) * 4] * box.h * 1.22);
  g.stroke();
  if (layout.bar && frameLook.opaque) {
    g.fillStyle = "#000";
    g.fillRect(0, 0, w, style.shutter);
    g.fillRect(0, h - style.shutter, w, style.shutter);
  }
  if (settings.showProgress) {
    const S = pose.f < 0.5 ? { x: layout.low.x, y: layout.low.base + 18, w: layout.low.w } : layout.scale;
    g.fillStyle = "#fcfcfc";
    g.fillRect(S.x, S.y - 0.6, S.w, 1.2);
    g.fillRect(S.x, S.y - 3, S.w * look.progress, 6);
  }
  if (pose.show <= 0) return;
  g.globalAlpha = pose.show;
  if (settings.showCover && art?.sharp?.canvas) g.drawImage(art.sharp.canvas, ...layout.cover, layout.cover[2]);
  style.clock();
  if (settings.showPoster) {
    const { x, cap } = layout.mark, y = style.markFoot;
    g.fillStyle = "#fcfcfc";
    for (let k = 0; k < 3; k += 1) {
      const a = x + k * cap * 0.62, b = cap * 0.335;
      g.beginPath();
      g.moveTo(a, y);
      g.lineTo(a + b, y);
      g.lineTo(a + b + cap * 0.38, y - cap);
      g.lineTo(a + cap * 0.38, y - cap);
      g.fill();
    }
  }
  const names = [...settings.showPoster ? ["mark"] : [], ...settings.showInfo ? ["title", "artist"] : [], ...settings.showProgress ? ["time-now", "time-all", "rhythm"] : []];
  for (const name of names) {
    const s = style.sprites.sprites.get(name);
    if (s?.ink.canvas) g.drawImage(s.ink.canvas, ...s.rect);
  }
  g.globalAlpha = 1;
};
// ---- which of the drum hits only fill in between the strokes of a repeating one
/**
 * Runs inside the scanning worker, so it refers to nothing outside itself. Takes the mono sound at 48 kHz and the packed events in order.
 * Returns one byte for each: 1 where a weaker, closely following sound sits between two strokes of the same recurring drum.
 * Whatever is not clearly so stays 0. Neither titles nor tempi enter into it.
 */
var minorHits = async (pcm, rate, events) => {
  const n = events.length, minor = new Uint8Array(n);
  if (rate !== 48e3 || n < 18) return minor;
  const at = Array.from(events, (e) => Math.floor(e / 2048) / 1e3), BEFORE = 100, AFTER = 340, SLIDE = 200, WIN = BEFORE + AFTER, WIDE = WIN + 2 * SLIDE, LIKE = 0.65, REACH = 4, APART = 0.85;
  const lower = (t) => {
    let lo = 0, hi = n;
    while (lo < hi) {
      const k = lo + hi >>> 1;
      if (at[k] < t) lo = k + 1;
      else hi = k;
    }
    return lo;
  };
  const middle = (list) => {
    const s = [...list].sort((a, b) => a - b), h = s.length >> 1;
    return !s.length ? 0 : s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
  };
  const spans = at.map((t) => [lower(t - REACH), lower(t + REACH + 1e-6)]), dense = spans.map(([a, b]) => b - a >= 18);
  if (!dense.includes(true)) return minor;
  // The band from 90 to 1200 Hz, a twelfth of the samples.
  const SOS = [[0.00033329719904117604, 0.0006665943980823521, 0.00033329719904117604, -1.8525863619600211, 0.8743143669767488], [1.0, 0.0, -1.0, -1.8625918556430685, 0.8643196394459913], [1.0, -2.0, 1.0, -1.9891842502719879, 0.9893309163328391]];
  const TAPS = 120, fir = new Float64Array(TAPS * 2 + 1), bessel = (x) => {
    let sum = 1, term = 1;
    for (let k = 1; k < 40; k += 1) sum += term *= (x / 2 / k) ** 2;
    return sum;
  };
  let gain = 0;
  for (let i = 0; i <= 2 * TAPS; i += 1) {
    const x = (i - TAPS) / 12;
    gain += fir[i] = (x ? Math.sin(Math.PI * x) / (Math.PI * x) : 1) * bessel(5 * Math.sqrt(Math.max(0, 1 - ((i - TAPS) / TAPS) ** 2)));
  }
  const total = Math.ceil(pcm.length / 12), low = new Float32Array(total), ring = new Float64Array(256);
  const [c0,c1,c2]=SOS;
  let z0=0,z1=0,z2=0,z3=0,z4=0,z5=0;
  for (let i = 0, k = 0; k < total; i += 1) {
    if(!(i & 262143) && yieldDue()) await breathe();
    let x = i < pcm.length ? pcm[i] : 0;
    if (i < pcm.length){
        const y0=c0[0]*x+z0;
        z0=c0[1]*x-c0[3]*y0+z1;
        z1=c0[2]*x-c0[4]*y0;
        x=y0;
        const y1=c1[0]*x+z2;
        z2=c1[1]*x-c1[3]*y1+z3;
        z3=c1[2]*x-c1[4]*y1;
        x=y1;
        const y2=c2[0]*x+z4;
        z4=c2[1]*x-c2[3]*y2+z5;
        z5=c2[2]*x-c2[4]*y2;
        x=y2;
      }
    ring[i & 255] = x;
    if (i < TAPS || (i - TAPS) % 12) continue;
    let sum = 0;
    for (let j = 0; j <= 2 * TAPS && j <= i; j += 1) sum += fir[j] * ring[i - j & 255];
    low[k++] = sum / gain;
  }
  // Correlation by way of a transform of 1024 points; two neighbours go through each at once.
  const N = 1024, HALF = N / 2, cos = new Float64Array(HALF), sin = new Float64Array(HALF), turn = new Uint16Array(N);
  for (let i = 0; i < HALF; i += 1) {
    cos[i] = Math.cos(2 * Math.PI * i / N);
    sin[i] = Math.sin(2 * Math.PI * i / N);
  }
  for (let i = 0; i < N; i += 1) turn[i] = turn[i >> 1] >> 1 | (i & 1) * HALF;
  const re = new Float64Array(N), im = new Float64Array(N), fft = (sign) => {
    for (let i = 0; i < N; i += 1) {
      const j = turn[i];
      if (j <= i) continue;
      let x = re[i];
      re[i] = re[j];
      re[j] = x;
      x = im[i];
      im[i] = im[j];
      im[j] = x;
    }
    for (let size = 2; size <= N; size *= 2) {
      const half = size / 2, step = N / size;
      for (let j = 0; j < half; j += 1) {
        const c = cos[j * step], s = sign * sin[j * step];
        for (let a = j; a < N; a += size) {
          const b = a + half, x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
          re[b] = re[a] - x;
          im[b] = im[a] - y;
          re[a] += x;
          im[a] += y;
        }
      }
    }
  };
  const BINS = HALF + 1, needs = new Uint8Array(n), LAGS = 2 * SLIDE + 1;
  spans.forEach(([a, b], i) => {
    if (dense[i]) needs.fill(1, a, b);
  });
  const short = new Float32Array(n * BINS * 2), wide = new Float32Array(n * BINS * 2), norms = new Float32Array(n * LAGS), power = new Float32Array(n), level = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    if(!(i & 63) && yieldDue()) await breathe();
    if (!needs[i]) continue;
    const o = Math.round(at[i] * 4e3), sound = (j) => low[o + j] ?? 0;
    re.fill(0);
    im.fill(0);
    let sum = 0;
    for (let j = 0; j < WIN; j += 1) {
      const v = re[j] = sound(j - BEFORE);
      sum += v * v;
    }
    level[i] = Math.sqrt(sum / WIN);
    power[i] = Math.max(Math.sqrt(sum), 1e-8);
    for (let j = 0; j < WIDE; j += 1) im[j] = sound(j - BEFORE - SLIDE);
    let run = 0;
    for (let j = 0; j < WIDE; j += 1) {
      run += im[j] * im[j] - (j >= WIN ? im[j - WIN] * im[j - WIN] : 0);
      if (j >= WIN - 1) norms[i * LAGS + j - WIN + 1] = Math.sqrt(Math.max(1e-10, run));
    }
    fft(-1);
    // Both sounds went in together, one as the real part.
    for (let k = 0; k < BINS; k += 1) {
      const m = N - k & N - 1, p = (i * BINS + k) * 2;
      short[p] = (re[k] + re[m]) / 2;
      short[p + 1] = (im[k] - im[m]) / 2;
      wide[p] = (im[k] + im[m]) / 2;
      wide[p + 1] = (re[m] - re[k]) / 2;
    }
  }
  const alike = Array.from({ length: n }, () => null), compare = (i) => {
    // How well sound i is found in each of those near it.
    const from = lower(at[i] - 2 * REACH - 1e-3), to = lower(at[i] + 2 * REACH + 1e-3), out = new Float32Array(to - from);
    for (let m = from; m < to; m += 2) {
      const two = m + 1 < to;
      for (let k = 0; k < BINS; k += 1) {
        const p = (i * BINS + k) * 2, a = (m * BINS + k) * 2, ur = short[p], ui = -short[p + 1], c = two ? a + BINS * 2 : 0;
        const xr = wide[a] * ur - wide[a + 1] * ui, xi = wide[a] * ui + wide[a + 1] * ur, yr = two ? wide[c] * ur - wide[c + 1] * ui : 0, yi = two ? wide[c] * ui + wide[c + 1] * ur : 0;
        re[k] = xr - yi;
        im[k] = xi + yr;
        if (k && k < HALF) {
          re[N - k] = xr + yi;
          im[N - k] = yr - xi;
        }
      }
      fft(1);
      let best = -Infinity, other = -Infinity;
      for (let j = 0; j < LAGS; j += 1) {
        best = Math.max(best, re[j] / norms[m * LAGS + j]);
        if (two) other = Math.max(other, im[j] / norms[(m + 1) * LAGS + j]);
      }
      out[m - from] = best / N / power[i];
      if (two) out[m + 1 - from] = other / N / power[i];
    }
    return { from, out };
  };
  const like = (i, m) => {
    const row = alike[i] ??= compare(i);
    return row.out[m - row.from] ?? 0;
  };
  // For each hit: the sound that recurs most within four seconds either way, and whether this hit is one of its strokes (1) or lies between two (2).
  let released=0;
  const role = new Uint8Array(n), stem = new Int32Array(n), kin = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    if(yieldDue()) await breathe();
    if (!dense[i]) continue;
    const [a, b] = spans[i];
    let model = a, most = -1;
    for (let j = a; j < b; j += 1) {
      let count = 0;
      for (let m = a; m < b; m += 1) if (like(j, m) > LIKE) count += 1;
      if (count * level[j] > most) {
        most = count * level[j];
        model = j;
      }
    }
    const strokes = [];
    for (let m = a; m < b; m += 1) if (like(model, m) > LIKE) strokes.push(m);
    stem[i] = model;
    const share = strokes.length / (b - a);
    if (strokes.length < 8 || share < 0.2 || share > 0.65) continue;
    const gaps = strokes.slice(1).map((m, k) => at[m] - at[strokes[k]]), beat = middle(gaps);
    if (gaps.filter((g) => Math.abs(g - beat) < 0.15 * beat).length / gaps.length < 0.7) continue;
    kin[i] = middle(strokes.map((m) => like(model, m)));
    if (like(model, i) > LIKE) role[i] = 1;
    else {
      const next = strokes.findIndex((m) => at[m] > at[i]);
      if (next > 0 && at[strokes[next]] - at[strokes[next - 1]] <= APART) role[i] = 2;
    }
    // What lies behind is not asked for again.
    while(released<a) alike[released++]=null;
  }
  const runs = () => {
    const out = [];
    for (let i = 0; i < n; i += 1) {
      if (!role[i]) continue;
      if (!out.length || at[i] - at[out.at(-1).at(-1)] > APART) out.push([i]);
      else out.at(-1).push(i);
    }
    return out;
  };
  for (const run of runs()) if (at[run.at(-1)] - at[run[0]] < 1.5) for (const i of run) role[i] = 0;
  for (const run of runs()) {
    const between = run.filter((i) => role[i] === 2);
    if (between.length < 3) continue;
    const near = middle(between.map((i) => Math.min(i ? at[i] - at[i - 1] : 99, i + 1 < n ? at[i + 1] - at[i] : 99))), weight = (i) => level[i] / Math.max(level[stem[i]], 1e-7);
    if (near < 0.12 || near > 0.205 || middle(between.map(weight)) >= 0.9 || middle(between.map((i) => kin[i])) < 0.75) continue;
    // A snare alone is no ground to hold back a kick.
    const held = between.filter((i) => weight(i) < 1 && events[stem[i]] & 1);
    if (held.length >= 3) for (const i of held) minor[i] = 1;
  }
  return minor;
};
/** Runs of even low strokes too quick to be shown one by one, as triples: from, to, mean distance, in seconds. Runs in the worker as well. */
var rushes = async (pcm, rate, events) => {
  const step = Math.round(rate / 1e3), n = Math.floor(pcm.length / step), power = new Float32Array(n);
  // 40 to 190 Hz.
  const pole = (hz, high) => {
    const w = 2 * Math.PI * hz / rate, c = Math.cos(w), a = Math.sin(w) / Math.SQRT2, g = 1 + a, b = high ? (1 + c) / 2 : (1 - c) / 2;
    return [b / g, (high ? -2 : 2) * b / g, b / g, -2 * c / g, (1 - a) / g];
  };
  const chain = [pole(40, true), pole(190, false), pole(190, false)];
  const [c0,c1,c2]=chain;
  let z0=0,z1=0,z2=0,z3=0,z4=0,z5=0;
  for (let k = 0, i = 0; k < n; k += 1) {
    if(!(k&8191) && yieldDue()) await breathe();
    let sum = 0;
    for (const end = i + step; i < end; i += 1) {
      let x = pcm[i];
      {
        const y0=c0[0]*x+z0;
        z0=c0[1]*x-c0[3]*y0+z1;
        z1=c0[2]*x-c0[4]*y0;
        x=y0;
        const y1=c1[0]*x+z2;
        z2=c1[1]*x-c1[3]*y1+z3;
        z3=c1[2]*x-c1[4]*y1;
        x=y1;
        const y2=c2[0]*x+z4;
        z4=c2[1]*x-c2[3]*y2+z5;
        z5=c2[2]*x-c2[4]*y2;
        x=y2;
      }
      sum += x * x;
    }
    power[k] = sum / step;
  }
  const level = new Float32Array(n);
  let run = 0;
  for (let k = 0; k < n + 7; k += 1) {
    run += (power[k] ?? 0) - (power[k - 15] ?? 0);
    if (k >= 7) level[k - 7] = Math.sqrt(Math.max(0, run / 15));
  }
  const rise = new Float32Array(n);
  for (let k = 17; k < n; k += 1) rise[k] = Math.max(0, level[k] - level[k - 17]);
  // The same from 120 to 420 Hz: a kick falls through this band as it starts, also where a bass note or a louder stroke still fills the one below.
  const attack = new Float32Array(n);
  {
    const c = [pole(120, true), pole(420, false), pole(420, false)], z = new Float64Array(6), body = new Float32Array(n);
    for (let k = 0, i = 0; k < n; k += 1) {
      if (!(k & 8191) && yieldDue()) await breathe();
      let sum = 0;
      for (const end = i + step; i < end; i += 1) {
        let x = pcm[i];
        for (let q = 0; q < 3; q += 1) {
          const p = c[q], y = p[0] * x + z[2 * q];
          z[2 * q] = p[1] * x - p[3] * y + z[2 * q + 1];
          z[2 * q + 1] = p[2] * x - p[4] * y;
          x = y;
        }
        sum += x * x;
      }
      body[k] = sum / step;
    }
    let sum = 0;
    for (let k = 0; k < n + 5; k += 1) {
      sum += (body[k] ?? 0) - (body[k - 11] ?? 0);
      if (k >= 5) attack[k - 5] = Math.sqrt(Math.max(0, sum / 11));
    }
    for (let k = n - 1; k >= 0; k -= 1) attack[k] = rise[k] + (k < 17 ? 0 : 2 * Math.max(0, attack[k] - attack[k - 13]));
  }
  const chains = [], all = [], hits = Array.from(events, (e) => Math.floor(e / 2048));
  const search = (attack, least, floor, only) => {
    // Every attack of the low band, 46 ms apart at the least; `part` is its height against the strongest within 750 ms.
    const tops = [];
    for (let k = 1; k < n - 1; k += 1) if (attack[k] >= 6e-3 && attack[k] > attack[k - 1] && attack[k] >= attack[k + 1]) tops.push(k);
    const taken = new Uint8Array(n);
    for (const k of [...tops].sort((a, b) => attack[b] - attack[a])) {
      let clear = true;
      for (let j = Math.max(0, k - 45); j <= k + 45 && clear; j += 1) if (taken[j]) clear = false;
      if (clear) taken[k] = 1;
    }
    const near = tops.filter((k) => taken[k]), part = near.map((k, i) => {
      let most = 0;
      for (let j = i; j >= 0 && k - near[j] <= 750; j -= 1) most = Math.max(most, attack[near[j]]);
      for (let j = i; j < near.length && near[j] - k <= 750; j += 1) most = Math.max(most, attack[near[j]]);
      return attack[k] / most;
    });
    const at = [], tall = [];
    near.forEach((k, i) => { if (part[i] >= floor) { at.push(k); tall.push(part[i]); } });
    // The best chain of attacks that ends with each pair of them. A chain may drift or change its pace, and may pass over a small attack; it never spans a missing one.
    const count = at.length, MOST = 4, worth = new Float64Array(count * MOST).fill(-1), back = new Int32Array(count * MOST).fill(-1), pace = new Float64Array(count * MOST);
    for (let j = 1; j < count; j += 1) {
      let passed = 0;
      for (let q = 0; q < MOST && j - 1 - q >= 0; q += 1) {
        const i = j - 1 - q, gap = at[j] - at[i];
        if (q) passed += tall[i + 1];
        if (gap > 126) break;
        if (gap < 53) continue;
        const own = 0.55 + 0.45 * Math.min(1, tall[j] * 1.6) - 1.2 * passed;
        let best = own, from = -1, keptPace = gap;
        for (let p = 0; p < MOST && i - 1 - p >= 0; p += 1) {
          const before = worth[i * MOST + p];
          if (before <= 0) continue;
          const held = pace[i * MOST + p], turn = Math.log(gap / held) / 0.16, sum = before + own - Math.min(2.2, turn * turn);
          if (sum > best) { best = sum; from = i * MOST + p; keptPace = Math.abs(turn) * 0.16 > 0.24 ? gap : held + 0.35 * (gap - held); }
        }
        worth[j * MOST + q] = best;
        back[j * MOST + q] = from;
        pace[j * MOST + q] = keptPace;
      }
    }
    const order = [];
    for (let s = 0; s < worth.length; s += 1) if (worth[s] >= 3) order.push(s);
    order.sort((a, b) => worth[b] - worth[a]);
    const used = new Uint8Array(count), kept = [];
    const heard = (t) => {
      let lo = 0, hi = hits.length;
      while (lo < hi) { const m = lo + hi >>> 1; if (hits[m] < t - 30) lo = m + 1; else hi = m; }
      return lo < hits.length && hits[lo] <= t + 45;
    };
    for (const top of order) {
      let chain = [], s = top;
      if (used[Math.floor(top / MOST)]) continue;
      for (; s >= 0; s = back[s]) {
        const j = Math.floor(s / MOST), i = j - 1 - s % MOST;
        if (used[j]) break;
        if (!chain.length) chain.push(j);
        if (used[i]) break;
        chain.push(i);
      }
      chain.reverse();
      for (const j of chain) used[j] = 1;
      // Neither end runs on for more than one stroke without a drum.
      const known = chain.map((j) => heard(at[j]));
      let a = known.indexOf(true), b = known.lastIndexOf(true);
      if (a < 0) continue;
      a = Math.max(0, a - 1); b = Math.min(chain.length - 1, b + 1);
      chain = chain.slice(a, b + 1);
      const gaps = chain.slice(1).map((j, k) => at[j] - at[chain[k]]);
      if (gaps.length < 5) continue;
      // Somewhere five distances in a row must be quick and even on their own, and the whole must be even from one to the next.
      let core = false, rough = 0;
      for (let k = 0; k + 5 <= gaps.length && !core; k += 1) {
        const five = gaps.slice(k, k + 5), mean = five.reduce((x, y) => x + y, 0) / 5;
        core = mean <= 110 && Math.max(...five) <= 116 && Math.sqrt(five.reduce((x, g) => x + (g - mean) ** 2, 0) / 5) < 0.13 * mean;
      }
      for (let k = 1, held = gaps[0]; k < gaps.length; k += 1) {
        const off = Math.abs(Math.log(gaps[k] / held));
        if (off > 0.2) rough += 1;
        held = off > 0.24 ? gaps[k] : held + 0.35 * (gaps[k] - held);
      }
      // Between true strokes the sound falls back. Dense noise, thinned to one peak in 46 ms, looks even as well, but never does.
      let high = 0, low = 0;
      for (let k = 0; k < gaps.length; k += 1) {
        const a = at[chain[k]], b = at[chain[k + 1]], third = Math.round((b - a) / 3);
        let most = 0;
        for (let m = a + third; m < b - third; m += 1) most = Math.max(most, attack[m]);
        high += attack[b]; low += most;
      }
      const crest = low / high;
      const share = known.slice(a, b + 1).filter(Boolean).length / chain.length;
      // Soft strokes between loud ones are a run as well if they keep a pattern and most of them were made out as drums. A bass line between kicks keeps one too, but is no drum.
      let turns = 0;
      const made = known.slice(a, b + 1), soft = chain.map((j) => tall[j] < 0.62), quiet = soft.filter(Boolean).length;
      if (chain.length >= 10 && quiet && crest < (only ? 0.35 : 0.35) && soft.filter((x, k) => x && made[k]).length >= 0.3 * quiet) for (let m = 2; m <= 4; m += 1) for (let o = 0; o < m; o += 1) {
        turns = Math.max(turns, soft.filter((x, k) => x === (k % m !== o)).length / chain.length);
      }
      if (only && turns < 0.85) continue;
      if (!core || rough > 0.2 * gaps.length || share < 0.2 || crest > (chain.length < 12 ? 0.42 : 0.5) || (turns < 0.85 && chain.filter((j) => tall[j] < 0.3).length > 0.2 * chain.length)) continue;
      kept.push({ t: chain.map((j) => at[j]), sure: share >= Math.max(least, chain.length < 10 ? 0.6 : 0) });
    }
    all.push(...kept);
  };
  search(attack, 0.4, 0.2, false);
  search(rise, 0.6, 0.2, false);
  // Once more for what is softer still, but then only a pattern of loud and soft counts.
  search(attack, 0.4, 0.1, true);
  // The sure ones first. Then whatever overlaps or touches one adds the strokes it has beyond either end; that part needs less proof of its own.
  for (const c of all) if (c.sure && !chains.some((o) => c.t[0] < o.at(-1) && c.t.at(-1) > o[0])) chains.push(c.t);
  const fits = (gap) => gap >= 53 && gap <= 126;
  for (let more = true, turn = 0; more && turn < 4; turn += 1) {
    more = false;
    for (const { t } of all) for (let i = 0; i < chains.length; i += 1) {
      const o = chains[i];
      if (t[0] > o.at(-1) + 126 || t.at(-1) < o[0] - 126) continue;
      const other = (x) => chains.some((q) => q !== o && x >= q[0] - 53 && x <= q.at(-1) + 53);
      let after = t.filter((x) => x > o.at(-1) + 52), before = t.filter((x) => x < o[0] - 52);
      const stop = after.findIndex(other), start = before.findLastIndex(other);
      if (stop >= 0) after = after.slice(0, stop);
      before = before.slice(start + 1);
      if (after.length > 1 && fits(after[0] - o.at(-1))) { o.push(...after); more = true; }
      if (before.length > 1 && fits(o[0] - before.at(-1))) { o.unshift(...before); more = true; }
    }
  }
  chains.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < chains.length;) {
    if (chains[i][0] - chains[i - 1].at(-1) > 126) i += 1;
    else chains[i - 1].push(...chains.splice(i, 1)[0]);
  }
  // Strokes of a sure run that were not made out as drums on their own, though the sound does begin anew there. They take kind, place and force from their neighbours that were.
  const missed = [];
  for (const t of chains) {
    const known = [], open = [];
    for (const x of t) {
      let lo = 0, hi = hits.length;
      while (lo < hi) { const m = lo + hi >>> 1; if (hits[m] < x - 45) lo = m + 1; else hi = m; }
      let near = -1;
      for (let i = lo; i < hits.length && hits[i] <= x + 45; i += 1) if (near < 0 || Math.abs(hits[i] - x) < Math.abs(hits[near] - x)) near = i;
      if (near < 0) open.push(x); else known.push([x, near]);
    }
    if (known.length < 4 || known.length < 0.4 * t.length) continue;
    const late = known.map(([x, i]) => hits[i] - x).sort((a, b) => a - b)[known.length >> 1], usual = known.map(([x]) => attack[x]).sort((a, b) => a - b)[known.length >> 1], force = known.map(([, i]) => events[i] >>> 7 & 15).sort((a, b) => a - b)[known.length >> 1];
    const kicks = known.filter(([, i]) => events[i] & 1).length * 2 >= known.length ? 1 : 2;
    for (const x of open) {
      const at = Math.round(x + late), size = attack[x] / usual;
      if (size < 0.4 || hits.some((h) => Math.abs(h - at) < 45)) continue;
      missed.push(at * 2048 + Math.round(force * Math.min(1, 0.6 + 0.4 * size)) * 128 + 20 * 4 + kicks);
    }
  }
  // One piece for each pace; pieces of one chain touch.
  const found = [];
  for (const t of chains) {
    let from = 0;
    while (from < t.length - 1) {
      let to = from + 1;
      while (to < t.length - 1) {
        const mean = (t[to] - t[from]) / (to - from), g = t[to + 1] - t[to], next = to + 2 < t.length ? t[to + 2] - t[to + 1] : g;
        if (to - from >= 3 && Math.abs(Math.log((g + next) / 2 / mean)) > 0.14) break;
        to += 1;
      }
      found.push(t[from] / 1e3, t[to] / 1e3, (t[to] - t[from]) / (to - from) / 1e3);
      from = to;
    }
  }
  return { rushes: Float32Array.from(found), rise, missed };
};
// Distinguish regular bass attacks from hats and alternating offbeat bass.
// A dropped hit breaks two inter-onset intervals but not this recurrence.
// Compare odd and even multiples, never add hits to the visual timeline.
function pulseGrid(low,period,repeat,peak) {
  if(repeat<.07 || repeat<.72*peak) return 0;
  const value=q=>{
    const x=period*q, i=x|0;
    return low[i]+(low[i+1]-low[i])*(x-i);
  };
  const first=value(1), odd=(first+value(3))*.5, even=(value(2)+value(4))*.5;
  const support=Math.min((odd-.08)/.075,(odd-.81*even)/.04,(repeat/peak-.72)/.14,(first-.10)/.07);
  return Math.max(0,Math.min(1,support));
}

/** Beats a minute and beats a bar for every second of a recording, as pairs; 0 where the bar is not known. It looks at how sounds begin in all bands, so parts without drums count as well.
 * `events` only settle which of two paces, one twice the other, the kicks follow. Runs in the worker as well. */
var pulse = async (pcm, rate, events) => {
  // How strongly something begins, a hundred times a second, in four bands: up to 150 Hz, to 800, to 4000 and above.
  const hop = Math.round(rate / 100), n = Math.floor(pcm.length / hop), seconds = Math.floor(n / 100), none = new Float32Array(0);
  if (seconds < 6) return none;
  const k = [150, 800, 4000].map((hz) => 1 - Math.exp(-2 * Math.PI * hz / rate)), power = [0, 1, 2, 3].map(() => new Float32Array(n));
  for (let f = 0, i = 0, a = 0, b = 0, c = 0, a2 = 0, b2 = 0, c2 = 0; f < n; f += 1) {
    if (!(f & 1023) && yieldDue()) await breathe();
    let e0 = 0, e1 = 0, e2 = 0, e3 = 0;
    for (const end = i + hop; i < end; i += 1) {
      const x = pcm[i];
      a += k[0] * (x - a); a2 += k[0] * (a - a2);
      b += k[1] * (x - b); b2 += k[1] * (b - b2);
      c += k[2] * (x - c); c2 += k[2] * (c - c2);
      e0 += a2 * a2; e1 += (b2 - a2) ** 2; e2 += (c2 - b2) ** 2; e3 += (x - c2) ** 2;
    }
    power[0][f] = e0; power[1][f] = e1; power[2][f] = e2; power[3][f] = e3;
  }
  const rises = power.map((p) => {
    const out = new Float32Array(n);
    let usual = 0;
    for (let f = 0; f < n; f += 1) {
      const v = Math.sqrt(p[f] / hop);
      usual = Math.max(1e-4, usual + (v - usual) * (v > usual ? 0.02 : 0.002));
      out[f] = Math.log1p(6 * v / usual);
    }
    for (let f = n - 1; f >= 0; f -= 1) out[f] = f > 1 ? Math.max(0, out[f] - out[f - 2]) : 0;
    return out;
  });
  const onset = new Float32Array(n), WEIGHT = [1.3, 1, 0.8, 0.7];
  rises.forEach((r, q) => { for (let f = 0; f < n; f += 1) onset[f] += WEIGHT[q] * r[f]; });
  const level = (x, reach) => {
    // Without its slow part.
    const out = new Float32Array(n);
    let sum = 0;
    for (let f = -reach; f < n; f += 1) {
      sum += (f + reach < n ? x[f + reach] : 0) - (f - reach - 1 >= 0 ? x[f - reach - 1] : 0);
      if (f >= 0) out[f] = Math.max(0, x[f] - sum / (2 * reach + 1));
    }
    return out;
  };
  const beatEnv = level(onset, 30), low = level(rises[0], 30);
  // Where a drum was made out, that counts for more than any other beginning.
  let usual = 1e-6;
  for (const v of beatEnv) usual += v / n;
  for (const e of events) {
    const at = Math.round(Math.floor(e / 2048) / 10), size = 3 * usual * (0.5 + (e >>> 7 & 15) / 30);
    for (let d = -1; d <= 1; d += 1) if (at + d >= 0 && at + d < n) {
      beatEnv[at + d] += size * (d ? 0.5 : 1);
      if (e & 1) low[at + d] += size * (d ? 0.4 : 0.8);
    }
  }
  // Correlate eight seconds around each second of the track.
  const LAGS = 460, S = 181, bpmOf = (s) => 54 * 2 ** (s / 70), scores = [];
  const alike = (x, mid) => {
    const from = Math.max(0, mid - 400), to = Math.min(n, mid + 400), len = to - from, w = new Float32Array(len), out = new Float32Array(LAGS + 2);
    let mean = 0, p = 1e-6;
    for (let i = 0; i < len; i += 1) mean += w[i] = Math.min(4, x[from + i]);
    mean /= len;
    for (let i = 0; i < len; i += 1) { w[i] -= mean; p += w[i] * w[i]; }
    // Smoothed by a hundredth either way, so that a beat may fall between two steps.
    for (let i = len - 2, next = w[len - 1]; i > 0; i -= 1) { const own = w[i]; w[i] = 0.25 * w[i - 1] + 0.5 * own + 0.25 * next; next = own; }
    for (let lag = 10; lag <= LAGS + 1; lag += 1) {
      let sum = 0;
      for (let i = lag; i < len; i += 1) sum += w[i] * w[i - lag];
      out[lag] = sum / p * len / Math.max(len * 0.4, len - lag);
    }
    return out;
  };
  const read = (a, lag) => { const i = lag | 0; return i >= LAGS ? 0 : a[i] + (a[i + 1] - a[i]) * (lag - i); };
  const strokes = Array.from(events, (e) => Math.floor(e / 2048) / 1e3), beaten = [], acoustic = [];
  const follow = (list, t) => {
    const out = new Float32Array(S);
    let lo = 0, hi = list.length;
    while (lo < hi) { const m = lo + hi >>> 1; if (list[m] < t + 0.5 - 3) lo = m + 1; else hi = m; }
    for (let i = lo; i + 1 < list.length && list[i + 1] <= t + 0.5 + 3; i += 1) {
      let gap = list[i + 1] - list[i];
      // A loud stroke is timed a little otherwise than a soft one: two distances that are nearly alike count as their mean.
      const next = (list[i + 2] ?? 0) - list[i + 1], last = list[i] - (list[i - 1] ?? 9e9);
      if (Math.abs(next / gap - 1) < 0.24) gap = (gap + next) / 2; else if (Math.abs(last / gap - 1) < 0.24) gap = (gap + last) / 2;
      const mid = 70 * Math.log2(60 / gap / 54);
      for (let s = Math.max(0, Math.ceil(mid - 8)); s <= Math.min(S - 1, mid + 8); s += 1) out[s] += gap / Math.min(2 * 3, seconds) * Math.exp(-0.5 * ((s - mid) / 3) ** 2);
    }
    return out;
  };
  for (let t = 0; t < seconds; t += 1) {
    if (!(t & 7) && yieldDue()) await breathe();
    const a = alike(beatEnv, t * 100 + 50), b = alike(low, t * 100 + 50), row = new Float32Array(S), again = new Float32Array(S);
    for (let s = 0; s < S; s += 1) {
      const lag = 6000 / bpmOf(s);
      let sum = 0;
      for (let q = 1; q <= 4; q += 1) sum += (read(a, lag * q) * 0.7 + read(b, lag * q) * 0.3) * [0, 0.34, 0.26, 0.16, 0.24][q];
      const wide = Math.log2(bpmOf(s) / 130) / 0.8;
      again[s] = sum;
      row[s] = sum + 0.25 * Math.exp(-0.5 * wide * wide);
    }
    // Drums that follow one another at that very distance: the share of the time round here that they fill. Of two paces, one twice the other, the sound repeats at both; only this tells which of them is played.
    const drums = follow(strokes, t);
    // Only where the sound as a whole comes back as well: a drum before the beat makes such distances too.
    const most = Math.max(0.05, ...again);
    for (let s = 0; s < S; s += 1) row[s] += 0.8 * (drums[s] = drums[s] ** 2 * Math.min(1, Math.max(0, (bpmOf(s) - 95) / 20)) * Math.min(1, Math.max(0, again[s] / most - 0.55) / 0.3));
    acoustic.push(again);
    if(strokes.length){
      for(let s=140;s<S;s++){
        const grid=pulseGrid(b,6000/bpmOf(s),again[s],most);
        row[s]+=.26*grid*Math.min(1,(s-140)/5);
      }
    }
    scores.push(row);
    beaten.push(drums);
  }
  // The path through all seconds: a pace is kept unless another one is clearly better for some while.
  let best = Float64Array.from(scores[0]);
  const from = [];
  for (let t = 1; t < seconds; t += 1) {
    const next = new Float64Array(S), back = new Uint8Array(S);
    let top = 0;
    for (let s = 1; s < S; s += 1) if (best[s] > best[top]) top = s;
    for (let s = 0; s < S; s += 1) {
      let v = best[top] - 0.8, q = top;
      for (let d = -2; d <= 2; d += 1) if (best[s + d] - 0.05 * Math.abs(d) > v) { v = best[s + d] - 0.05 * Math.abs(d); q = s + d; }
      next[s] = v + scores[t][s];
      back[s] = q;
    }
    from.push(back);
    best = next;
  }
  const path = new Uint8Array(seconds);
  for (let s = 1; s < S; s += 1) if (best[s] > best[path[seconds - 1]]) path[seconds - 1] = s;
  for (let t = seconds - 1; t > 0; t -= 1) path[t - 1] = from[t - 1][path[t]];
  const pace = Float32Array.from(path, bpmOf);
  const spans = [];
  for (let a = 0, b; a < seconds; a = b) {
    for (b = a + 1; b < seconds && Math.abs(path[b] - path[b - 1]) <= 2;) b += 1;
    const span = { a, b, s: path[a + b >> 1], proof: 0, told: 0 };
    // How many of its seconds really repeat at that pace, and whether anything begins there at all.
    for (let t = a; t < b; t += 1) {
      const wide = Math.log2(bpmOf(path[t]) / 130) / 0.8;
      let begins = 0;
      for (let f = t * 100; f < t * 100 + 100; f += 1) begins += beatEnv[f];
      if (begins > 1.5 && scores[t][path[t]] - 0.25 * Math.exp(-0.5 * wide * wide) - 0.8 * beaten[t][path[t]] > 0.1 || beaten[t][path[t]] > 0.5) span.proof += 1;
      span.told += beaten[t][path[t]];
    }
    spans.push(span);
  }
  // A pace that nothing bears out is no reading.
  const doubtful = new Uint8Array(seconds);
  for (const x of spans) if (x.proof < Math.max(3, 0.04 * (x.b - x.a))) doubtful.fill(1, x.a, x.b);
  // A few such seconds next to a sure stretch are read at its pace.
  for (const [i, x] of spans.entries()) if (doubtful[x.a] && x.b - x.a <= 10) {
    const o = [spans[i + 1], spans[i - 1]].find((y) => y && !doubtful[y.a] && y.b - y.a > 10);
    if (o) for (let t = x.a; t < x.b; t += 1) { doubtful[t] = 0; pace[t] = bpmOf(o === spans[i + 1] ? path[o.a] : path[o.b - 1]); }
    if (o) { x.s = o.s; x.told = seconds; }
  }
  // Where no drums tell, the nearest stretch with the same beat that has them does.
  for (const [i, own] of spans.entries()) for (let d = 1; own.told < 0.3 * (own.b - own.a) && d < spans.length && d<=12; d += 1) {
    const near = [spans[i - d], spans[i + d]].filter((x) => x && Math.max(own.a-x.b,x.a-own.b)<12 && x.told >= 0.3 * (x.b - x.a));
    if (near.some((x) => Math.abs(x.s - own.s) <= 4)) break;
    const o = near.find((x) => Math.abs(Math.abs(x.s - own.s) - 70) <= 4);
    if (o) { for (let t = own.a; t < own.b; t += 1) pace[t] = pace[t] * (o.s > own.s ? 2 : 0.5); break; }
  }
  // Only bridge a metric ambiguity when the neighbouring sections agree
  // AND the original audio supports their pulse inside the disputed span.
  for (let i=0;i<spans.length;i++) {
    const x=spans[i], len=x.b-x.a;
    // Look past a short fill if the next stable span is close on the clock.
    const anchor=dir=>{
      const y=spans[i+dir], z=spans[i+2*dir];
      if(y && z && y.b-y.a<Math.min(16,len*.5) && y.told<.3*(y.b-y.a)) return z;
      return y;
    };
    const left=anchor(-1), right=anchor(1);
    if (doubtful[x.a] || len>48 || len<3) continue;
    const around=[left,right].filter(y=>y && !doubtful[y.a] && y.b-y.a>=len*1.5 && y.proof>=8);
    if(!around.length || (left && right && (around.length!==2 || Math.abs(left.s-right.s)>3))) continue;
    const goal=around[0].s, ratio=bpmOf(x.s)/bpmOf(goal);
    const triplet=around.length===2 && Math.abs(ratio-4/3)<.04;
    const octave=Math.abs(ratio-.5)<.025 && x.told/len<.025;
    if(!triplet && !octave) continue;
    let support=0, own=0;
    for(let t=x.a;t<x.b;t++){
      support+=acoustic[t][goal];
      own+=acoustic[t][path[t]];
    }
    if(support<len*.065 || support<own*(triplet ? .71 : .74)) continue;
    for(let t=x.a;t<x.b;t++) pace[t]=bpmOf(goal);
  }
  // Beats along that pace.
  const cost = new Float64Array(n), prev = new Int32Array(n).fill(-1);
  let mean = 0;
  for (const v of beatEnv) mean += v / n;
  for (let f = 0; f < n; f += 1) {
    const p = 6000 / pace[Math.min(seconds - 1, f / 100 | 0)], a = Math.max(0, Math.round(f - p * 1.35)), b = Math.round(f - p * 0.7);
    let most = -1e9, q = -1;
    for (let j = a; j <= b; j += 1) { const x = Math.log((f - j) / p), v = cost[j] - 60 * x * x; if (v > most) { most = v; q = j; } }
    cost[f] = Math.min(3, beatEnv[f] / (mean * 3 + 1e-6)) + (q >= 0 && most > 0 ? most : 0);
    prev[f] = q >= 0 && most > 0 ? q : -1;
  }
  let f = n - 1;
  for (let j = Math.max(0, n - 150); j < n; j += 1) if (cost[j] > cost[f]) f = j;
  const beats = [];
  for (; f >= 0; f = prev[f]) beats.push(f);
  beats.reverse();
  const B = beats.length;
  // What each beat sounds like: its notes from 65 Hz to 1 kHz, and how each half of it begins in every band.
  const NOTES = 48, WIDTH = NOTES + 8, look = new Float32Array(B * WIDTH), slow = 6, rate2 = rate / slow, len = Math.round(rate2 * 0.24), turns = new Float32Array(NOTES), window = Float32Array.from({ length: len }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / len));
  for (let q = 0; q < NOTES; q += 1) turns[q] = 2 * Math.cos(2 * Math.PI * 65.41 * 2 ** (q / 12) / rate2);
  const piece = new Float32Array(len);
  for (let i = 0; i < B; i += 1) {
    if (yieldDue()) await breathe();
    const o = (beats[i] * hop + hop * 4), row = i * WIDTH;
    for (let j = 0; j < len; j += 1) { let v = 0; for (let m = 0; m < slow; m += 1) v += pcm[o + j * slow + m] || 0; piece[j] = v * window[j]; }
    let sum = 1e-9;
    for (let q = 0; q < NOTES; q += 1) {
      let s1 = 0, s2 = 0;
      const c = turns[q];
      for (let j = 0; j < len; j += 1) { const s0 = piece[j] + c * s1 - s2; s2 = s1; s1 = s0; }
      sum += look[row + q] = Math.sqrt(Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)));
    }
    for (let q = 0; q < NOTES; q += 1) look[row + q] *= NOTES / sum;
    const half = i + 1 < B ? (beats[i + 1] - beats[i]) / 2 : 20;
    for (let h = 0; h < 2; h += 1) for (let q = 0; q < 4; q += 1) {
      let v = 0;
      for (let m = -4; m <= 5; m += 1) v += rises[q][Math.round(beats[i] + h * half) + m] || 0;
      look[row + NOTES + h * 4 + q] = Math.min(3, v);
    }
  }
  // For every fourth beat: which distance in beats brings the same again, within 32 beats round it.
  const METERS = [2, 3, 4, 5, 7], REACH = 32, votes = [], at = [];
  for (let mid = 0; mid < B; mid += 4) {
    if (yieldDue()) await breathe();
    const a = Math.max(0, mid - REACH), b = Math.min(B, mid + REACH), avg = new Float64Array(WIDTH), sim = new Float64Array(29);
    if (b - a < 24) { votes.push(null); at.push(beats[mid] / 100); continue; }
    for (let i = a; i < b; i += 1) for (let q = 0; q < WIDTH; q += 1) avg[q] += look[i * WIDTH + q] / (b - a);
    let whole = [1e-9, 1e-9];
    for (let i = a; i < b; i += 1) for (let q = 0; q < WIDTH; q += 1) whole[q < NOTES ? 0 : 1] += (look[i * WIDTH + q] - avg[q]) ** 2 / (b - a);
    for (let lag = 1; lag <= 28 && lag < (b - a) * 0.6; lag += 1) {
      let x = 0, y = 0;
      for (let i = a + lag; i < b; i += 1) for (let q = 0; q < WIDTH; q += 1) {
        const v = (look[i * WIDTH + q] - avg[q]) * (look[(i - lag) * WIDTH + q] - avg[q]);
        if (q < NOTES) x += v; else y += v;
      }
      sim[lag] = (x / whole[0] + y / whole[1]) / 2 / (b - a - lag);
    }
    votes.push(METERS.map((m) => {
      let on = 0, i = 0, off = 0, j = 0;
      for (let lag = 1; lag <= 28 && sim[lag]; lag += 1) if (lag % m) { off += sim[lag]; j += 1; } else { on += sim[lag]; i += 1; }
      return i > 1 ? on / i - off / j : 0;
    }));
    at.push(beats[mid] / 100);
  }
  // One reading for a while: it changes only when another has the better evidence for some bars.
  const states = [0, 3, 4, 5, 7], N = votes.length, bars = new Uint8Array(N);
  let hold = new Float64Array(states.length);
  const trail = [];
  for (const v of votes) {
    const top = hold.indexOf(Math.max(...hold)), next = new Float64Array(states.length), back = new Uint8Array(states.length);
    states.forEach((m, s) => {
      back[s] = hold[s] >= hold[top] - 0.35 ? s : top;
      next[s] = Math.max(hold[s], hold[top] - 0.35) + (!v ? 0 : !s ? 0.01 : m === 4 ? Math.max(v[0], v[2]) : v[[3, 5, 7].indexOf(m) + (m === 3 ? 1 : 2)]);
    });
    trail.push(back);
    hold = next;
  }
  for (let i = N - 1, s = hold.indexOf(Math.max(...hold)); i >= 0; i -= 1) { bars[i] = states[s]; s = trail[i][s]; }
  // Quiet or crowded parts say little about it. They take over what the nearest clear part of the same song says, if it runs at the same pace.
  const clear = Uint8Array.from(bars);
  for (let i = 0; i < N; i += 1) for (let d = 1; !clear[i] && !bars[i] && d < N; d += 1) for (const j of [i - d, i + d]) {
    if (!bars[i] && j >= 0 && j < N && clear[j] && Math.abs(pace[Math.min(seconds - 1, at[i] | 0)] / pace[Math.min(seconds - 1, at[j] | 0)] - 1) < 0.05) bars[i] = clear[j];
  }
  // Two numbers for each second: beats a minute and beats a bar, 0 where that is not known.
  const out = new Float32Array(seconds * 2);
  for (let t = 0, i = 0; t < seconds; t += 1) {
    while (i + 1 < B && beats[i + 1] < t * 100) i += 1;
    // The mean over the beats near it that keep the pace is finer than the grid of paces.
    const p = 6000 / pace[t];
    let a = i, b = i;
    while (a > 0 && i - a < 12 && Math.abs((beats[a] - beats[a - 1]) / p - 1) < 0.09) a -= 1;
    while (b + 1 < B && b - i < 12 && Math.abs((beats[b + 1] - beats[b]) / p - 1) < 0.09) b += 1;
    const refined=b-a>=6 ? 6000*(b-a)/(beats[b]-beats[a]) : pace[t];
    // A single short irregular run must not drag an otherwise stable clock away.
    out[2*t]=Math.abs(refined/pace[t]-1)<.035 ? refined : pace[t];
  }
  for (let t = 0, i = 0; t < seconds && N; t += 1) {
    while (i + 1 < N && at[i + 1] <= t) i += 1;
    // Silence has no local pulse even when adjacent passages agreed.
    let energy=0;
    for(let j=Math.max(0,t*100-50);j<Math.min(n,t*100+150);j++) energy+=onset[j];
    if(energy<.001) doubtful[t]=1;
    out[2 * t + 1] = doubtful[t] ? 0 : bars[i];
    if (doubtful[t]) out[2 * t] = 0;
  }
  return out;
};
/** In crowded passages: which hits carry the steady step (0) and which fall between (1). `rise` is the attack of the low band, one value per millisecond.
 * Only hits that were heard are ever chosen; where no step holds, nothing is held back. Runs in the worker as well. */
var offBeats = (events, rise) => {
  const n = events.length, off = new Uint8Array(n), at = Array.from(events, (e) => Math.floor(e / 2048) / 1e3), REACH = 3, crowded = new Uint8Array(n);
  for (let i = 0, a = 0, b = 0; i < n; i += 1) {
    while (at[a] < at[i] - REACH) a += 1;
    while (b < n && at[b] <= at[i] + REACH) b += 1;
    let quick = 0;
    for (let k = a + 1; k < b; k += 1) if (at[k] - at[k - 1] < 0.142) quick += 1;
    if (at[b - 1] - at[a] > 3.4 && quick / (b - a - 1) >= 0.28 && (b - a) / (at[b - 1] - at[a]) >= 4.6) crowded[i] = 1;
  }
  const LOW = 47, HIGH = 84, stepAt = (t, prior) => {
    // Distances of 235 to 420 ms, judged together with their doubles, on every fifth millisecond.
    const from = Math.max(0, Math.round((t - 3.5) * 200)), to = Math.min(Math.floor(rise.length / 5), from + 1400), w = new Float32Array(Math.max(0, to - from));
    let mean = 0;
    for (let k = 0; k < w.length; k += 1) for (let j = 0; j < 5; j += 1) w[k] = Math.max(w[k], Math.sqrt(rise[(from + k) * 5 + j]));
    for (const x of w) mean += x / w.length;
    let power = 1e-9;
    for (let k = 0; k < w.length; k += 1) power += (w[k] -= mean) ** 2;
    const alike = (lag) => {
      let sum = 0;
      for (let k = lag; k < w.length; k += 1) sum += w[k] * w[k - lag];
      return sum / power;
    };
    let best = 0, step = 0;
    for (let lag = LOW; lag <= HIGH; lag += 1) {
      // A step once found is only given up for a clearly better one.
      const worth = (alike(lag) + Math.max(alike(lag * 2 - 1), alike(lag * 2), alike(lag * 2 + 1))) * (prior && Math.abs(lag / 200 / prior - 1) < 0.05 ? 1.5 : 1);
      if (worth > best) { best = worth; step = lag / 200; }
    }
    return best > 0.2 ? step : 0;
  };
  for (let i = 0; i < n; i += 1) {
    if (!crowded[i]) continue;
    let end = i + 1;
    while (end < n && crowded[end] && at[end] - at[end - 1] < 0.9) end += 1;
    const from = i, count = end - from;
    i = end - 1;
    if (count < 12) continue;
    // The chain of hits whose distances come closest to one step, or to two where one is left out.
    const worth = new Float64Array(count), back = new Int32Array(count).fill(-1), steps = [];
    let known = -9;
    for (let k = 0; k < count; k += 1) {
      const t = at[from + k], own = (events[from + k] >>> 7 & 15) / 15 * 0.5 + ((events[from + k] & 3) === 3 ? 0.35 : 0) + 0.3;
      steps.push(t - known > 1 ? (known = t, stepAt(t, steps[k - 1])) : steps[k - 1]);
      const step = steps[k];
      worth[k] = own;
      if (step) for (let j = k - 1; j >= 0 && t - at[from + j] < step * 2.3; j -= 1) {
        const gap = (t - at[from + j]) / step, times = gap < 1.5 ? 1 : 2, miss = (gap - times) / 0.12, sum = worth[j] + own - Math.min(3, miss * miss * 0.5) - (times - 1) * 0.5;
        if (gap > 0.6 && sum > worth[k]) { worth[k] = sum; back[k] = j; }
      }
    }
    let last = count - 1;
    for (let k = Math.max(0, count - 6); k < count; k += 1) if (worth[k] > worth[last]) last = k;
    const chain = [];
    for (let k = last; k >= 0; k = back[k]) chain.unshift(k);
    const even = chain.slice(1).map((k, q) => { const g = (at[from + k] - at[from + chain[q]]) / steps[k]; return Math.abs(g - Math.round(g)) < 0.16 ? 1 : 0; });
    if (chain.length < 6) continue;
    // Held only as long as the step holds: four of the five distances round a hit must fit.
    for (let q = 1; q < chain.length; q += 1) {
      const a = Math.max(0, q - 3), near = even.slice(a, a + 5);
      if (near.reduce((x, y) => x + y, 0) < 4) continue;
      for (let k = chain[q - 1] + 1; k < chain[q]; k += 1) off[from + k] = 1;
    }
  }
  return off;
};
// ---- where the music is at full force
/** Runs in the scanning worker. How loud each quarter of a second is, in decibels, the low end counted once more: a drop is heard there first. */
var loudness = (pcm, rate) => {
  const step = Math.round(rate / 4), n = Math.floor(pcm.length / step), out = new Float32Array(n), k = 1 - Math.exp(-2 * Math.PI * 150 / rate);
  let a = 0, b = 0;
  for (let i = 0, p = 0; i < n; i += 1) {
    let all = 0, low = 0;
    for (const end = p + step; p < end; p += 1) {
      const x = pcm[p];
      a += (x - a) * k;
      b += (a - b) * k;
      all += x * x;
      low += b * b;
    }
    out[i] = 10 * Math.log10(all / step + 1e-6) + 2.5 * Math.log10(low / step + 1e-6);
  }
  return out;
};
/** What the loudness of a whole song says about its parts. Null where it is as loud from beginning to end, for then it says nothing. */
var forceOf = (level) => {
  if (!level || level.length < 160) return null;
  const n = level.length, sum = new Float64Array(n + 1);
  for (let i = 0; i < n; i += 1) sum[i + 1] = sum[i] + level[i];
  const clip = (i) => Math.max(0, Math.min(n, Math.round(i))), mean = (a, b) => {
    const i = clip(a * 4), j = Math.max(i + 1, clip(b * 4));
    return i >= n ? -99 : (sum[Math.min(n, j)] - sum[i]) / (Math.min(n, j) - i);
  };
  const hot = new Uint8Array(n), wide = Array.from({ length: n }, (_, i) => mean(i / 4 - 1, i / 4 + 1.25)), top = [...wide].sort((a, b) => a - b)[Math.floor(n * 0.92)];
  let full = 0;
  for (let i = 0; i < n; i += 1) full += hot[i] = wide[i] > top - 2.6 ? 1 : 0;
  if (full > n * 0.7) return null;
  // Where it comes in all at once and stays.
  const drops = [];
  for (let i = 8; i < n - 24; i += 1) {
    const t = i / 4, rise = mean(t, t + 1) - mean(t - 1, t), stay = mean(t, t + 6);
    if (rise < 2.5 || stay < top - 2.6 || stay - mean(t - 3, t) < 2) continue;
    const last = drops.at(-1);
    if (last && t - last.at < 6) {
      if (rise > last.rise) Object.assign(last, { at: t, rise });
    } else drops.push({ at: t, rise });
  }
  return {
    drops: drops.map((d) => d.at),
    /** The share of a stretch that is at full force. */
    hot(from, to) {
      const a = clip(from * 4), b = Math.max(a + 1, clip(to * 4));
      let count = 0;
      for (let i = a; i < b && i < n; i += 1) count += hot[i];
      return count / (b - a);
    }
  };
};
// src/stage.js
var STYLES = { prism: Look };
var KEEP_MS = 4e3;
var SETTLE = 1.7;
var BUDGET = {
  auto: { canvas: 62e5, effects: 24e5, density: 2 },
  high: { canvas: 15e6, effects: 9e6, density: 2 },
  medium: { canvas: 52e5, effects: 21e5, density: 2 },
  low: { canvas: 16e5, effects: 52e4, density: 1.1 },
  flat: { canvas: 16e5, effects: 16e5, density: 1.5 }
};
var Governor = class {
  constructor() {
    this.reset(1);
  }
  reset(top) {
    this.top = top;
    this.scale = top;
    this.period = 1 / 60;
    this.slow = 0;
    this.good = 0;
    this.even = 0;
    this.mean = 1 / 60;
    this.patience = 12;
    this.sinceRaise = 99;
    this.pressure=this.probe=0;this.blocked=false;
    this.beaten=false;this.before=undefined;
    this.warmup = 1.2;
  }
  /** Above 60: `best` is the shortest interval the host has shown. Reduces only for frames that are really missed, and takes it back if that did not help. */
  rapid(dt, best, cap) {
    if (this.warmup > 0) {
      this.warmup -= dt;
      this.mean = best;
      return false;
    }
    if (dt > 0.25) return false;
    // Under a limit that does not divide the display's rate, ticks fall one host frame apart or two; neither is a missed one.
    const goal = Math.max(best, cap), late = goal + best * 0.88;
    this.mean += (dt - this.mean) * 0.05;
    this.since = (this.since ?? 0) + dt;
    this.slow = clamp(this.slow + (dt > late ? dt : -dt * 0.3), 0, 2);
    this.good = dt < late ? this.good + dt : Math.max(0, this.good - dt * 4);
    if (this.slow > 1.2 && !this.beaten) {
      this.slow = this.good = 0;
      this.before ??= this.mean;
      if (this.scale > this.top * 0.65) {
        this.scale = Math.max(this.top * 0.64, this.scale * 0.8);
        this.since = 0;
        return true;
      }
      // Smaller did not bring the frames back: it is not the effects. The picture gets its sharpness back.
      this.beaten = true;
      if (this.mean > this.before * 0.8) {
        this.scale = this.top;
        return true;
      }
    }
    if (this.good > 6) {
      this.beaten = false;
      this.before = undefined;
    }
    if (this.good > this.patience && this.scale < this.top) {
      this.patience = Math.min(240, this.patience * 2);
      this.scale = Math.min(this.top, this.scale * 1.15);
      this.good = 0;
      return true;
    }
    return false;
  }
  /** Returns true when the scale changed. */
  step(dt) {
    if (this.warmup > 0) {
      this.warmup -= dt;
      return false;
    }
    if (dt > 0.25) return false;
    const interval = Math.max(dt, 1 / 250);
    // Frames that come evenly but slowly are the host's own rate: a smaller picture would not bring more of them.
    this.even = Math.abs(interval - this.mean) < this.mean * 0.12 ? this.even + dt : Math.max(0, this.even - dt * 6);
    this.mean += (interval - this.mean) * 0.08;
    if (this.even > 0.4 && this.mean > this.period * 1.3) this.period = this.mean;
    this.period = interval < this.period * 0.97 ? mix(this.period, interval, 0.25) : this.period + (interval - this.period) * 15e-4;
    const goal = Math.max(this.period, this.capped ? 1/60 : 1/120);
    this.sinceRaise += dt;
    this.slow = clamp(this.slow + (dt > goal * 1.4 ? dt : -dt * 0.5), 0, 2);
    this.good = dt < goal * 1.25 ? this.good + dt : Math.max(0, this.good - dt * 4);
    if(this.auto){
      // Probe sustained, even slowdowns too. If the host itself is capped,
      // a smaller target won't help. Don't keep shrinking in that case.
      this.pressure=this.mean>.023 ? this.pressure+dt:Math.max(0,this.pressure-2*dt);
      if(this.mean<.019){this.probe=0;this.blocked=false;}
      if(this.pressure>1.6 && !this.blocked && this.scale>this.top*.55){
        if(this.probe && this.mean>=this.probe*.94)this.blocked=true;
        else {this.probe=this.mean;this.slow=1;}
        this.pressure=0;
      }
      if(this.mean>.021)this.good=0;
    }
    if (this.slow > 0.9 && this.scale > this.top * 0.42) {
      if (this.sinceRaise < 10) this.patience = Math.min(240, this.patience * 2);
      this.scale = Math.max(this.top * 0.42, this.scale * 0.8);
      this.slow = 0;
      this.good = 0;
      return true;
    }
    if (this.good > this.patience && this.scale < this.top) {
      this.scale = Math.min(this.top, this.scale * 1.15);
      this.good = 0;
      this.sinceRaise = 0;
      return true;
    }
    return false;
  }
};
/** Whether the computer runs on its battery. Unknown counts as plugged in. */
var power = {
  battery: false,
  known: false,
  watch() {
    let gone = false, source = null;
    const read = () => {
      power.battery = !source.charging;
      power.known = true;
    };
    try {
      globalThis.navigator?.getBattery?.().then((battery) => {
        if (gone) return;
        source = battery;
        read();
        battery.addEventListener("chargingchange", read);
      }).catch(() => {});
    } catch {
    }
    return () => {
      gone = true;
      source?.removeEventListener("chargingchange", read);
      power.battery = power.known = false;
    };
  }
};
/** How often the host really calls, told from its own time stamps, and whether the high rate can be held. */
var Cadence = class {
  constructor() {
    this.gaps = new Float32Array(32);
    this.sorted = new Float32Array(32);
    this.count = 0;
    this.period = this.typical = this.best = 0;
    this.high = false;
    this.late = this.held = this.strain = this.wait = this.slower = 0;
    this.backoff = 30;
  }
  get hz() {
    return this.period ? 1 / this.period : 0;
  }
  /** `loaded`: frames are being drawn above 60, so a slow host may be this mod's own doing. */
  push(dt, loaded) {
    if (!(dt > 0) || dt > 0.1) return;
    this.gaps[this.count++ % 32] = dt;
    this.wait = Math.max(0, this.wait - dt);
    if (this.count < 24 || this.count % 8) return;
    const n = Math.min(32, this.count), list = this.sorted.subarray(0, n);
    list.set(this.gaps.subarray(0, n));
    list.sort();
    // The lower quartile: a few missed frames do not make the display slower.
    this.period = list[n >> 2];
    this.typical = list[n >> 1];
    if (!this.best || this.period < this.best) this.best = this.period;
    else if (!loaded && this.period > this.best * 1.2) {
      this.slower += 1;
      if (this.slower > 12) this.best = this.period;
      return;
    }
    this.slower = 0;
  }
  /** For "smart": may the picture be drawn above 60 now? `reduced`: the effects have already been made smaller. */
  rise(dt, allowed, reduced) {
    if (!allowed) {
      this.high = false;
      this.late = 0;
      return false;
    }
    if (!this.high) {
      if (this.period && this.period < 1 / 80 && !this.wait) {
        this.high = true;
        this.late = this.held = this.strain = 0;
      }
      return this.high;
    }
    if (dt > 0.1) return true;
    this.held += dt;
    this.late += ((dt > this.best * 1.4 ? 1 : 0) - this.late) * ease(dt, 1);
    if (this.held > 120) this.backoff = 30;
    // More than a third missed for good: an even 60 looks better than an uneven 120.
    this.strain = this.late > 0.35 ? this.strain + dt : 0;
    if (this.strain > (reduced ? 1.5 : 5)) {
      this.high = false;
      this.wait = this.backoff;
      this.backoff = Math.min(480, this.backoff * 2);
    }
    return this.high;
  }
};
/** Frame times for the checking display: the usual one, the slow ones, and what this mod's own script takes of them. */
/** What a change of song costs the main thread, by part: the longest single hold of each, in milliseconds. */
var held = new Map();
var timed = (part, run) => {
  const begun = performance.now();
  try {
    return run();
  } finally {
    held.set(part, Math.max(held.get(part) ?? 0, performance.now() - begun));
  }
};
var HELD = [["mount", "启动"], ["cover", "封面"], ["words", "歌词排版"], ["sound", "音频"]];
var Pace = class {
  constructor() {
    this.gaps = [];
    this.own = [];
    this.text = this.change = "";
    this.left = this.worst = 0;
  }
  song() {
    this.left = 5;
    this.worst = this.frames = this.samples = this.window = 0;
    this.gaps.length=this.own.length=0;
    this.rates=this.text=this.change="";
    for(const [k] of HELD)if(k!=="mount")held.delete(k);
  }
  /** `note`: what the host delivers, counted, not assumed. */
  sample(dt,scale,note){
    this.samples=(this.samples||0)+1;
    this.window=(this.window||0)+dt;
    if(this.window>=1){
      this.rates="绘制 "+Math.round((this.frames||0)/this.window)+" FPS · 引擎更新 "+Math.round(this.samples/this.window)+" Hz · 特效比例 "+Math.round(scale*100)+"%"+(note?.(this.window)??"");
      this.samples=this.frames=this.window=0;
    }
  }
  add(gap, own) {
    this.frames=(this.frames||0)+1;
    if (this.left > 0) {
      // The first five seconds of a song, by their slowest frame, and how much of it was this mod's own.
      this.left -= gap / 1e3;
      this.worst = Math.max(this.worst, gap);
      if (this.left <= 0) this.change = `切歌后最慢一帧 ${this.worst.toFixed(0)} ms，其中碎光单次最长：${HELD.map(([k, name]) => `${name} ${(held.get(k) ?? 0).toFixed(0)}`).join(" · ")}`;
    }
    this.gaps.push(gap);
    this.own.push(own);
    if (this.gaps.length < 240) return;
    const at = (list, share) => list.sort((a, b) => a - b)[Math.floor(list.length * share)].toFixed(1);
    this.text = `帧间隔 ${at(this.gaps, 0.5)} / 95% ${at(this.gaps, 0.95)} ms  脚本 ${at(this.own, 0.5)} / 95% ${at(this.own, 0.95)} ms`;
    this.gaps.length = this.own.length = 0;
  }
};
var samePalette = (a, b) => a && b && a.hue === b.hue && a.accent[0] === b.accent[0] && a.accent[1] === b.accent[1] && a.glow[2] === b.glow[2];
// Offline analysis runs in an isolated worker with its own spectrum history.
var scanSource = `// src/audio/host-model.js
var MIN_DB = -100;
var MAX_DB = -30;
var SMOOTHING = 0.6;
var CLIP_LEVEL = 10 ** (MAX_DB / 20);
var BYTE_TO_LINEAR = (() => {
  const table = new Float32Array(256);
  for (let b = 1; b < 256; b += 1) table[b] = 10 ** ((MIN_DB + b / 255 * (MAX_DB - MIN_DB)) / 20);
  return table;
})();
var blackmanLobe = (offset) => {
  const sinc = (x) => Math.abs(x) < 1e-6 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
  const o = Math.abs(offset);
  if (o >= 3) return 0;
  return Math.abs(0.42 * sinc(o) + 0.25 * (sinc(o - 1) + sinc(o + 1)) + 0.04 * (sinc(o - 2) + sinc(o + 2))) / 0.42;
};
var clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x;
var mix = (a, b, t) => a + (b - a) * t;
// src/audio/ear.js
var LOWS = Array.from({ length: 12 }, (_, i) => 36 * (380 / 36) ** (i / 11));
var HIGHS = [420, 800, 1600, 3200, 6400, 12e3, 16e3];
var CEILING = [[23, 75], [75, 150], [150, 300]];
var BANDS = LOWS.length + HIGHS.length - 1;
var SEEN = BANDS + CEILING.length;
var INPUTS = SEEN + BANDS;
var TICK = 1 / 60;
var unpack = ({ scale, data }) => {
  const bytes2 = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return Float32Array.from(new Int16Array(bytes2.buffer), (v) => v * scale);
};
var sigmoid = (x) => 1 / (1 + Math.exp(-x));
var layer = (out, bias, input, weights2, state, recurrent) => {
  const size = out.length;
  out.set(bias);
  for (let i = 0; i < input.length; i += 1) {
    const v = input[i];
    for (let j = 0, at = i * size; j < size; j += 1) out[j] += v * weights2[at + j];
  }
  for (let i = 0; i < state.length; i += 1) {
    const v = state[i];
    for (let j = 0, at = i * size; j < size; j += 1) out[j] += v * recurrent[at + j];
  }
};
var Net = class {
  constructor(net) {
    this.net = net;
    const size = net.bz.length;
    this.input = new Float32Array(net.mu.length);
    this.state = new Float32Array(size);
    this.update = new Float32Array(size);
    this.forget = new Float32Array(size);
    this.fresh = new Float32Array(size);
  }
};
var Ear = class {
  constructor() {
    this.reference = new Float32Array(BANDS);
    this.seen = new Float32Array(INPUTS);
    this.before = new Float32Array(BANDS);
    this.reset();
  }
  reset() {
    this.reference.fill(4e-4);
    this.seen.fill(0);
    this.ticks = 0;
  }
  look(dt, low, sharp, ceiling2, binWidth) {
    const { reference } = this;
    const rise = 1 - Math.exp(-dt / 0.4);
    const sink = Math.exp(-dt / 9);
    const half = 2 ** (1 / 6);
    for (let b = 0; b < BANDS; b += 1) {
      let sum = 0;
      let count = 0;
      if (b < LOWS.length) {
        const from = LOWS[b] / half;
        const to = LOWS[b] * half;
        const step = Math.max(2.5, (to - from) / 8);
        for (let hz = from; hz <= to; hz += step) {
          const v = low.show(hz);
          sum += v * v;
          count += 1;
        }
      } else {
        const to = Math.min(sharp.length - 1, Math.round(HIGHS[b - LOWS.length + 1] / binWidth));
        for (let k = Math.round(HIGHS[b - LOWS.length] / binWidth); k < to; k += 1) {
          sum += sharp[k] * sharp[k];
          count += 1;
        }
      }
      const level = count ? Math.sqrt(sum / count) : 0;
      reference[b] = Math.max(4e-4, level > reference[b] ? mix(reference[b], level, rise) : reference[b] * sink);
      this.seen[b] = Math.log1p(9 * level / reference[b]);
    }
    for (let i = 0; i < CEILING.length; i += 1) {
      const from = Math.max(1, Math.round(CEILING[i][0] / binWidth));
      const to = Math.round(CEILING[i][1] / binWidth);
      let full = 0;
      for (let k = from; k <= to; k += 1) full += ceiling2[k];
      this.seen[BANDS + i] = full / (to - from + 1);
    }
    const { seen, before } = this;
    if (!this.ticks) before.set(seen.subarray(0, BANDS));
    this.ticks += 1;
    this.looks = 0;
    for (let b = 0; b < BANDS; b += 1) {
      seen[SEEN + b] = Math.max(0, seen[b] - before[b]);
      before[b] = seen[b];
    }
    this.capture(seen);
  }
};

// src/audio/lowband.js
var OVERSAMPLE = 4;
var ITERATIONS = 4;
var TOP_HZ = 430;
var LOW_MIN = 18;
var LOW_STEP = 2.5;
var LOW_COUNT = 164;
var UNDO = 0.5;
var LowBand = class {
  constructor() {
    this.live = new Float32Array(LOW_COUNT);
    this.binWidth = 0;
  }
  configure(binWidth) {
    if (binWidth === this.binWidth) return;
    this.binWidth = binWidth;
    const bins = Math.max(8, Math.ceil(TOP_HZ / binWidth) + 4);
    const cells = (bins - 2) * OVERSAMPLE;
    this.bins = bins;
    this.cells = cells;
    this.source = new Float64Array(cells).fill(1e-9);
    this.liveSource = new Float64Array(cells).fill(1e-9);
    this.model = new Float64Array(bins);
    this.ratio = new Float64Array(bins);
    this.power = new Float64Array(bins);
    this.recovered = new Float32Array(bins);
    this.before = new Float32Array(bins);
    this.first = new Int16Array(cells);
    this.last = new Int16Array(cells);
    this.kernel = new Float64Array(cells * bins);
    this.gain = new Float64Array(cells);
    for (let c = 0; c < cells; c += 1) {
      const at = 0.4 + c / OVERSAMPLE;
      let first = bins;
      let last = -1;
      for (let k = 0; k < bins; k += 1) {
        const w = blackmanLobe(k - at) ** 2 + blackmanLobe(k + at) ** 2;
        if (w <= 1e-7) continue;
        this.kernel[c * bins + k] = w;
        this.gain[c] += w;
        first = Math.min(first, k);
        last = Math.max(last, k);
      }
      this.first[c] = first;
      this.last[c] = last;
    }
    const sigma = Math.max(8, binWidth * 0.36);
    this.outFirst = new Int16Array(LOW_COUNT);
    this.outLast = new Int16Array(LOW_COUNT);
    this.outWeight = new Float32Array(LOW_COUNT * cells);
    for (let i = 0; i < LOW_COUNT; i += 1) {
      const hz = LOW_MIN + i * LOW_STEP;
      let first = cells;
      let last = -1;
      for (let c = 0; c < cells; c += 1) {
        const d = (hz - (0.4 + c / OVERSAMPLE) * binWidth) / sigma;
        const w = Math.exp(-0.5 * d * d);
        if (w < 4e-3) continue;
        this.outWeight[i * cells + c] = w;
        first = Math.min(first, c);
        last = Math.max(last, c);
      }
      this.outFirst[i] = first;
      this.outLast[i] = last;
    }
  }
  /** \`linear\`: magnitudes of the first bins; \`clip\`: the magnitude from which a bin counts as saturated. */
  update(linear, clip = CLIP_LEVEL) {
    const { bins, model, power, recovered, before, live } = this;
    const clipPower = (clip * 0.985) ** 2;
    for (let k = 0; k < bins; k += 1) power[k] = linear[k] * linear[k];
    this.solve(this.source, clipPower);
    for (let k = 0; k < bins; k += 1) {
      recovered[k] = power[k] >= clipPower ? Math.sqrt(Math.max(model[k], power[k])) : linear[k];
    }
    for (let k = 0; k < bins; k += 1) {
      const fresh = Math.max(recovered[k] * 0.04, (recovered[k] - UNDO * before[k]) / (1 - UNDO));
      before[k] = recovered[k];
      power[k] = fresh * fresh;
    }
    this.solve(this.liveSource, Infinity);
    this.resample(this.liveSource, live);
  }
  /** Explains \`power\` as tones on the fine grid; the result stays in \`source\`, its spectrum in \`model\`. */
  solve(source, clipPower) {
    const { bins, cells, model, ratio, power, kernel, gain, first, last } = this;
    for (let c = 0; c < cells; c += 1) {
      const at = 0.4 + c / OVERSAMPLE;
      const k = Math.min(bins - 2, at | 0);
      const f = at - k;
      source[c] = source[c] * 0.5 + 0.25 * (power[k] * (1 - f) + power[k + 1] * f) + 1e-12;
    }
    for (let iteration = 0; iteration <= ITERATIONS; iteration += 1) {
      model.fill(1e-13);
      for (let c = 0; c < cells; c += 1) {
        const s = source[c];
        const base = c * bins;
        for (let k = first[c]; k <= last[c]; k += 1) model[k] += kernel[base + k] * s;
      }
      if (iteration === ITERATIONS) break;
      for (let k = 0; k < bins; k += 1) {
        const r = power[k] / model[k];
        ratio[k] = power[k] >= clipPower && r < 1 ? 1 : r;
      }
      for (let c = 0; c < cells; c += 1) {
        const base = c * bins;
        let sum = 0;
        for (let k = first[c]; k <= last[c]; k += 1) sum += kernel[base + k] * ratio[k];
        source[c] *= sum / gain[c];
      }
    }
  }
  resample(source, values) {
    const { cells, outFirst, outLast, outWeight } = this;
    for (let i = 0; i < LOW_COUNT; i += 1) {
      const base = i * cells;
      let sum = 0;
      for (let c = outFirst[i]; c <= outLast[i]; c += 1) sum += outWeight[base + c] * source[c];
      values[i] = Math.sqrt(sum);
    }
  }
  /** Magnitude without analyser smoothing. */
  show(hz) {
    return read(this.live, hz);
  }
};
var read = (values, hz) => {
  const x = (hz - LOW_MIN) / LOW_STEP;
  if (x <= 0) return values[0] * Math.max(0, hz / LOW_MIN);
  if (x >= LOW_COUNT - 1) return values[LOW_COUNT - 1];
  const i = x | 0;
  return values[i] + (values[i + 1] - values[i]) * (x - i);
};

var DrumNet = class extends Net {
  /** One tick; writes the logarithms of the odds that a kick and that a snare has struck. */
  hear(seen, out) {
    const { input, update, forget, fresh } = this;
    const w = this.net, h = this.state;
    for (let i = 0; i < input.length; i++) input[i] = (seen[i]-w.mu[i])/w.sd[i];
    layer(update,w.bz,input,w.Wz,h,w.Uz);
    layer(forget,w.br,input,w.Wr,h,w.Ur);
    for (let j=0;j<h.length;j++) forget[j]=sigmoid(forget[j])*h[j];
    layer(fresh,w.bh,input,w.Wh,forget,w.Uh);
    for (let j=0;j<h.length;j++) h[j]+=(Math.tanh(fresh[j])-h[j])*sigmoid(update[j]);
    const { net, state } = this;
    const count = out.length;
    for (let k = 0; k < count; k += 1) {
      let sum = net.c[k];
      for (let j = 0; j < state.length; j += 1) sum += state[j] * net.V[j * count + k];
      out[k] += sum;
    }
  }
};

class OfflineBands {
  constructor(rate) {
    this.binWidth=rate/1024/2;
    this.low=new LowBand();
    this.low.configure(this.binWidth);
    this.ear=new Ear();
    this.full=new Uint8Array(1024);
    this.linear=new Float32Array(1024);
    this.sharp=new Float32Array(1024);
  }
  read(raw) {
    const {linear,sharp,full,low}=this;
    sharp.set(linear);
    for(let k=0;k<raw.length;k++){
      const x=BYTE_TO_LINEAR[raw[k]];
      full[k]=x>=CLIP_LEVEL*.985?1:0;
      linear[k]=full[k]?CLIP_LEVEL:x;
    }
    low.update(linear,CLIP_LEVEL);
    for(let k=0;k<linear.length;k++){
      if(k<low.bins)linear[k]=low.recovered[k];
      sharp[k]=Math.max(.05*linear[k], (linear[k]-SMOOTHING*sharp[k])/(1-SMOOTHING));
    }
    this.ear.look(TICK,low,sharp,full,this.binWidth);
  }
}
// tools/analyser-sim.js
// An offline AnalyserNode with Folia's settings, per the Web Audio spec: Blackman window (a = 0.16),
// FFT scaled by 1/fftSize, linear smoothing between calls, then -100..-30 dB to 0..255.
// It lets tests and the video renderer feed the mod exactly what the app would, frame by frame.

const FFT_SIZE = 2048;

class AnalyserSim {
  constructor(pcm, sampleRate, { smoothing = 0.6, minDb = -100, maxDb = -30 } = {}) {
    this.pcm = pcm;
    this.sampleRate = sampleRate;
    this.smoothing = smoothing;
    this.minDb = minDb;
    this.maxDb = maxDb;
    const n = FFT_SIZE;
    this.window = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
      this.window[i] = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / n) + 0.08 * Math.cos((4 * Math.PI * i) / n);
    }
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    this.smoothed = new Float64Array(n / 2);
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i += 1) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / n);
    }
    this.reverse = new Uint16Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i += 1) {
      let r = 0;
      for (let b = 0; b < bits; b += 1) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.reverse[i] = r;
    }
  }

  /** The byte spectrum as getByteFrequencyData would give it at \`time\` seconds, volume applied. */
  bytesAt(time, volume = 1) {
    const n = FFT_SIZE;
    const { re, im, pcm, window, reverse, cos, sin, smoothed } = this;
    const end = Math.round(time * this.sampleRate);
    for (let i = 0; i < n; i += 1) {
      const s = end - n + i;
      const j = reverse[i];
      re[j] = s >= 0 && s < pcm.length ? pcm[s] * window[i] * volume : 0;
      im[j] = 0;
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k += 1) {
          const c = cos[k * step];
          const s = sin[k * step];
          const a = start + k;
          const b = a + half;
          const tr = re[b] * c - im[b] * s;
          const ti = re[b] * s + im[b] * c;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
    const out = new Uint8Array(n / 2);
    const scale = 255 / (this.maxDb - this.minDb);
    for (let k = 0; k < n / 2; k += 1) {
      const m = Math.hypot(re[k], im[k]) / n;
      smoothed[k] = this.smoothing * smoothed[k] + (1 - this.smoothing) * m;
      const db = smoothed[k] > 0 ? 20 * Math.log10(smoothed[k]) : -1000;
      out[k] = Math.max(0, Math.min(255, Math.floor((db - this.minDb) * scale)));
    }
    return out;
  }

  reset() {
    this.smoothed.fill(0);
  }
}

// what the listener of whole songs has learned: for each pair, one net that runs forwards and one that runs backwards
var SCORE_WEIGHTS = [
  {
    mu: { scale: 5.92006895e-05, data: "dnTidTB4NXr5eQ11lXJ4dYd1dnXBdiN3/3/Df2V+kHj0cTZxBSD4HecRYgbMBWwFfQUrBmwHOAj4B+gHwQdRByMHXAYGBr8FkAU5Bv4G" },
    sd: { scale: 2.5805013e-05, data: "AH7/f+9++3p2dlN2z3YdcmZwyW6ea7dpzWDMYD9isGOrachpMkEvOo0xBidBJ2AnLSg9KnAugzCnLvMtjSz1KeUoQCfAJeYjqyPgJ0cr" },
    Wz: { scale: 3.22257159e-05, data: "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" },
    Uz: { scale: 4.17225019e-05, data: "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" },
    bz: { scale: 5.8887479e-05, data: "UaQR2lzccrQO1avEWIKrv3/EYsgxxhzcKsgQyNTHhaB117zC0OqkrWDc1dtpvhifgZ1o3jnvGMlAvgGASsv41Q==" },
    Wr: { scale: 4.10746672e-05, data: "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" },
    Ur: { scale: 2.66620051e-05, data: "RDFKEjoEdtajVvEAWSML6yQaRw1LLBwix9Ao38QceUbNI1kA+vTkKqknUzRCJucM1xS677c2nARuAJ/svif+X6UIgwtD6gOak/JzF8725s3lHPUCpQrpHSMKTOEq23kNTBF+LrIUqj2hAqkW5DOc+yfvo+jf7qANsDLn3xnh9v/2xkj0jQZU7rkJnkRIEkHcXQXBIfMA1LjQBTKOEPGdEDP7rwfV1L8XrgvOQJPiCPPMEBby1hq1C7fgzRl6R5H59uQEPVL1HOuaA/P78xbU8Sfxlw8LFTTkhh2fEM7f0xsoGo8QFRUjBKATHN4p/g33aN8jGSogd/hBKcn2vwfp6PnrUt+yDif8fg8h/z8bJvHa9jIO0u4VIyQVjeHY22n++xVJ96H1SeKT9Ub9vO3TIt/AdxVcNr7SKxMv1PEQlyGv74ftZiFY9MHKfc3E4x0G1gdZAXvM6w6sNkni4Ash5o0fj/HC6cW/efbSxrAgE/Jd8a4xFg9uBHoLI+odYRUA5TroBZkMLPg6z/9/TeiUG/PzRAhftxYD3wY5DUgEJyHp8lfNNdnh6DX1YBR98kLymBAq6zfYNx0a/Fbhvd4C6LwUI+4TydjFqB260PUlV62ICNDdl/X+79jTfw25qqjcZOZjJfLqVfBG9LIlV97y8ugDYRHKywrA+dnE1nIHmO+A8WMxa7GF3U/unhyEALHqs+USHrQI6eCyqlkFcOxhNAHc3wnR+GT++/OZCKz39MTBF/wLRQVqEeQQxuc2/4T4ByRB3mTvqRNbUG5CSxgc84oTZSkNADEAAubG5QMGvA2X2/cAj+6zDi7tmveo4iX+agmGxUUFYwOP3IUXh/WQBFAlCPF5PYv0nvg4uabvef+YFJMAEhDXIec/jgoZ9fO/USvs+dcIgCapAjLzRvjONYfzVA9ZHJcHfgOeEJ8DTRP5NYoTweYYLss+m/qX9kIPhzIrLXXzIhLy36nt6+8QCkDbaw/N6NMj+CnVIY3fwgNGCOLunulv+ar8ayGZJvgxs80w4fz5/fba7m4ZbhOT14/3zAvlALsDwfaryYny9gvm7Ok5QhffPeoK0CoBEWA3T/eUTBkzneeE5HX8yRE3MHoLTdIO4awVMvBwnE0Y1d5dE4IDEh5g/Fv4SgY60GzdyuscIEQQFSyP5lcC3uz0CrjcdBDO27EG/BXgGegOxh1l7aQxYwIU1o3uHMtwAaMBHfcy6rry6v8/OBcFzg3/C9fcyvQ4FuwolPCf+ToG9eDA/qEXUcxu+ZUKZKxP0MAHLyqmCwXEbSiEF4Mc5ABQDJvn1zEECaodA+L2D1gVWlMHIEb6qCB1K1IRz9IRErMjbvTxEvIDI/l29EYLmPVwKunqH/st8m4lzQouIwoLBdmQAq4GCM9gBwH8otlEGXc/RBbBIsj6ywOfB6fMxaES/q7m7lJRBbgAwdKRFP4ZSDVDB+G/+PwNL1fsJuB//qYAmBQM2OobXSgIG8gb2TUf73AS3/h6Kl0Pb/A47fXizWCl52U+Bv3w5GcaPxqb1vYtqxsK9eeuMxnJ8VDwhR5W+Jv1BBT/8M8HFvajAlD04xPb+RzhHBC/ISb36uXH+54E7A+Z6dvfceYNCpILaeuT4OXnHdlz9PX9yeXIy9g34af36n/LIR3hMhLY0gyI0Trcvb+o6YvdjNhyPjMKtcJWQcb2FvGdBwGnjNxdxV/qodntEoztLvz+Xwn6wiLMFbMbgCl8LdIBUypz9VwFQwyYFDbmggSNDJoB1QedBgn+tUNy374auylZ8P7/2ABXOTL6j9dDKAb6Gcth/LThSRgz4hkNNBJGGikjqB8YErMAW9rz4VIarzHeHQIHrxj07Z3+qvAB9K/7vD7h+C7xKdis92kzOgAYCm38+RiSHMQMUSsjD/gQKR0sEu8BCw26JQooLfzQ6KUVrfy1C7n/cRkxIlIK0PQw69oCOQAYPxlHBy1ZMewIHfb+6JMjdvy9DC32cCP5M1X0EO8p2u4BYE0SJx3rsxrYEWzk1hFsTjb4WeY6GAzr1g9RMHgHnvpkesgDpC60GqkNfBCQB1oQcwI7+o//wfQoDFzereDyDCjds+cbvnwaOxJLD0n3JjjYAkIHPBFE91YoZfNx3A4agRXQ7eQL7fTBB7MGGiYO+rEADM4V7K7tdRz6/r8eBAqQ61vnauB/8r0FMdBM/mghA+Z+ERLb4MhiBpDoEBsv+b4y8eOFDQ4aocVrCVENOfduFLT8H0GFNek12lJl8RBe0xdMGY3lSPJxOOUOTOkfrzk3Pkc78D0T3AlkOooKGge1pOw/gBVV8QsSSPS/98EHZeXO/NwKWQoz2i/sFvsd3yUApvXn7NDtG+FjzL8C1PUqBTz1sR0HwlC5lQJcBDX7jPB4zMghxANi8mABqiodYaDuevea7kUyk/qe3qfnXtjF4qYHW7pLAc3/whqy6Rvurxf3Iy39Qwt0BLAM7PX/JMjRoBZD+OIcdvsHFvbO1doxF0K/ru8/1RT60u27Etn0O/4314fXH+d6GY7wxjlNDroGYw20MwwCBOsLHvAs4dZBGu0laAnl8CXlJsNc7LgYEexxIQk17vKaEEQgbCZBEHD5tScu9NG0khW+EnDRzupN61ffOxMwtrjs6gt7BMXqwewSC6opGxiYwzr3t+J/7tz/MRBuA1POGQJM6YXQFQTO4GsIYLWm9XwrSexs8i77qAbb+TAQm96/zTP8Pw8NIwfOQQE=" },
    br: { scale: 4.36597775e-05, data: "ZniVZaxBlVoXYelqCWLCZPlYBG9bXD5wj0RmZKZb/3/xZSJeh2H+d2tkfFawZBlojFSOWW9WyFeOS6Zho1Fbaw==" },
    Wh: { scale: 2.95782524e-05, data: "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" },
    Uh: { scale: 2.5870897e-05, data: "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" },
    bh: { scale: 9.22424125e-06, data: "bhqVJ+bgw/Gr2da839oSAWIlVEt5x78kXSBZRsIc+F2BFoAGGVpJB2QbaP1sBgAgLB4BgNBwQeLAJ3MRBuvZcQ==" },
    V: { scale: 2.42843206e-05, data: "DzPKCEIMAY8YQCkaGi4iyP9/symU0ijwXLKZOsngntT1sEK1xS/s/8JlZ8enbYX2r0vrGvET2ooXtLWkcAwL4lwp8TheblAGaqUQqXPyCwjIGW5KR1Q9w/8eljOmAyJM3Cw0T+f0H/fD3T8eX8Jp3gv3FhMPS9MMsa1L8g/b+yk=" },
    c: { scale: 6.04725038e-05, data: "C4EBgA==" },
  },
  {
    mu: { scale: 5.92006895e-05, data: "dnTidTB4NXr5eQ11lXJ4dYd1dnXBdiN3/3/Df2V+kHj0cTZxBSD4HecRYgbMBWwFfQUrBmwHOAj4B+gHwQdRByMHXAYGBr8FkAU5Bv4G" },
    sd: { scale: 2.5805013e-05, data: "AH7/f+9++3p2dlN2z3YdcmZwyW6ea7dpzWDMYD9isGOrachpMkEvOo0xBidBJ2AnLSg9KnAugzCnLvMtjSz1KeUoQCfAJeYjqyPgJ0cr" },
    Wz: { scale: 3.28546616e-05, data: "EO1eESwaUO2r7vL9tgjN01vXVwMkCsIPmtTi+7j/adHk/g37/uYR95D8Gg675VPlwfK8+A8MbPv5AVXQkwoBAYr9vfNpDSMUIvcB917x3/iJ6o0zJgrE7ln1yec9CdjpefJP9Hnt2QTC36wI6vnGCzrrbPv3E+P8fQXw1a0XHh2T8yAO1/e196sDLftl5XrdAuk3P2/tmDTu7PX9yPfX0voB2PuY8VAKNQpUA6L6nPdyCB73fu+ZBBfzhPkt2J7rYQmBBljyIvG87YP+o+LBAMIA0DNQCfEWWwtSETzvhs168RryA/429+7XRPRUFnP0EBOD+hIBCAND/asKD/Dz8/AEXfYi77oEqf3G8JoG6BYXGBUwdgF3L/7wlAQOAez7+OOSBfoKbRDa9vHqBepCF77tRRSR71cIX/9nGK74/hR9D+v+4dDQJavz4Q1iDG74IzxDB0P9mhqMEgEAiQTF3Zj+3wDrD2P1rhEE9ywEBQMr0YYCb+6ECWgBhyF+ERUBuhZVARXmMz4uHDgHN+/zzocz4wfw66r8jBJM9sTz6qthOZf0CRTFzr/yUPj4+prxRPEcEwv2YwgNAuPy0v4cCS71S/zZBNQH0iYzBRL+HfxhACsmMtx+DMMIYQFMFmHUuzVs7A785vyQFCsnZvzgErPk8RDF/VEXHwO40Oby7iH7BrfbgPMBGyz+/RXJ6tsYmiJK+Pi3T/bGC1r/zP7p21YoJwzw5RQYJAPgBSInfAYv193fjQEPFfwEhQ/a38fvXfmb8mXwxjewBV8CgAluEuQR/t3k0v74Ffna/0UUhAF29qoAEgdxEIUGqPgw/dwWR953x8UXvg7mAswIYwpuIojobf9d/CEdU/onAbQTavdS/1IKPu5UDT3zMvBfB2LiodRyBg/83xg4DDAGA96G/KfxjhPOBkzw1QVS68IkUBkV6ibvX+V+F6AaFP/bEFbachGD/KLzkA47CAYE9BCI0yr24g3vLUX/hhdJ2bDzpOuo+FAdG/ra3OD7QvqnByoAlxJEIIvjz+GA/1v49+TN8pDxqAha5E7riu83Bx/7XNNsGqgNlw7MEOEf+ukRzfvuxP1DHAwQiBVfGbG/cRWXEUX+/wpjAtA9rSwM8TgLmfgh6IkHY9za8ub77iw3GfnVlgRgOFbzmBcvD74GzNVL6i4SnwcKA8P+IxUQ5eEgPRBbCAz1p/IQDbsalPd/2SQAYN9VDm3PqPbK1ydZ9ERw5GPocQPp6iIOyg5G/CjzeRUsBP4E+NjyAu0bpNBAJR3+Lf2g9pn5xeleNHv9OvCsAD8FUvPBAffhS+6R4rbKy/F55PWx0eY/AXYTlkDuGFv3axH4CKLBn+vf7qrdEjl43+L9KNLm9MD29x3q+CASQRXsJ/TtXyOfCIX/AYAq9s/ydvcPizccw+QR7L4y9jy99lcTm/iyFJfzSBJ68qUpYA7jA54bbf6x9HMuYu/w4NMA3ArQAGbsBfwTIdzR32HMAqsBBr7K8XP/0fcmKyQqktSr9uoFVw1+GlX4GQTf//8Kp/gpAcDaSvfB5HcAgfsz5OXiWPCJ/sfyadm/HQUbffrK+z0i5BoW+jYAQAJB8IsC7t2Q/YT2EgST/mD6FgRG/RT1D/a08RPrqhPgB2QQzAcSAtbbkTzS/zHwkfQCBoMhbM9o+0sOdPIHEc/0EABN+DH2HRUWDVQFAwGiHuELtvYS8O36Ux+sANb1wvdq7DDwJQjH5PzpiukAC4gG3+6HAmgW8hk2BzLcswtqBUnuaSbbAF/x6ufh8tQNeO3FCsL1OBRY/iTzPuVg+Jn6lwbDEwTwouqXFDckDgw296rseRgc92gNWd+/+ucEw+8gA5IEmu3NDvP6nPVJAmv7DAE78c31B/RY/Tn3FwQw9wUE3hfzDMfgvwFCVLXvGfteCSwYzANc8LHwhQs0AHcIB+be76/lthKI/0EMk/g6+An87gA2+YkDivvI82r81+aQAc0XtCKhEAMEcRZs6vLy5feb7QkEmvnTITQSreuD8ycA4vpm9ejqCQH4+r/yE/VFEs8auv3H3iTkUe1tFQcgugdhCOIPpgML+SMOSwktBrnvWRLwBgr6YvIqFfr7lAUg/3Dz0uN3DhEABQFIEU0CwgOU87D9/Pw27uEbuPHKMX7zE/9pIGkhRwH54hQBNvriC3/j6OcLFWYIeO7///nl5wThE6HSPPrECtn+UAVbBUEMZAtm6RYYLvOfOdP/lyPe+bb0TgvjLsDd/v2xDycKA/ii1kcKSwC2Fx3uUzvKEssRReryBbA0X/o6CBD8rem39Gb4+Q1wCuj+WCta7GYIUeZI7KbtvStm8tXUfQ6m/on0D7X1JIH1jfd07Poey/2rINIQQApCA0cF+BVq/wLaPfxDAaEkOwKh8VodSwvkCbf7/wzu7RwX7PbM5t0BHweQ6dIGbeRpAeHkqCoSEKgUfOZ56f7pt9fv7W/zZgpH3+4cUg3uMzoQcus8BwIeSw6/+aIWfeel/UzmheZrDAgGEAwFAlLOpgRh8Y03QyCa9d/GgwuhAmz0ZuvMA4cExAHxEpoO1SctDXHxKhoFKX/zgAIj/nUDTeu5CqYSyfWK89kHm+9gzUj19PrSJqce5vYw3iX1tvv58VD2/+1w8pjxJg53AaUOs/ZW9H76aBBL5gXR3rSPIzYKkBlB96PpoPAcBpTk0Nbi/0cZLwHSMCvw3e5AAgH0lRo8F0n6rAdF8q8FK/ZlCLMfVd+E1PEG4+5g7ZayxP5I/owqAf+p9T0CBf8W5nkD5AYnC6z9Whj24iTqB/QfFfgtTwp1BQP+XOFtAVfvAAyLD8/9tcqmBOjiq/er8IgJDeueJd/y6PXMBmb/4O6n9W8TiPtH+h/2qveY7HTv9fl6+L8Jqh1UBYr3GuRb+8sudSO9767Q1ABI2FS5Uy7mAgv0TQb4/3/3gfoTBk37HBBI/PkICg1UBcIAqAYs5YoDAyomBocOGgsD95cPGf5xPPcRkfK06NIVswIduM/qFu0YAUbc9wFqBFsTQAhtCv3xqaIe+J3qgen/1L/jSt/J/QIIiujgCAYKOQVR+6bnmCBUC67Ynu5fIE8K+yNj+I7aXvf46G0X4dZsJjnlIRUi+lDBnRlaAggBRQ568QwFyeu17icBJqKWDJMExPDg9aA7JxN31vEJXP2gEQADKt6l8IYHP77G7MwBIiimAKH9i+6BwhwGiwaV8hLu8Ctq/YH00BUdOxeFRxTr/oAQPBtXIYEXN8eo6IrxvRKP2yvqPe62+u3Twf/BCF77zgno5PDjcdve8gkIi//szcDaSe/zCrgXMQL00XMVI/CMCjP1" },
    Uz: { scale: 4.02518041e-05, data: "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" },
    bz: { scale: 6.1585592e-05, data: "Dtv6mqzLkvgs36LfOr5Q1qTWFOOknF/A29oI0DzQNrHouxTGb+8w6Wij9e/Y2mID48Gs4wGAX8mdsbfORZ7w3g==" },
    Wr: { scale: 3.8083659e-05, data: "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" },
    Ur: { scale: 2.63510412e-05, data: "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" },
    br: { scale: 4.06690421e-05, data: "vHF6cUlarGAwYBo6YFS/Wr9iHm72aT9WNWHWWDtyU1bDXFlRW3xraGhlh001dv9/wFFDdJJSEFHwaVNL8WbUcA==" },
    Wh: { scale: 3.04489619e-05, data: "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" },
    Uh: { scale: 2.74205505e-05, data: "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" },
    bh: { scale: 9.47754326e-06, data: "1L5SKWMp/39huQKdggY+sVHOAVkW9OimUUNKJnzUGuhr4r0iwyyQFhDlYja9Ua35QAy7xblXhqlBJnTnODzAGA==" },
    V: { scale: 3.46291835e-05, data: "mvhUIzD37TiaG7DncZyLAmwrYD0JU40Mi+1bwag/y++tdhzY4Ct9ExDt/77V1Zf3ZsTfws/QIdXnyqRYH1HoCvVaPvtP1pg+KMfE19rQPO1uMQELGum1pspFIKru0CS3kafn+sbJzdglJ+vqCT7iulfKj/v/f4DmmAylE6kZyL4=" },
    c: { scale: 6.04725002e-05, data: "C4EBgA==" },
  },
  {
    mu: { scale: 5.92006895e-05, data: "dnTidTB4NXr5eQ11lXJ4dYd1dnXBdiN3/3/Df2V+kHj0cTZxBSD4HecRYgbMBWwFfQUrBmwHOAj4B+gHwQdRByMHXAYGBr8FkAU5Bv4G" },
    sd: { scale: 2.5805013e-05, data: "AH7/f+9++3p2dlN2z3YdcmZwyW6ea7dpzWDMYD9isGOrachpMkEvOo0xBidBJ2AnLSg9KnAugzCnLvMtjSz1KeUoQCfAJeYjqyPgJ0cr" },
    Wz: { scale: 3.24112948e-05, data: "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" },
    Uz: { scale: 4.02846124e-05, data: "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" },
    bz: { scale: 6.46027981e-05, data: "Cedeymi+sdoWxjP2Qs4X5QzJNL7JrkK85r1o0HGwybTFxYOER7/P2n/nsskoxVzg1akwxwGA9dum5oDPPbo0rA==" },
    Wr: { scale: 3.59932817e-05, data: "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" },
    Ur: { scale: 2.55581977e-05, data: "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" },
    br: { scale: 4.18844515e-05, data: "1Whobj9jHW//f0Z12md3VlpnLF0bcZpfGnEFU55i42NtXCdiiUrxYVNMfFWvVJx7vlutXeFa3lWzWiphN1hUeg==" },
    Wh: { scale: 3.33416817e-05, data: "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" },
    Uh: { scale: 2.63908164e-05, data: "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" },
    bh: { scale: 1.22804232e-05, data: "fStpDtXVP8In33FbxRvIwhcj3b7E3jLW/eA+R0vrELwF+2cdtPJ7+mQrgvaaHprH7zQ76eULHPznIsEMDbQBgA==" },
    V: { scale: 2.47114378e-05, data: "/McWQDX1tZ+yEXzQtQLuXjTm6+4BgGXVC8BCHAgnrvoSQhLNCCcT3Ssp1vbUqgD8/RXGjMSvXOH9t2frEAyb79vwOOBnXAP9prEn0JjbdKUEuPvc/2+QMHNbnee/7HzagTf6+m7u+LxOG/STsFJPINYvhsQcQ0I9y/8/VKTv9BM=" },
    c: { scale: 6.09222081e-05, data: "hYQBgA==" },
  },
  {
    mu: { scale: 5.92006895e-05, data: "dnTidTB4NXr5eQ11lXJ4dYd1dnXBdiN3/3/Df2V+kHj0cTZxBSD4HecRYgbMBWwFfQUrBmwHOAj4B+gHwQdRByMHXAYGBr8FkAU5Bv4G" },
    sd: { scale: 2.5805013e-05, data: "AH7/f+9++3p2dlN2z3YdcmZwyW6ea7dpzWDMYD9isGOrachpMkEvOo0xBidBJ2AnLSg9KnAugzCnLvMtjSz1KeUoQCfAJeYjqyPgJ0cr" },
    Wz: { scale: 3.1485954e-05, data: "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" },
    Uz: { scale: 3.44796289e-05, data: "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" },
    bz: { scale: 6.80541885e-05, data: "j+co3tikCZvVywG7ItBGBVfQKNGE0SzKAYDf01PbqdHt7brrTOR7uIKvYtNBx2TlF9Pm3Enk1N/+6NvMosD5vQ==" },
    Wr: { scale: 4.17608656e-05, data: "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" },
    Ur: { scale: 3.02898228e-05, data: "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" },
    br: { scale: 4.478792e-05, data: "+Vp7YFpiKVz2VTVcxk02ftdSfklqScRVX2v/fxhY5GO+X75aNFI6VAJqvFcANeI6g0wjRToqWWIeUwxBMnReYg==" },
    Wh: { scale: 1.96527175e-05, data: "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" },
    Uh: { scale: 2.56547981e-05, data: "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" },
    bh: { scale: 1.91443836e-05, data: "VBjSBcrxXdkNCx0Z60f6OcYCzhFKAyfNfQTAA5bvkOYM1cn/gfN4zagGW/ZIAO7fZvKkEc3p4jk5igGAcvwI7w==" },
    V: { scale: 3.44063724e-05, data: "TkIfTD3mBr3M6R78lOPdIus91PCZ0LQS7JVlAHD5KgfXonzl0uR5quG/5eRRPQLOUEFI8qQs0Ccd0/9/y+9c0Tp5VuK4Kn0Gel83Cc/MWvWJPFMbpvi4toi64hGNN2vcnBOorEMOXLeAF1Cue0zYNvVpaQIKWOEHyRaU34mVzRw=" },
    c: { scale: 6.09221972e-05, data: "hYQBgA==" },
  },
];
var SCORE_NEED = [0.65, 0.6];
// ---------------------------------------------------------------- the whole song at once
// Hears a finished recording: the same spectrum the live listener gets, sixty times a second, judged by nets
// that also know what comes afterwards. Then every hit is put where the sound itself starts.
var LOOK = 90;
var CHUNK = 240;
var scorerNets;
/** Runs one direction of a net over rows[from..to), first to last or last to first, adding to \`out\`. */
var runNet = (net, rows, from, to, step, out, keep, at) => {
  for (let i = from; i !== to; i += step) {
    const odds = [0, 0];
    net.hear(rows[i], odds);
    if (i < keep) {
      out[(i - at) * 2] += odds[0];
      out[(i - at) * 2 + 1] += odds[1];
    }
  }
};
var Scorer = class {
  constructor(pcm, rate, sense) {
    this.pcm = pcm;
    this.rate = rate;
    this.engine = new OfflineBands(rate);
    this.fft = new AnalyserSim(pcm, rate);
    this.rows = [];
    this.engine.ear.capture = row => this.rows.push(row.slice());
    scorerNets ??= SCORE_WEIGHTS.map((net) => Object.fromEntries(Object.entries(net).map(([name, packed]) => [name, unpack(packed)])));
    this.nets = scorerNets.map((net) => new DrumNet(net));
    const shift = 2.8 ** -Math.log2(clamp(sense, 0.5, 2));
    this.need = SCORE_NEED.map((p) => p / (1 - p) * shift).map((o) => o / (1 + o));
    this.marks = [[], []]; this.shadow=[]; this.rearmed=true;
    this.armed = [true, true];
    this.crest = [0, 0];
    this.open = [];
  }
  listen(from, to) {
    for (let i = from; i < to; i += 1) {
      this.engine.read(this.fft.bytesAt(i / 60));
    }
  }
  /** Judges rows [from, to), having heard up to \`end\`. Rows count from the first one listened to. */
  judge(from, to, end) {
    const { rows, nets } = this;
    const out = new Float32Array((to - from) * 2);
    for (let n = 0; n < nets.length; n += 2) {
      runNet(nets[n], rows, from, to, 1, out, to, from);
      nets[n + 1].state.fill(0);
      runNet(nets[n + 1], rows, end - 1, from - 1, -1, out, to, from);
    }
    for (let i = from; i < to; i += 1) {
      for (let k = 0; k < 2; k += 1) {
        const p = sigmoid(out[(i - from) * 2 + k] / (nets.length / 2));
        const need = this.need[k];
        if(k===1){
          if(this.rearmed && p>need*.45){
            this.rearmed=false;
            this.shadow.push({time:(i+this.first)/60,p,kind:k,weak:true});
          } else if(!this.rearmed){
            const mark=this.shadow.at(-1);
            if(mark && (i+this.first)/60-mark.time<.05) mark.p=Math.max(mark.p,p);
            if(p<need*.25)this.rearmed=true;
          }
        }
        if (this.armed[k]) {
          if (p > need) {
            this.armed[k] = false;
            this.crest[k] = p;
            this.marks[k].push(this.open[k] = { time: (i + this.first) / 60, p, kind: k });
          }
        } else {
          this.crest[k] = Math.max(this.crest[k], p);
          if (this.open[k].time > (i + this.first) / 60 - 0.05) this.open[k].p = this.crest[k];
          if (p < Math.max(need * 0.6, this.crest[k] * 0.45)) this.armed[k] = true;
        }
      }
    }
  }
  /** Loudness of a band in steps of 2 ms, from \`start\` on. */
  levels(start, count, hop, low, high) {
    const { pcm, rate } = this;
    const a = 1 - Math.exp(-2 * Math.PI * low / rate);
    const b = 1 - Math.exp(-2 * Math.PI * high / rate);
    let [l1, l2, h1, h2] = [0, 0, 0, 0];
    const out = [];
    let sum = 0;
    // A little run-up for the filters.
    for (let i = start - 1200, end = start + count * hop; i < end; i += 1) {
      const x = pcm[i] ?? 0;
      l1 += a * (x - l1);
      l2 += a * (l1 - l2);
      h1 += b * (x - h1);
      h2 += b * (h1 - h2);
      const y = (high ? h2 : x) - (low ? l2 : 0);
      if (i < start) continue;
      sum += y * y;
      if ((i - start) % hop === hop - 1) {
        out.push(Math.sqrt(sum / hop));
        sum = 0;
      }
    }
    return out;
  }
  /** The steepest rise near \`goal\` (a step), and how much of the band's full height it is. */
  steepest(level, goal, width) {
    let best = 0;
    let at = -1;
    let share = 0;
    const top = Math.max(...level, 1e-6);
    for (let j = 2; j < level.length - 2; j += 1) {
      const rise = (level[j] + level[j + 1] + level[j + 2]) / 3 - (level[j - 1] + level[j - 2]) / 2;
      const weighed = rise * Math.exp(-(((j - goal) / width) ** 2));
      if (weighed > best) {
        best = weighed;
        at = j;
        share = rise / top;
      }
    }
    return { at, share, top };
  }
  /** Where the hit starts in the recording: the steepest rise of the part of the sound that makes this drum. */
  place(mark) {
    const { rate } = this;
    const hop = Math.round(rate * 0.002);
    const back = mark.kind ? 0.12 : 0.062;
    const start = Math.round(rate * (mark.time - back));
    const count = Math.round((back + 0.01) * rate / hop);
    const goal = (back - 0.026) * rate / hop;
    const time = (j) => Math.max(0, (start + j * hop) / rate);
    if (!mark.kind) {
      // The click of a kick helps to find its start, but a hat beside it must not pull it over.
      const deep = this.levels(start, count, hop, 0, 190);
      const click = this.levels(start, count, hop, 1200, 5000);
      const { at } = this.steepest(deep.map((v, j) => v + 0.25 * click[j]), goal, 11);
      return at < 0 ? Math.max(0, mark.time - 0.026) : time(at);
    }
    const noise = this.steepest(this.levels(start, count, hop, 900, 0), goal, 11);
    const body = this.steepest(this.levels(start, count, hop, 150, 520), goal - 14, 26);
    const late = noise.at < 0 ? goal : noise.at;
    // Many electronic snares swell: the skin is struck first and the noise opens after it. The skin is the beat.
    if (body.at >= 0 && body.at < late && late - body.at < 42 && body.share > 0.3 && noise.share < 0.3 && body.top > 0.75 * noise.top) return time(body.at);
    return time(late);
  }
  /** How hard it is, 0..1, against the hits around it. */
  weigh(at) {
    const { pcm, rate } = this;
    let sum = 0;
    const from = Math.round(at * rate);
    const n = Math.round(0.045 * rate);
    for (let i = from; i < from + n; i += 1) sum += (pcm[i] ?? 0) ** 2;
    return Math.sqrt(sum / n);
  }
  /** Turns the marks before \`until\` into events: absolute milliseconds, 4 bits of force, 5 of confidence, 2 of kind. */

  // Inspect the original waveform before accepting an ambiguous event.
  // First-difference energy rejects top-only noise. A near-periodic low
  // tone with no click or pitch fall is a note, even on a regular grid.
  evidence(at, kind) {
    const x=this.pcm, r=this.rate, a=Math.max(1,Math.round((at-.003)*r));
    const b=Math.min(x.length,a+Math.round(.036*r));
    let sum=0,diff=0,pre=0;
    for(let i=a;i<b;i++){
      sum+=x[i]*x[i];
      diff+=(x[i]-x[i-1])**2;
      const before=x[i-Math.round(.041*r)]||0;
      pre+=before*before;
    }
    if(sum<1e-9) return null;
    const bright=diff/sum;
    if(kind && bright>2.35) return null;
    if(!kind && bright<.0015){
      const end=Math.min(x.length,a+Math.round(.096*r));
      let last=0,lo=Infinity,hi=0,n=0,firstPeriod=0,lastPeriod=0;
      for(let i=a+Math.round(.005*r);i<end;i++){
        if((x[i-1]<0)===(x[i]<0))continue;
        if(last){lastPeriod=i-last; firstPeriod ||=lastPeriod;lo=Math.min(lo,i-last);hi=Math.max(hi,i-last);n++;}
        last=i;
      }
      if(n>=3 && lo>r/360 && (hi<lo*1.075 || (lastPeriod<=firstPeriod && hi<lo*1.28))) return null;
    }
    return {bright, rise:sum/(pre+1e-9)};
  }
  attackRatio(at,low,high) {
    const hop=Math.round(this.rate*.002);
    const levels=this.levels(Math.round(at*this.rate)-20*hop,38,hop,low,high);
    let before=1e-10,after=1e-10;
    for(let j=0;j<16;j++){
      before+=levels[1+j]**2;
      after+=levels[20+j]**2;
    }
    return after/before;
  }
  supported(mark,at,ev) {
    // A kick raises something. Where every band is sinking, a bass note has just been let go.
    if (!mark.kind && mark.p<.98 && ev.rise<.5 && this.attackRatio(at,0,150)<.5 && this.attackRatio(at,140,520)<.5 && this.attackRatio(at,1400,0)<2) return false;
    if (mark.weak || mark.p>=.84 || !mark.kind && mark.p>=.65) return true;
    // Reject a treble splash with no new snare body over sustained bass.
    // Strong layer changes keep their own timing, including syncopation.
    const body=this.attackRatio(at,140,520);
    if (mark.kind) {
      if(body>=1.55) return true;
      const noise=this.attackRatio(at,1400,0);
      if(noise>4 && body<1.38 && mark.p<.8 && this.attackRatio(at,0,150)<1.32 && ev.rise<2.2) return false;
      return noise>=1.65 || ev.rise>=1.45;
    }
    return ev.rise>=1 || body>=1.25 || this.attackRatio(at,0,150)>=1.25;
  }
  collect(until) {
    const found = [];
    const normal=this.marks[1];
    const weak=this.shadow.filter(m=>m.p<this.need[1] && !normal.some(h=>Math.abs(h.time-m.time)<.05));
    this.shadow=[];
    this.marks[1]=normal.concat(weak).sort((a,b)=>a.time-b.time);
    for (let k = 0; k < 2; k += 1) {
      const rest = [];
      for (const mark of this.marks[k]) {
        if (mark.time >= until + 0.12) {
          rest.push(mark);
          continue;
        }
        const at = this.place(mark);
        if(at>=until){rest.push(mark);continue;}
        const ev=this.evidence(at,k);
        if(!ev || !this.supported(mark,at,ev)) continue;
        const hit={at,p:mark.p,kinds:1<<k};
        if(k){
          const gap=at-(this.prevShell??-10);
          const aligned=this.shellGap && Math.abs(gap-this.shellGap)<Math.min(.025,.22*this.shellGap);
          const stroke=ev.bright>.035 && ev.bright<1.94 && ev.rise>2.3;
          const strong=mark.p>=this.need[k];
          if(!strong && !(stroke && aligned && gap>.055 && gap<.205 && at-this.anchor<.86)) continue;
          if(strong) this.anchor=at;
          if(stroke){
            this.shellGap=gap>.055 && gap<.205 ? gap : 0;
            this.prevShell=at;
          }
        }
        found.push(hit);
      }
      this.marks[k] = rest;
    }
    found.sort((a, b) => a.at - b.at);
    const out = [];
    for (const hit of found) {
      if (hit.at < this.start) continue;
      const last = this.last;
      // Kick and snare together are one event of both kinds. The same drum needs time to be struck again.
      if (last && hit.at - last.at < (last.kinds === hit.kinds ? 0.036 : 0.03)) {
        if (out.at(-1) === last) {
          last.kinds |= hit.kinds;
          last.p = Math.max(last.p, hit.p);
        }
        continue;
      }
      out.push(this.last = hit);
    }
    const events = new Uint32Array(out.length);
    out.forEach((hit, i) => {
      const loud = this.weigh(hit.at);
      this.high = Math.max(loud, (this.high ?? 0) * Math.exp(-(hit.at - (this.heard ?? 0)) / 6));
      this.heard = hit.at;
      const force = clamp(loud / (this.high || 1));
      events[i] = Math.round(hit.at * 1000) * 2048 + Math.round(15 * force) * 128 + Math.round(31 * hit.p) * 4 + hit.kinds;
    });
    return events;
  }
  async run(start, end, near, send) {
    this.start = start;
    this.first = Math.max(0, Math.floor((start - 2) * 60));
    const stop = Math.ceil((end + 0.1) * 60);
    let judged = 0;
    let sent = start;
    let heard = this.first;
    while (heard < stop) {
      const next = Math.min(stop, heard + CHUNK);
      this.listen(heard, next);
      heard = next;
      if(yieldDue()) await breathe();
      const last = heard === stop;
      const to = last ? this.rows.length : Math.max(judged, this.rows.length - LOOK);
      if (to > judged) this.judge(judged, to, this.rows.length);
      judged = to;
      const until = last ? end : (to + this.first) / 60 - 0.12;
      if (!near && until > sent || last) {
        send({ from: sent, to: until, near, done: !near && last, events: this.collect(until + (last ? 1 : 0)) });
        sent = until;
      }
    }
  }
};
async function analyse(pcm, rate, sense, position, send) {
  const length = pcm.length / rate;
  if (position > 4 && position < length) await new Scorer(pcm, rate, sense).run(Math.max(0, position - 0.35), Math.min(length, position + 12), true, send);
  await new Scorer(pcm, rate, sense).run(0, length, false, send);
}
let delay=0, tick=0;
const yieldDue=()=>delay && performance.now()-tick>=12;
const breathe=async()=>{await new Promise(r=>setTimeout(r,delay));tick=performance.now()};
function foldStereo(l,r) {
  // Use both channels, including hard-panned drums. Preserve the louder
  // channel in anti-phase sections where a mono sum would erase the attack.
  if(r){
    for (let i=0;i<l.length;i+=2048) {
      let a=0,b=0,c=0;
      const end=Math.min(l.length,i+2048);
      for (let j=i;j<end;j++) {a+=l[j]*l[j];b+=r[j]*r[j];c+=l[j]*r[j];}
      const side=c < -.55*Math.sqrt(a*b) || Math.min(a,b)<.01*Math.max(a,b);
      for (let j=i;j<end;j++) l[j]=side ? a>b?l[j]:r[j] : (l[j]+r[j])*.5;
    }
  }
}
self.onmessage=async({data})=>{
  foldStereo(data.pcm,data.right);
  data.right=null;
  await analyse(data.pcm,data.rate,data.sense,data.position,m=>self.postMessage(m,[m.events.buffer]));
};

`;
// Keep only timing data in a private IndexedDB store, not audio or file paths.
var SCORE_LIMIT = 512;
var scoreDB = async (action,key,record) => {
  const db = await new Promise((resolve,reject)=>{
    const req = indexedDB.open("shardlight.beats",1);
    req.onupgradeneeded=()=>req.result.createObjectStore("maps").createIndex("saved","saved");
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(new Error("Cache unavailable"));
  });
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction("maps",action==="get"||action==="count"?"readonly":"readwrite");
      const store=tx.objectStore("maps");
      let result;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(tx.error);
      if (action==="put") {
        store.put(record,key);
        const count=store.count();
        count.onsuccess=()=>{
          let excess=count.result-SCORE_LIMIT;
          if (excess>0) {
            const req=store.index("saved").openKeyCursor();
            req.onsuccess=()=>{
              const cursor=req.result;
              if (cursor && excess-- > 0) {store.delete(cursor.primaryKey);cursor.continue();}
            };
          }
        };
      } else {
        const req=action==="get"?store.get(key):action==="count"?store.count():store.clear();
        req.onsuccess=()=>{result=req.result;};
      }
    });
  } finally { db.close(); }
};
// FLAC cover art and Vorbis comments can be rewritten by the player. Match
// encoded frames, independent of those blocks and optional leading ID3 tags.
var musicPayload = bytes => {
  const u=new Uint8Array(bytes);
  let i=0;
  for (let tags=0;tags<8 && i+10<u.length && u[i]===73 && u[i+1]===68 && u[i+2]===51;tags++) {
    let n=0;
    for (let j=i+6;j<i+10;j++) {
      if (u[j]>127) return u;
      n=n*128+u[j];
    }
    i+=10+n;
  }
  if (u[i]!==102 || u[i+1]!==76 || u[i+2]!==97 || u[i+3]!==67 || (u[i+4]&127)!==0) return u;
  i+=4;
  for (let blocks=0;blocks<512 && i+4<u.length;blocks++) {
    const last=u[i]&128;
    i+=4+u[i+1]*65536+u[i+2]*256+u[i+3];
    if (last) return u[i]===255 && (u[i+1]&254)===248 ? u.subarray(i) : u;
  }
  return u;
};
/** The name a sound file is kept under. Taken in a worker: the bytes go there and come back without being copied. */
var scoreName = (bytes,job) => new Promise((resolve,reject)=>{
  const src=URL.createObjectURL(new Blob([`
var musicPayload=${musicPayload};
self.onmessage=async ({data})=>{
  let key=null;
  try {
    key=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",musicPayload(data))),n=>n.toString(16).padStart(2,"0")).join("");
  } catch {}
  self.postMessage({key,bytes:data},[data]);
};`],{type:"text/javascript"}));
  const worker=new Worker(src);
  URL.revokeObjectURL(src);
  job.cancelHash=()=>{worker.terminate();reject(Error("Superseded"));};
  worker.onmessage=({data})=>{ job.cancelHash=null; worker.terminate(); resolve(data); };
  worker.onerror=()=>{ worker.terminate(); reject(new Error("Cannot name the file")); };
  worker.postMessage(bytes,[bytes]);
});
// ---------------------------------------------------------------- the drums of a finished recording, by the song's own clock
var KICK = 1;
/**
 * Every hit with its true time. How the picture stands at a moment follows from the song's time alone: a dropped
 * frame, a seek or another speed cannot lose a hit, and none waits for the one before it to be over.
 */
// Read only: what it shows never goes back into the drums.
var RhythmDisplay = class {
  constructor() {
    this.label = "– BPM   ·   –/–";
    this.at = -1;
  }
  update(d, now) {
    if (!d.pace && d.hit) for (const hit of d.struck) d.pulse.strike(now - hit.age);
    const half = Math.floor(now * 2);
    if (this.at === half && this.source === d.pace) return this.label;
    this.at = half;
    this.source = d.pace;
    let bpm = 0, meter = 0;
    if (d.pace) {
      const t = clamp(Math.floor(now), 0, d.pace.length / 2 - 1);
      bpm = d.pace[2 * t] || 0;
      meter = d.pace[2 * t + 1] || 0;
    } else {
      const live = d.pulse.read(now);
      if (live) ({ bpm, meter } = live);
    }
    // A reading just past the half does not flicker between two numbers.
    if (bpm && !(Math.abs(bpm - this.bpm) < 0.7)) this.bpm = Math.round(bpm);
    this.label = bpm ? "~" + this.bpm + " BPM   ·   " + (meter ? meter + "/4?" : "–/–") : "– BPM   ·   –/–";
    return this.label;
  }
};

var Track = class {
  constructor(events) {
    this.at = [];
    this.kinds = [];
    this.size = [];
    this.sure = [];
    this.row = [];
    if (events) this.add(events);
  }
  /** Events as the scorer packs them: milliseconds, 4 bits of force, 5 of confidence, 2 of kind. */
  add(events) {
    for (const e of events) {
      const at = Math.floor(e / 2048) / 1000;
      const kinds = e & 3 || KICK;
      const force = (e >>> 7 & 15) / 15;
      const sure = (e >>> 2 & 31) / 31;
      const n = this.at.length;
      this.row.push(n && at - this.at[n - 1] < 0.16 ? this.row[n - 1] + 1 : 0);
      this.at.push(at);
      this.kinds.push(kinds);
      this.sure.push(sure);
      this.size.push((kinds & KICK ? 1 : 0.74) * mix(0.62, 1, smoothstep(0.25, 0.9, force)) * mix(0.72, 1, smoothstep(0.4, 0.8, sure)));
    }
  }
  /** The number of hits up to t. */
  upTo(t) {
    let lo = 0;
    let hi = this.at.length;
    while (lo < hi) {
      const k = lo + hi >>> 1;
      if (this.at[k] <= t) lo = k + 1;
      else hi = k;
    }
    return lo;
  }
  /** How high hit i pushes. In a roll the first one and the hard ones lead, the others follow lower, so that it reads as a row. */
  height(i) {
    const { at, size, row } = this;
    const before = i ? at[i] - at[i - 1] : 9;
    const after = i + 1 < at.length ? at[i + 1] - at[i] : 9;
    if (!row[i] || Math.min(before, after) > 0.13) return size[i];
    return size[i] * (row[i] % 4 ? 0.68 : 0.9);
  }
  /** One hit at a given age: up at once, and nearly down again when the next one comes. */
  shape(i, t) {
    const age = t - this.at[i];
    if (age < 0) return 0;
    const gap = clamp((this.at[i + 1] ?? Infinity) - this.at[i], 0.04, 0.42);
    const hold = 0.12 * gap * Math.min(1, gap / 0.14);
    return this.height(i) * Math.min(1, 0.35 + age / 0.009) * Math.exp(-Math.max(0, age - Math.min(0.022, hold)) / clamp(gap * 0.31, 0.017, 0.125));
  }
  value(t) {
    let v = 0;
    const n = this.upTo(t);
    for (let i = Math.max(0, n - 4); i < n; i += 1) v = Math.max(v, this.shape(i, t));
    return v;
  }
};
var activeDeck = (folium,ctx) => {
  // Folia 0.8.4's normal local output exposes a short-lived object URL.
  // Never request a network URL, file path, or another tab's media.
  const state=folium.playback?.getState?.();
  const song=state?.song;
  if (song?.source!=="local" || !Number.isFinite(state.position)) return null;
  if (ctx.song?.title && song.title && ctx.song.title!==song.title) return null;
  const candidates=[];
  for (const deck of document.querySelectorAll("audio[data-playback-deck]")) {
    const url=deck.currentSrc;
    if (!url?.startsWith("blob:") || deck.src!==url || deck.readyState<1 || deck.ended ||
        !Number.isFinite(deck.duration) || deck.duration<=0) continue;
    if (!ctx.isPaused() && deck.paused) continue;
    if (state.duration>0 && Math.abs(state.duration-deck.duration)>0.7) continue;
    if (Math.abs(deck.currentTime-state.position)>0.65) continue;
    candidates.push(deck);
  }
  return candidates.length===1?candidates[0]:null;
};
// After the scan the same worker looks for the hits that only fill in between a repeating drum.
var MINOR_RULE = 7;
var MINOR_PART = `
var minorHits=${minorHits};
var rushes=${rushes};
var offBeats=${offBeats};
var pulseGrid=${pulseGrid};
var pulse=${pulse};
var loudness=${loudness};
var scan=self.onmessage, tell=self.postMessage.bind(self), all=[];
self.postMessage=(m,list)=>{ if (!m.near) for (const e of m.events) all.push(e); tell(m,list); };
// Keep filter state and quarter-second boundaries across blocks.
let partial=null;
function meter(n,rate){
  const step=Math.round(rate/4), k=1-Math.exp(-2*Math.PI*150/rate);
  let a=0,b=0,all=0,low=0,count=0,index=0;
  const out=new Float32Array(Math.floor(n/step));
  return {out, add(x){
    for(let i=0;i<x.length;i++){
      const v=x[i];a+=(v-a)*k;b+=(a-b)*k;
      all+=v*v;low+=b*b;
      if(++count===step){
        out[index++]=10*Math.log10(all/step+1e-6)+2.5*Math.log10(low/step+1e-6);
        all=low=count=0;
      }
    }
  }};
}
self.onmessage=async({data})=>{
  if(data.block){
    const {size,rate,offset,block,right}=data;
    if(!partial)partial={mono:new Float32Array(size),a:meter(size,rate),b:right?meter(size,rate):null};
    partial.a.add(block);
    if(right)partial.b.add(right);
    foldStereo(block,right);
    partial.mono.set(block,offset);
    tell({ack:true});
    return;
  }
  delay=data.delay||0;tick=performance.now();
  if (data.only) analyse=()=>{};
  // First of all, and quickly done: where the song is loud.
  let force=null;
  try {
    if(partial){
      data.pcm=partial.mono;force=partial.a.out;
      if(partial.b)partial.b.out.forEach((x,i)=>{if(x>force[i])force[i]=x});
      partial=null;
    } else force=loudness(data.pcm,data.rate);
    if (data.right) loudness(data.right,data.rate).forEach((x,i)=>{ if (x>force[i]) force[i]=x; });
  } catch {}
  tell({force});
  // Beats a minute first: it is known long before the drums are.
  let pace=null;
  try { pace=await pulse(data.pcm,data.rate,data.only ?? []); if(!data.only) tell({pace}); } catch {}
  await scan({data});
  if(delay) await breathe();
  let minor=null, rush=new Float32Array(0), whole=null;
  const events=data.only ?? all;
  try {
    minor=await minorHits(data.pcm,data.rate,events);
    if(!data.only) pace=await pulse(data.pcm,data.rate,events);
    if(delay) await breathe();
    const low=await rushes(data.pcm,data.rate,events), off=offBeats(events,low.rise);
    rush=low.rushes;
    off.forEach((x,i)=>{ if (x && !minor[i]) minor[i]=2; });
    if(low.missed.length){
      // The hits made out before keep what was found out about them.
      const both=[...Array.from(events,(e,i)=>[e,minor[i]]),...low.missed.map((e)=>[e,0])].sort((a,b)=>a[0]-b[0]);
      whole=Uint32Array.from(both,(x)=>x[0]);
      minor=Uint8Array.from(both,(x)=>x[1]);
    }
  } catch {}
  tell({minor,rush,force,pace,whole});
};
const receive=self.onmessage;
self.onmessage=e=>receive(e).catch(()=>tell({failed:true}));
`;
const knownBlobs=new Map();
let decoderFree=Promise.resolve();
var rest = (ms) => new Promise((resolve)=>setTimeout(resolve,ms));
var LocalScore = class {
  constructor(folium) {
    this.folium=folium;
    this.directions=new DirectionMarks(folium);
    this.recorder=new TapTake();
    this.enabled=true;
    this.early=0;
    this.marks=false;
    this.status="等待本地歌曲";
    this.subs=new Set();

  }
  say(text) {
    if (this.status===text) return;
    this.status=text;
    for (const fn of this.subs) fn(text);
  }
  stop() {
    clearTimeout(this.retire);
    this.abort?.abort();
    this.job?.resume?.();
    this.job?.cancelHash?.();
    this.worker?.terminate();
    this.abort=this.worker=this.job=null;
    this.next=0;
  }
  bind(stage,ctx) {
    if (ctx.isPreview || ctx.staticMode || this.folium.env && this.folium.env.context!=="main") return;
    clearTimeout(this.retire);
    this.stage=stage;
    this.next=0;
    this.matched=false;
    this.check(stage,ctx);
    // A paused player may stop scheduling animation frames before metadata loads.
    const ready=()=>{this.next=0;this.check(stage,ctx);};
    document.addEventListener("loadedmetadata",ready,true);
    document.addEventListener("play",ready,true);
    return ()=>{
      document.removeEventListener("loadedmetadata",ready,true);
      document.removeEventListener("play",ready,true);
      if (this.stage===stage) {
        this.stage=null;this.matched=false;
        // Reuse a re-mounted stage, but don't keep scanning after leaving the player.
        this.retire=setTimeout(()=>{if(!this.stage)this.stop()},180);
      }
    };
  }
  check(stage,ctx) {
    if (!this.enabled || this.stage!==stage || this.next>performance.now()) return;
    this.next=performance.now()+350;
    let deck;
    try { deck=activeDeck(this.folium,ctx); } catch {}
    this.matched=!!deck;
    if (!deck) {
      if (this.job && this.job.deck.currentSrc!==this.job.url) this.stop();
      this.say("未匹配到本地音频，使用实时识别");
      return;
    }
    const url=deck.currentSrc, sense=stage.input.beatSensitivity;
    if (this.job?.url===url && this.job.sense===sense && this.job.deck===deck) {
      if (this.job.note) this.say(this.job.note);
      return;
    }
    this.stop();
    const job=this.job={url,sense,deck,events:[],track:new Track(),to:0,clock:null};
    this.abort=new AbortController();
    this.note(job,"正在检查鼓点缓存");
    // Never behind the song before: that one has been called off, and whatever it still brings is dropped.
    this.open(job).catch(()=>this.fail(job));
  }
  valid(job) {
    return this.job===job && job.deck.currentSrc===job.url && job.deck.src===job.url;
  }
  note(job,text) {
    if (!this.valid(job)) return;
    job.note=text;
    this.say(text);
  }
  fail(job,text="本地分析不可用，使用实时识别") {
    if (this.job!==job) return;
    this.worker?.terminate();
    this.worker=null;
    job.to=0; job.near=null;
    this.note(job,text);
    this.finish?.(false);
  }
  async open(job) {
    if (!this.valid(job)) return;
    const {deck,url,sense}=job;
    if (deck.duration>1200) return this.fail(job,"音频超过 20 分钟，使用实时识别");
    const eco=this.stage?.settings?.quality==="low";
    let bytes=null, saved=null, id=knownBlobs.get(url);
    const prefix="sg5/"+sense+"/";
    let key=id && prefix+id;
    if(key) saved=await scoreDB("get",key).catch(()=>null);
    if(!this.valid(job))return;
    const complete=saved?.events instanceof Uint32Array && Math.abs(saved.duration-deck.duration)<.35 &&
      saved.minor instanceof Uint8Array && saved.minor.length===saved.events.length &&
      saved.rule===MINOR_RULE && saved.force instanceof Float32Array && saved.pace instanceof Float32Array;
    if(!complete){
      if(!this.finish){
        await rest(eco?440:220);
        if(!this.valid(job))return;
      }
      const response=await fetch(url,{signal:this.abort.signal});
      if (!response.ok) throw new Error("Cannot read local audio");
      const limit=160*1024*1024;
      if (+response.headers.get("Content-Length")>limit) {
        this.abort.abort();
        return this.fail(job,"文件超过 160 MiB，使用实时识别");
      }
      bytes=await response.arrayBuffer();
      if (!this.valid(job)) return;
      if (bytes.byteLength>limit) return this.fail(job);
      if(!id){
        const named=await scoreName(bytes,job);
        if(!this.valid(job))return;
        bytes=named.bytes;
        id=named.key;
        if(id){
          if(knownBlobs.size>=24)knownBlobs.delete(knownBlobs.keys().next().value);
          knownBlobs.set(url,id);
          key=prefix+id;
          saved=await scoreDB("get",key).catch(()=>null);
          if(!this.valid(job))return;
        }
      }
    }
    if (saved?.events instanceof Uint32Array && Math.abs(saved.duration-deck.duration)<0.35) {
      job.events=saved.events;
      job.track=new Track(saved.events);
      job.to=deck.duration;
      job.done=true;
      this.note(job,"已读取缓存 · "+job.events.length+" 个鼓点");
      if (saved.minor instanceof Uint8Array && saved.minor.length===saved.events.length) {
        job.track.minor=saved.minor;
        job.track.rush=saved.rush;
        if (saved.rule===MINOR_RULE && saved.pace?.length) job.pace=saved.pace;
      }
      if (job.track.minor && saved.rule===MINOR_RULE && saved.force instanceof Float32Array && saved.pace instanceof Float32Array) {
        job.force=forceOf(saved.force);
        this.finish?.(true);
        return;
      }
    }
    // The cover and the first frames of a new song come first; and whoever only skips past starts no decoding.
    await rest(this.finish ? 0 : job.done ? 4000 : eco ? 1600 : 850);
    if (!this.valid(job)) return;
    if (!job.done) this.note(job,"正在解码本地音频");
    // A decoding cannot be broken off. Two at a time would only slow each other down.
    const before=decoderFree;
    let free, buffer;
    decoderFree=new Promise((resolve)=>{ free=resolve; });
    try {
      await before;
      if (!this.valid(job)) return;
      buffer=await new OfflineAudioContext(1,1,48000).decodeAudioData(bytes);
    } finally { free(); }
    if (!this.valid(job)) return;
    if (Math.abs(buffer.duration-deck.duration)>0.35 || buffer.duration>1200.4) return this.fail(job);
    const src=URL.createObjectURL(new Blob([scanSource,MINOR_PART],{type:"text/javascript"}));
    let worker;
    try { this.worker=worker=new Worker(src); }
    finally { URL.revokeObjectURL(src); }
    const settle=(ok)=>{
      worker.terminate();
      if (this.worker===worker) this.worker=null;
      if(this.job===job) this.finish?.(ok);
    };
    worker.onerror=()=>{job.failed=true;job.resume?.();job.done ? settle(false) : this.fail(job);};
    const store=(more)=>key ? scoreDB("put",key,{saved:Date.now(),duration:bufferDuration,events:job.events,...more}) : Promise.reject();
    worker.onmessage=({data})=>{
      if (!this.valid(job)) { job.resume?.();worker.terminate(); return; }
      if(data.failed){worker.onerror();return;}
      if(data.ack){job.pending--;job.resume?.();return;}
      if (data.force) job.force??=forceOf(data.force);
      if (data.pace?.length) job.pace=data.pace;
      if (data.minor===undefined && !data.events) return;
      if (data.minor!==undefined) {
        // Second pass: which hits only fill in. Taken up from here on; nothing already shown is called back.
        if (data.minor?.length!==(data.whole ?? job.events).length) return settle(false);
        if (data.whole) { job.events=data.whole; job.track=new Track(data.whole); }
        Object.assign(job.track??=new Track(job.events),{minor:data.minor,rush:data.rush});
        const msg=job.events.length+" 个鼓点";
        Promise.resolve(job.firstWrite).then(()=>{
          if(!this.valid(job)) throw Error("Stopped");
          return store({minor:data.minor,rush:data.rush,force:data.force,pace:data.pace,rule:MINOR_RULE});
        }).then(()=>{this.note(job,"已缓存 · "+msg);settle(true);},
          ()=>{this.note(job,"仅本次有效 · "+msg);settle(false);});
        return;
      }
      if (data.near) { data.track=new Track(data.events); job.near=data; }
      else {
        for (const e of data.events) job.events.push(e);
        job.track?.add(data.events);
        job.to=data.to;
        if (job.near?.to<=job.to) job.near=null;
      }
      if (!data.done) {
        this.note(job,"正在分析 · "+Math.floor(100*job.to/bufferDuration)+"%");
        return;
      }
      job.done=true;
      job.near=null;
      job.events=Uint32Array.from(job.events);
      const msg=job.events.length+" 个鼓点";
      this.note(job,"已分析 · "+msg);
      job.firstWrite=store().catch(()=>{});
    };
    const bufferDuration=buffer.duration;
    // Whole multiples of the 2048-sample stereo decision window.
    // Backpressure keeps at most three stereo blocks in flight.
    const rate=buffer.sampleRate, size=buffer.length, step=eco?65536:131072;
    job.pending=0;
    for(let offset=0;offset<size;offset+=step){
      if(!this.valid(job)||job.failed){worker.terminate();return;}
      if(job.pending>=3) await new Promise(resolve=>{job.resume=resolve;});
      job.resume=null;
      if(!this.valid(job)||job.failed){worker.terminate();return;}
      const {block,right}=timed("sound",()=>{
        const block=new Float32Array(Math.min(step,size-offset));
        const right=buffer.numberOfChannels>1?new Float32Array(block.length):null;
        buffer.copyFromChannel(block,0,offset);
        if(right)buffer.copyFromChannel(right,1,offset);
        return {block,right};
      });
      job.pending++;
      worker.postMessage({block,right,offset,size,rate},right?[block.buffer,right.buffer]:[block.buffer]);
      if(offset+step<size)await rest(eco?7:4);
    }
    buffer=null;
    worker.postMessage({rate,sense,delay:eco?14:5,position:deck.currentTime,only:job.done ? job.events : null});
    if (!job.done) this.note(job,"正在分析本地鼓点");
  }
  apply(stage,ctx,d,dt) {
    if (!this.enabled || this.stage!==stage) return;
    this.check(stage,ctx);
    const job=this.job;
    if (!this.matched || !job || !this.valid(job) || job.sense!==stage.input.beatSensitivity) return;
    const deck=job.deck, now=deck.currentTime;
    if (deck.seeking || deck.ended || !Number.isFinite(now)) { job.clock=null; return; }
    if (ctx.isPaused() || deck.paused) {
      if (job.clock!==null && Math.abs(now-job.clock)>.03) job.clock=null;
      return;
    }
    // The element's clock moves in small jumps. Run along with it and only lean towards it; a real jump is taken at once.
    const last=job.clock;
    let clock=last===null ? now : last+dt*deck.playbackRate;
    if (Math.abs(clock-now)>.07) clock=now;
    else clock+=(now-clock)*.12;
    job.clock=clock;
    d.pace=job.pace ?? null;
    const end=clock+(Math.min(.016,dt*.52)+(this.early??0))*deck.playbackRate;
    const near=job.near;
    const track=job.done || end<=job.to ? job.track :
      near && end>=near.from && end<=near.to ? near.track : null;
    if (!track || (!track.at.length && !job.done)) return;
    // Shown at the middle of the frame it is drawn for, moved by what the listener set for the loudspeakers.

    const moving=last!==null && job.shown!=null && clock>=last-.06 && clock-last<.30;
    const changed=job.offset!==this.early || job.speed!==deck.playbackRate;
    job.offset=this.early;
    job.speed=deck.playbackRate;
    const fresh=moving && !changed && end-job.shown<.30;
    d.scored=true;
    d.cue=null;
    d.follow(track,fresh ? job.shown : end,end);
    // A step back of the clock must not show the same hit twice.
    job.shown=moving ? Math.max(job.shown,end) : end;
  }
};
// An optional preflight for a cold first play. Selection only grants access
// to the chosen files. It never starts the player's transport.
var prepareFile = async (file,manager,sense) => {
  const audio=document.createElement("audio");
  const url=URL.createObjectURL(file);
  try {
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error("Metadata timeout")),10000);
      audio.onloadedmetadata=()=>{clearTimeout(timer);resolve()};
      audio.onerror=()=>{clearTimeout(timer);reject(new Error("Metadata unavailable"))};
      audio.preload="metadata";
      audio.src=url;
    });
    if (!manager.enabled) return false;
    const job=manager.job={url,sense,deck:audio,events:[],to:0};
    manager.abort=new AbortController();
    return await new Promise((resolve,reject)=>{
      manager.finish=resolve;
      manager.open(job).catch(reject);
    });
  } finally {
    manager.finish=null;
    manager.stop();
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(url);
  }
};
var STATUS = [["等待本地歌曲","Waiting for a local song"],["未匹配到本地音频，使用实时识别","No local audio found, listening live"],["正在检查鼓点缓存","Looking for kept drum hits"],
  ["本地分析不可用，使用实时识别","Local analysis is not available, listening live"],["音频超过 20 分钟，使用实时识别","Longer than 20 minutes, listening live"],["文件超过 160 MiB，使用实时识别","Larger than 160 MiB, listening live"],
  ["已读取缓存","Kept hits loaded"],["正在解码本地音频","Decoding local audio"],["正在分析本地鼓点","Analysing the drums"],["正在分析","Analysing"],["已分析","Analysed"],["已缓存","Kept"],["仅本次有效","For this session only"],["已关闭，使用实时识别","Off, listening live"],["个鼓点","hits"]];
var inEnglish = (text) => STATUS.reduce((all,[zh,en])=>all.replace(zh,en),text);
var setupPanel = (folium,local) => {
  let batch;
  const cancel=()=>{
    if (!batch) return;
    batch.enabled=false;
    batch.stop();
    batch.finish?.(false);
    batch=null;
  };
  const panel = (root,ctx)=>{
    const zh=isChinese(ctx.locale), say=(a,b)=>zh ? a : b;
    const box=document.createElement("div");
    box.style.cssText="display:grid;gap:10px;font:inherit;color:inherit;line-height:1.6;padding:4px 0";
    const row=document.createElement("label"), check=document.createElement("input");
    check.type="checkbox";
    row.append(check,say(" 自动分析本地音乐并缓存鼓点"," Analyse local music and keep its drum hits"));
    const state=document.createElement("div"), note=document.createElement("div");
    const info=document.createElement("small");
    info.textContent=say("播放时自动分析。想从第一拍就使用缓存，可提前选择原音频文件。只在本机处理，最多保留 512 份鼓点。","Works while a song plays. To have the hits from the first beat on, choose the audio files beforehand. Everything stays on this computer; at most 512 songs are kept.");
    const controls=document.createElement("div");
    controls.style.cssText="display:flex;gap:8px;flex-wrap:wrap";
    const file=document.createElement("input");
    file.type="file";file.multiple=true;file.accept="audio/*,.flac,.mp3,.wav,.m4a,.ogg,.opus";file.hidden=true;
    const button=text=>{
      const b=document.createElement("button");
      b.type="button";b.textContent=text;
      b.style.cssText="cursor:pointer;border:1px solid currentColor;border-radius:10px;padding:6px 12px;color:inherit;background:transparent";
      controls.appendChild(b);
      return b;
    };
    const line=(text,input)=>{
      const l=document.createElement("label");
      l.style.cssText="display:flex;gap:8px;align-items:center;flex-wrap:wrap";
      if (text) l.append(text);
      l.append(input);
      return l;
    };
    const early=document.createElement("input"), ms=document.createElement("span");
    early.type="range";early.min=-300;early.max=300;early.step=10;
    const earlyRow=line(say("画面提前","Picture early by"),early);
    earlyRow.append(ms);
    early.oninput=()=>{local.early=early.value/1000;ms.textContent=early.value+say(" 毫秒"," ms");};
    early.onchange=()=>ctx.settings.set({early:+early.value});
    const marks=document.createElement("input");
    marks.type="checkbox";
    const marksRow=line("",marks);
    marksRow.append(say("显示鼓点时间、类别、分数与斜边策略（K 底鼓 / S 军鼓）","Show time, K (kick), S (snare), score and beam policy"));
    marks.onchange=()=>ctx.settings.set({beatMarks:marks.checked});
    const hint=document.createElement("small");
    hint.textContent=say("画面比声音早就往左调，比声音晚就往右调。对已分析的本地歌曲生效。蓝牙耳机的声音通常会晚到，要往左调。","Move left if the picture is ahead of the sound, right if it is behind. For analysed local songs. Bluetooth sound usually arrives late: move left.");
    const pick=button(say("提前分析文件","Analyse files")),clear=button(say("清空鼓点缓存","Clear drum hits"));
    const render=()=>{
      state.textContent=zh ? local.status : inEnglish(local.status);
      check.checked=local.enabled;
      marks.checked=local.marks;
      early.value=Math.round(local.early*1000);ms.textContent=early.value+say(" 毫秒"," ms");
      pick.disabled=!local.enabled;
      if (!local.enabled) pick.textContent=say("提前分析文件","Analyse files");
      if (local.status.startsWith("已缓存")) count();
    };
    check.onchange=()=>ctx.settings.set({localBeats:check.checked});
    const count=()=>scoreDB("count").then(n=>clear.textContent=say("清空鼓点缓存","Clear drum hits")+" ("+n+")").catch(()=>{});
    clear.onclick=async()=>{
      const clearing=clear.dataset.pending==="yes";
      if (!clearing) {
        clear.dataset.pending="yes";
        clear.textContent=say("再次点击确认清空","Click again to clear");
        setTimeout(()=>{clear.dataset.pending="";count()},3500);
        return;
      }
      clear.dataset.pending="";
      cancel();
      local.stop();
      local.next=performance.now()+1200;
      try { await scoreDB("clear");note.textContent=say("已清空，开启自动分析时会重新生成当前歌曲的鼓点。","Cleared. The song that plays is analysed anew if that is turned on."); }
      catch {note.textContent=say("清空失败","Could not be cleared");}
      count();
    };
    pick.onclick=()=>{if(batch) {cancel();pick.textContent=say("提前分析文件","Analyse files");}else file.click()};
    file.onchange=async()=>{
      const files=[...file.files];file.value="";
      if (!files.length || batch || !local.enabled) return;
      const m=batch=new LocalScore(folium);
      let ok=0;
      const sense=local.stage?.input.beatSensitivity??1;
      pick.textContent=say("停止分析","Stop");
      for (const [i,f] of files.entries()) {
        if (batch!==m) break;
        note.textContent=say("正在处理 ","Working on ")+(i+1)+" / "+files.length+" · "+f.name;
        try { if (await prepareFile(f,m,sense)) ok++; } catch {}
      }
      if (batch!==m && batch) return;
      note.textContent=(batch===m?say("已完成","Done"):say("已停止","Stopped"))+say(" · 已缓存 "," · kept ")+ok+" / "+files.length;
      pick.textContent=say("提前分析文件","Analyse files");
      batch=null;
      count();
    };
    box.append(row,state,info,controls,file,note,earlyRow,hint,marksRow);
    const leaveMarks=local.directions.panel(box,zh);
    const leaveTake=local.recorder.panel(box,zh);
    root.appendChild(box);
    local.subs.add(render);
    render();count();
    return ()=>{leaveTake();leaveMarks();local.subs.delete(render);box.remove()};
  };
  const section=folium.registries.settingsSections?.register({
    id:"local-beats",label:label("本地鼓点缓存","Local drum cache"),
    settings:[toggle("audio","localBeats","自动分析本地音乐","Analyse local tracks",true),
      number("audio","early","画面提前（毫秒）","Picture early (ms)",-300,300,10,0),
      toggle("audio","beatMarks","鼓点诊断 K / S","Drum diagnostics K / S",false)],
    settingsPanel:panel
  });
  const settings=section?.settings;
  const sync=()=>{
    const own=settings?.get?.()??{};
    local.early=clamp((+own.early||0)/1000,-0.3,0.3);
    local.marks=own.beatMarks===true;
    const enabled=settings?.get?.()?.localBeats!==false;
    if (local.enabled===enabled) return;
    local.enabled=enabled;
    if (!enabled) {cancel();local.stop();local.say("已关闭，使用实时识别");}
    else {
      local.say("等待本地歌曲");
      if (local.stage?.attached) local.check(local.stage,local.stage.attached.ctx);
    }
  };
  sync();
  const off=settings?.onChange?.(sync);
  return ()=>{off?.();cancel();local.stop()};
};

// Only learn live events. A cue is eligible after the transport returns to
// the same passage. Never extrapolate a rhythm past the last observed hit.
var BeatMemory = class {
  constructor() {
    this.events = new Map();
    this.pass = 0;
  }
  find(t, radius) {
    for (let i = Math.round((t - radius) * 100); i <= Math.round((t + radius) * 100); i++) {
      const e = this.events.get(i);
      if (e && Math.abs(e.time - t) <= radius) return e;
    }
  }
  record(t, d) {
    if (!d.hit || d.confidence < 0.74 || this.find(t, 0.037)) return;
    if (this.events.size >= 12000) this.events.delete(this.events.keys().next().value);
    this.events.set(Math.round(t * 100), { time:t, pass:this.pass, kind:d.kind,both:d.both,
      confidence:d.confidence, force:d.force });
  }
  cross(from, to, raw) {
    if (!this.pass || !(to > from) || to - from > 0.15 || !isAnalyserFrame(raw)) return;
    // Compensate for half a frame and part of the FFT window, at most 16ms.
    const end = to + 0.016;
    const start = Math.max(from + 0.016, to - 0.054);
    for (let i = Math.round(end * 100); i >= Math.round(start * 100); i--) {
      const event = this.events.get(i);
      if (!event || event.pass >= this.pass || event.time <= start || event.time > end) continue;
      for (let j = 1; j < Math.min(raw.length, 96); j++) if (raw[j] >= 22) return event;
    }
  }
};
var Stage = class {
  constructor(id, folium, environment = {}) {
    this.id = id;
    this.folium = folium;
    this.environment = environment;
    this.root = document.createElement("div");
    this.root.style.cssText = "position:absolute;inset:0;overflow:hidden;pointer-events:none;contain:strict";
    this.engine = new AudioEngine(environment.sampleRate);
    this.governor = new Governor();
    this.pace = new Pace();
    this.cadence = new Cadence();
    this.tally = { host: 0, reads: 0, ticks: 0 };
    this.input = { raw: null, volume: 1, gain: 1, lowGain: 1, highGain: 1, beatSensitivity: 1 };
    this.look = { engine: this.engine, progress: 0 };
    this.frameLook = { opaque: true, letterbox: true };
    this.time = 0;
    this.owed = 0;
    this.drawn = 0;
    this.life = 1;
    this.attached = null;
    this.songKey = null;
    this.palette = paletteFromHue(STYLE_HUES[id]);
    this.paletteGoal = this.palette;
    this.disposed = false;
    this.onLost = (event) => {
      event.preventDefault();
      this.lost = true;
      clearTimeout(this.lostTimer);
      this.lostTimer = setTimeout(() => {
        if (!this.lost || this.disposed) return;
        this.lost = false;
        this.giveUp(new Error("WebGL context lost"));
      }, 4e3);
    };
    this.onRestored = () => {
      if (this.disposed || this.flat) return;
      clearTimeout(this.lostTimer);
      this.lost = false;
      try {
        this.build(this.canvas);
      } catch (error) {
        this.giveUp(error);
        return;
      }
      this.values = null;
      this.refresh();
    };
    this.start(environment.flat ?? false);
    loadFace().then((ready) => {
      if (!ready || this.disposed) return;
      this.dirtyArt = true;
      this.wake(0.4);
    });
  }
  /** Puts up a canvas and the renderer that goes with it: WebGL2, or Canvas 2D where that fails. */
  start(flat) {
    this.canvas?.remove();
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";
    this.root.prepend(canvas);
    this.flat = flat;
    if (!flat) {
      canvas.addEventListener("webglcontextlost", this.onLost);
      canvas.addEventListener("webglcontextrestored", this.onRestored);
      try {
        this.build(canvas);
        return;
      } catch (error) {
        this.giveUp(error);
        return;
      }
    }
    this.build(canvas);
  }
  /** WebGL2 is missing, or a driver rejects a shader: the plain version still shows the music. */
  giveUp(error) {
    this.folium.log?.warn?.(`${this.id}: drawing with Canvas 2D instead of WebGL2`, error);
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    this.cover?.dispose();
    this.renderer?.dispose();
    this.cover = this.renderer = null;
    this.start(true);
    this.values = null;
    this.refresh();
  }
  build(canvas) {
    this.canvas = canvas;
    this.renderer = this.flat ? new FlatRenderer(canvas) : new Renderer(canvas);
    this.style = new STYLES[this.id](this.renderer);
    this.style.rapid = !!this.fast;
    this.engine.tones.top = this.style.top;
    this.engine.tones.bottom = this.style.bottom;
    this.cover?.dispose();
    this.cover = new CoverArt(this.renderer, this.id, STYLE_HUES[this.id], (entry) => {
      this.style.coverChanged(entry);
      this.recolor();
      this.showForeign();
      this.wake(1.2);
    });
    this.width = 0;
    this.dirtyArt = true;
    this.ready = false;
  }
  /** True once the shaders are there. Only a still picture waits for them; the loop asks again next frame. */
  warm() {
    if (this.ready) return true;
    try {
      if (!this.renderer.ready(this.still)) return false;
    } catch (error) {
      if (this.renderer.lost) this.lost = true;
      else this.giveUp(error);
      return this.ready;
    }
    this.ready = true;
    this.refresh();
    return true;
  }
  // ---------------------------------------------------------------- mount
  attach(container, ctx) {
    this.detach();
    container.appendChild(this.root);
    const subscriptions = [];
    this.attached = { container, ctx, subscriptions };
    this.stopFrames = null;
    subscriptions.push(ctx.onChange(() => this.refresh()));
    subscriptions.push(ctx.onResize((size) => {
      this.size = size;
      this.dirtySize = true;
      this.wake(0.3);
    }));
    if (!ctx.staticMode) subscriptions.push(ctx.onLyricTime?.(() => {
      if (ctx.isPaused()) this.wake(0.2);
    }));
    const { events, playback } = this.folium;
    this.input.volume = 1;
    if (!ctx.isPreview && !ctx.staticMode && playback?.getVolume) {
      const listen = ({ volume, muted }) => {
        this.input.volume = muted ? 1 : clamp(volume, 1e-3, 1);
      };
      try {
        listen(playback.getVolume());
        subscriptions.push(events.on("playback.volumeChanged", listen));
      } catch {
      }
    }
    this.size = { width: container.clientWidth, height: container.clientHeight };
    this.dirtySize = true;
    if (this.still && !ctx.staticMode) this.engine.reset();
    this.still = ctx.staticMode;
    this.last = this.lastCall = 0;
    this.lastDraw = null;
    this.credit=this.owed=0;
    this.life = 1;
    this.refresh();
    subscriptions.push(this.local?.bind(this,ctx));
    if (this.still) this.poster();
    else this.wake(SETTLE);
  }
  detach() {
    if (!this.attached) return;
    for (const stop of this.attached.subscriptions) if (typeof stop === "function") stop();
    this.stopFrames?.();
    this.stopFrames = null;
    this.attached = null;
    this.root.remove();
  }
  /** Keeps frames coming for at least `seconds`; while the music plays they never stop. */
  wake(seconds) {
    this.awake = Math.max(this.awake ?? 0, seconds);
    if (!this.attached) return;
    if (this.still) {
      this.poster();
      return;
    }
    this.stopFrames ??= this.attached.ctx.onFrame((now) => this.frame(now));
  }
  // ---------------------------------------------------------------- state
  /** Reads everything the host can change: settings, theme, cover, song, surface. */
  refresh() {
    if (!this.attached || this.lost) return;
    const { ctx } = this.attached;
    const values = ctx.getSettings() ?? {};
    if (values !== this.values || this.lastLevel !== values.effectsLevel) {
      this.lastLevel=values.effectsLevel;
      this.values = values;
      const before = this.settings;
      this.settings = resolveSettings(values);
      if(before?.fps!==this.settings.fps)this.credit=this.owed=0;
      const edge = this.style.edge, strip = this.style.settings?.showPoster;
      this.style.configure(this.settings);
      if (edge && edge !== this.style.edge || strip !== undefined && strip !== this.settings.showPoster) this.dirtySize = true;
      Object.assign(this.input, this.settings.audio);
      if (before && (before.quality !== this.settings.quality || before.letterbox !== this.settings.letterbox)) this.dirtySize = true;
      if (!before || ["showInfo", "showCover", "showProgress", "showDecor", "letterbox", "backdrop"].some((key2) => before[key2] !== this.settings[key2])) this.dirtyArt = true;
      if (!before) this.dirtySize = true;
    }
    const surface = ctx.getSurface();
    const opaque = (this.settings.backdrop === "cover" || !this.hosted) && !surface.transparent;
    if (opaque !== this.frameLook.opaque) this.dirtySize = true;
    this.frameLook.opaque = opaque;
    const song = ctx.song ?? { title: "", artist: "", album: "" };
    const key = `${song.title}
${song.artist}
${song.album}
${ctx.seed ?? ""}`;
    if (key !== this.songKey) {
      const first = this.songKey === null;
      this.songKey = key;
      if(this.local?.directions)this.local.directions.next=0;
      this.rhythm=null;
      this.beats = new BeatMemory();
      this.beatLength=0;
      this.lastPlayhead = undefined;
      this.song = song;
      this.engine.reset();
      this.posed = false;
      this.style.song(first);
      this.pace.song();
      this.tally = {host:0,reads:this.engine.intake.reads,ticks:this.engine.modelTicks || 0};
      this.dirtyArt = true;
    }
    this.cover.eco=this.settings.quality==="low";
    if (this.ready) this.cover.load(ctx.getCoverUrl() || song.coverUrl || null, `${song.title}${song.artist}`);
    this.recolor();
    this.wake(ctx.isPaused() ? 0.6 : SETTLE);
  }
  recolor() {
    if (!this.attached || !this.settings) return;
    const { settings, id } = this;
    const theme = this.attached.ctx.getTheme();
    let goal;
    if (settings.colors === "theme") goal = paletteFromColor(theme?.accentColor, id);
    else if (settings.colors === "custom") goal = paletteFromColor(settings.customColor, id);
    else if (settings.colors === "cover" && this.cover.current && !this.cover.current.placeholder) goal = paletteFromCover(this.cover.current.analysis, id);
    else goal = paletteFromHue(STYLE_HUES[id]);
    if (samePalette(goal, this.paletteGoal)) return;
    this.paletteGoal = goal;
    this.paletteFrom = this.palette;
    this.paletteAge = 0;
  }
  blendPalette(dt) {
    if (this.palette === this.paletteGoal) return;
    this.paletteAge += dt / 0.9;
    if (this.paletteAge >= 1 || !this.paletteFrom) {
      this.palette = this.paletteGoal;
      return;
    }
    const t = this.paletteAge * this.paletteAge * (3 - 2 * this.paletteAge);
    const now = { hue: this.paletteGoal.hue };
    for (const role of ["accent", "glow", "deep", "mist"]) now[role] = this.paletteGoal[role].map((c, i) => mix(this.paletteFrom[role][i], c, t));
    this.palette = now;
  }
  /** A cover WebGL may not read is laid over the canvas as an ordinary image. */
  showForeign() {
    const url = this.cover.foreignUrl;
    if (!url) {
      this.foreign?.remove();
      this.foreign = null;
      return;
    }
    this.foreign ??= document.createElement("img");
    this.foreign.src = url;
    this.foreign.style.cssText = "position:absolute;object-fit:cover;display:block";
    this.root.appendChild(this.foreign);
    this.placeForeign();
  }
  placeForeign() {
    if (!this.foreign || !this.style.layout) return;
    const [x, y, side] = this.style.layout.cover;
    this.foreign.style.opacity = this.style.sleeve ?? 1;
    const { view } = this;
    this.foreign.style.left = `${x * view.scale}px`;
    this.foreign.style.top = `${y * view.scale}px`;
    this.foreign.style.width = this.foreign.style.height = `${side * view.scale}px`;
    this.foreign.style.visibility = this.settings.showCover ? "visible" : "hidden";
  }
  fit() {
    this.dirtySize = false;
    const width = Math.max(1, this.size.width);
    const height = Math.max(1, this.size.height);
    const budget = this.flat ? BUDGET.flat : BUDGET[this.settings.quality] ?? BUDGET.auto;
    const { opaque } = this.frameLook;
    const density = Math.min(this.environment.pixelRatio ?? globalThis.devicePixelRatio ?? 1, budget.density, Math.sqrt(budget.canvas / (width * height)), this.renderer.maxTexture / Math.max(width, height));
    const w = Math.max(1, Math.round(width * density));
    const h = Math.max(1, Math.round(height * density));
    this.view = fitView(width, height);
    const letterbox2 = opaque && this.settings.letterbox && !this.view.portrait;
    this.frameLook.letterbox = letterbox2;
    this.density = density;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    const top = Math.min(1, Math.sqrt(budget.effects / (w * h)));
    if (Math.abs(top - this.governor.top) > 1e-3 || !this.width) this.governor.reset(top);
    this.width = width;
    this.height = height;
    this.style.resize(this.view, this.view.scale * density, letterbox2);
    this.scenario?.resize();
    this.style.setQuality(this.governor.scale);
    this.dirtyArt = true;
    this.placeForeign();
  }
  prepare() {
    if (!this.width || this.dirtySize && performance.now() - (this.fittedAt ?? 0) > 90) {
      this.fittedAt = performance.now();
      this.fit();
    }
    if (this.dirtyArt) {
      this.dirtyArt = false;
      this.style.paint(this.song, this.palette);
      this.placeForeign();
    }
  }
  // ---------------------------------------------------------------- frames
  frame(now) {
    if (!this.attached || this.lost || this.disposed || document.hidden) return;
    const { ctx } = this.attached;
    const elapsed = this.last ? (now - this.last) / 1e3 : 1 / 60;
    if (elapsed <= 0) return;
    const paused = ctx.isPaused();
    const raw = this.hear(ctx, now, paused);
    // Up to 60 the engine ticks at up to 60 Hz and the 30 fps mode skips alternate paints. Above, every tick is painted.
    const cap = this.limit();
    if (cap) {
      const credit = (this.credit ?? 0) + elapsed - cap;
      // Time stamps waver by a millisecond or more. Too strict here, and a 60 on a 120 Hz display limps: 8, 25, 8, 25 ms.
      if (credit < -(this.cadence?.best ? Math.min(4e-3, this.cadence.best * 0.4) : 2e-3)) return;
      // Where the limit is a whole number of the host's frames, count from the frame that is drawn. A remainder carried along
      // may come to lie right on the edge and then tip over to either side for as long as the song lasts.
      const ratio = this.cadence?.typical ? cap / this.cadence.typical : 0;
      this.credit = ratio > 0.9 && Math.abs(ratio - Math.round(ratio)) < 0.08 ? 0 : Math.min(credit, cap);
    }
    this.last = now;
    const begun = performance.now();
    if (!this.size.width || !this.size.height || !this.warm()) return;
    this.frameDeadline=begun+(this.settings?.quality==="low"?10:8);
    const dt = Math.min(elapsed, 0.1);
    if (paused) {
      this.awake -= dt;
      if (this.awake <= 0) {
        this.stopFrames?.();
        this.stopFrames = null;
        this.last = this.lastCall = 0;
        this.lastDraw = null;
        return;
      }
    }
    this.life += ((paused ? 0 : 1) - this.life) * (1 - Math.exp(-dt / (paused ? 0.4 : 0.12)));
    this.governor.capped=!!cap;
    this.governor.auto=this.settings?.quality==="auto" && this.settings.fps===60;
    if (this.fast ? this.governor.rapid(elapsed,this.cadence.best,cap) : this.governor.step(elapsed)) this.style.setQuality(this.governor.scale);
    this.prepare();
    this.advance(dt, dt * this.life, raw);
    if(this.local?.marks)this.pace.sample(elapsed,this.governor.scale??1,(span)=>this.count(span));
    const { fps } = this.settings;
    if (fps===30) {
      this.owed = Math.min(this.owed + elapsed, 2 / fps);
      // Borrow a frame on an attack, paying it back from the following decay.
      if (this.owed < 1 / fps - 2e-3 && (!this.engine.drums.hit || this.owed<.012)) return;
      this.owed = Math.max(-1 / fps, this.owed - 1 / fps);
    }
    this.paint();
    if (this.local?.marks && this.lastDraw!=null) this.pace.add(now-this.lastDraw, performance.now()-begun);
    this.lastDraw=now;
  }
  /** Runs on every frame of the host, drawn or not: the spectrum is taken in, and the host's own pace is measured. */
  hear(ctx, now, paused) {
    const since = this.lastCall ? (now - this.lastCall) / 1e3 : 0, raw = paused ? null : this.listen(ctx);
    this.lastCall = now;
    this.sinceCall = since;
    this.cadence?.push(since, this.fast);
    if (this.tally) this.tally.host += 1;
    this.engine.feed?.(raw, since);
    return raw;
  }
  /** The shortest time between two ticks. 0: every frame of the host. */
  limit() {
    const { settings, cadence, governor } = this;
    if (!settings || !cadence) return settings?.fps ? 1 / Math.max(60, settings.fps) : 0;
    let cap = settings.fps ? 1 / Math.max(60, settings.fps) : 0;
    if (settings.smart) {
      const allowed = !(settings.saver && power.battery), high = cadence.rise(this.sinceCall, allowed, governor.beaten || governor.scale < governor.top * 0.7 && governor.since > 1.5);
      // A display a little above 120 is drawn in full: leaving out every sixth frame would show.
      cap = !high ? 1 / 60 : cadence.best > 1 / 150 ? 0 : 1 / 120;
    }
    // Asked for every frame, yet neither smaller effects nor time brought them: the host is slower now, on another display perhaps.
    if (governor.beaten && cadence.period > cadence.best * 1.2) cadence.best = cadence.period;
    const fast = cap < 1 / 61 && cadence.best > 0 && cadence.best < 1 / 80;
    if (fast !== !!this.fast) {
      this.fast = fast;
      if (this.style) this.style.rapid = fast;
      this.credit = 0;
      if (governor.scale !== governor.top) this.style?.setQuality(governor.top);
      governor.reset(governor.top);
    }
    return cap;
  }
  /** For the checking display. */
  count(span) {
    const { tally, engine, cadence, settings } = this, reads = engine.intake.reads, ticks = engine.modelTicks || 0;
    const text = ` · 宿主回调 ${Math.round(tally.host / span)} Hz · 新频谱 ${Math.round((reads - tally.reads) / span)} Hz · 实时鼓点模型 ${Math.round((ticks - tally.ticks) / span)} Hz${settings.smart ? ` · 智能：${this.fast ? "高刷" : power.battery && settings.saver ? "电池 60" : cadence.wait ? "跟不上，暂回 60" : cadence.period > 1 / 80 ? "宿主没有给到高刷" : "60"}` : ""} · 电源：${power.known ? power.battery ? "电池" : "外接" : "未知（智能按外接处理，省电请手动选 60）"}`;
    this.tally = { host: 0, reads, ticks };
    return text;
  }
  listen(ctx) {
    const raw = ctx.audio.getSpectrum();
    if (ctx.isPreview && !isAnalyserFrame(raw)) return demoFrame(this.time);
    return raw;
  }
  advance(dt, moved, raw) {
    const { ctx } = this.attached;
    this.time += moved;
    this.input.raw = raw;
    const playhead = ctx.lyricTime.get();
    const length = ctx.getDuration();
    const live = !ctx.staticMode && !ctx.isPreview && Number.isFinite(playhead);
    const last = this.lastPlayhead;
    const delta = playhead - last;
    const jump = delta < -0.06 || delta > 0.35;
    if (live && jump) {
      this.engine.reset();
      this.style.leap?.();
      this.beats.pass++;
    }
    if (live) this.lastPlayhead = playhead;
    const mode = live && this.values?.beatMemory !== false;
    if (mode !== this.remember || this.sense !== this.input.beatSensitivity ||
        (length > 0 && this.beatLength > 0 && Math.abs(length - this.beatLength) > 0.25)) {
      this.beats = new BeatMemory();
      this.remember = mode;
      this.sense = this.input.beatSensitivity;
    }
    if (length > 0) this.beatLength = length;
    const learn = mode && !jump && delta > 0 && delta <= 0.15 && isAnalyserFrame(raw);
    const d = this.engine.drums;
    d.cue=null;
    d.scored=false;d.beamTrack=null;
    d.pace=null;
    if (live) this.local?.apply(this,ctx,d,dt);
    if (learn && !d.scored) d.cue=this.beats.cross(last,playhead,raw);
    this.engine.step(dt, this.input);
    if (learn && !d.scored) this.beats.record(playhead,d);
    this.look.spectral=isAnalyserFrame(raw) && moved>0;
    this.look.progress = length > 0 ? clamp(playhead / length) : 0;
    if(jump) d.pulse.reset();
    if(jump || !live || !this.settings.showRhythm || !this.settings.showProgress) this.rhythm=null;
    this.look.rhythm=live && this.settings.showRhythm && this.settings.showProgress
      ? (this.rhythm??=new RhythmDisplay()).update(d,playhead) : "";
    this.look.seconds = Number.isFinite(playhead) ? playhead : 0;
    this.look.direction = live && this.song?.title ? this.local?.directions?.at(this.song.title,d.beamTrack?d.beamTime:this.look.seconds) : null;
    this.look.duration = length > 0 ? length : 0;
    this.cover.step(dt);
    this.blendPalette(dt);
    this.style.palette = this.palette;
    this.scenario?.update(dt, this.engine, playhead);
    this.style.update(moved > 1e-5 ? moved : 1e-5, this.time, this.engine, this.look);
    if(live && this.local?.recorder?.take)this.local.recorder.frame(this,playhead,dt,jump);
  }
  paint() {
    const { renderer, view, density } = this;
    this.drawn += 1;
    renderer.sheer = this.frameLook.opaque ? 0 : 1;
    renderer.begin(this.time, view.scale * density, 0, 0);
    if (this.flat) {
      paintFlat(this);
      this.scenario?.draw();
      return;
    }
    try {
      this.style.draw(this.cover, this.frameLook);
      this.scenario?.draw();
    } catch (error) {
      if (renderer.lost) this.lost = true;
      else this.giveUp(error);
    }
  }
  /** A still picture: run the demo track to a moment that shows the style, then draw once. */
  poster() {
    if (!this.attached || this.lost || !this.size.width || !this.warm()) return;
    this.dirtySize = true;
    this.fittedAt = 0;
    this.prepare();
    this.style.reveal = 1;
    this.cover.fade = 1;
    this.palette = this.paletteGoal;
    if (!this.posed) {
      this.posed = true;
      for (let i = 0; i < 150; i += 1) this.advance(1 / 60, 1 / 60, demoFrame(4.02 + i / 60));
    } else this.advance(1e-4, 1e-4, demoFrame(6.52));
    this.style.reveal = 1;
    this.paint();
  }
  dispose() {
    if (this.disposed) return;
    this.detach();
    this.disposed = true;
    clearTimeout(this.lostTimer);
    this.cover.dispose();
    this.foreign?.remove();
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    this.renderer.dispose();
    this.canvas.width = this.canvas.height = 1;
  }
};
var resting = /* @__PURE__ */ new Map();
var everyone = /* @__PURE__ */ new Set();
var takeStage = (id, folium, environment) => {
  const rested = resting.get(id);
  if (rested) {
    clearTimeout(rested.timer);
    resting.delete(id);
    if (!rested.stage.lost) return rested.stage;
    rested.stage.dispose();
    everyone.delete(rested.stage);
  }
  const stage = new Stage(id, folium, environment);
  everyone.add(stage);
  return stage;
};
var restStage = (stage) => {
  stage.detach();
  const other = resting.get(stage.id);
  if (other) {
    clearTimeout(other.timer);
    other.stage.dispose();
    everyone.delete(other.stage);
  }
  const timer = setTimeout(() => {
    resting.delete(stage.id);
    stage.dispose();
    everyone.delete(stage);
  }, KEEP_MS);
  resting.set(stage.id, { stage, timer });
};
var disposeStages = () => {
  for (const { timer } of resting.values()) clearTimeout(timer);
  resting.clear();
  for (const stage of everyone) stage.dispose();
  everyone.clear();
};


// src/audio/drums-weights.js: what the drum listener has learned from invented songs whose drums are known.
var DRUM_WEIGHTS = [
  {
    mu: { scale: 5.88714714e-05, data: "sHMMdV53oHnFeXN1g3OddQx1MXWedht3/39hf2x+xniPchdyax8NHlsRjgb3BZIFmgUwBloHKQj4BwUI3AduBzcHcQYkBswFkwVQBiUH" },
    sd: { scale: 2.61981577e-05, data: "1X3/fyx/bXu3dvF1vHWbcfxvvG6Xa/ZpAGHXYJRgH2EtZ8BmOUBeOdYvsSbkJhYntSeSKUUtPS+QLRUtuCuSKW4o7ya3JYEj0yJfJ+Yq" },
    Wz: { scale: 2.39412087e-05, data: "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" },
    Uz: { scale: 3.66969828e-05, data: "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" },
    bz: { scale: 6.21426345e-05, data: "Q6KTzz7d5sD92X+Vds/Fz/26RLDiyALiI8lSxN/PAYDA6CrLdsD2pCvcE/2f1fOMrsZoxETw7JMP1iCWC+Dnzw==" },
    Wr: { scale: 3.21917616e-05, data: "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" },
    Ur: { scale: 3.87117279e-05, data: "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" },
    br: { scale: 4.76317093e-05, data: "YGR6SmUcKFlMURlZFE1iUpxk82+KULdeyEfPXHFdzXNRWsBfvFlUbAVeTWpXUf9/b0cERGU/FVOGPUlbT01gbw==" },
    Wh: { scale: 2.62218453e-05, data: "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" },
    Uh: { scale: 3.2907312e-05, data: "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" },
    bh: { scale: 1.88802947e-05, data: "tdhLML3dFOLo8OgmkQmARtXzD1Mo8hwUMcLJYsJGK0qQ4CIWPfciBM3d3hgFvASxSOQv/bc1XRJGyxEbyhj/fw==" },
    V: { scale: 3.26952587e-05, data: "6Um0DnY6waURLeU37mYI1f9/Uy2Kycz1zLzRIhnKbbOszPHRQS4ABqtmObXldpPiz0YtFMo3NJv81jSVrQagwhkthUEzYFDfv/hI2FX3rP9fElxaGVs8/4ou+znpAWUjBiffZ64UjsnN3j/xONnE4ETdfEVBThzc5c4BzrHFJAQ=" },
    c: { scale: 6.94918015e-05, data: "6ZIBgA==" },
  },
  {
    mu: { scale: 5.88714714e-05, data: "sHMMdV53oHnFeXN1g3OddQx1MXWedht3/39hf2x+xniPchdyax8NHlsRjgb3BZIFmgUwBloHKQj4BwUI3AduBzcHcQYkBswFkwVQBiUH" },
    sd: { scale: 2.61981577e-05, data: "1X3/fyx/bXu3dvF1vHWbcfxvvG6Xa/ZpAGHXYJRgH2EtZ8BmOUBeOdYvsSbkJhYntSeSKUUtPS+QLRUtuCuSKW4o7ya3JYEj0yJfJ+Yq" },
    Wz: { scale: 3.44220889e-05, data: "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" },
    Uz: { scale: 3.95723944e-05, data: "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" },
    bz: { scale: 5.83724128e-05, data: "qMtqtgLlq9MMiTa8UqYV15e0XsJGurarpcCqwvHVAYC6CWTeJpTt3bnjUcjGzdqyeoGI2Fa009HA5SnV78BurA==" },
    Wr: { scale: 3.29152903e-05, data: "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" },
    Ur: { scale: 3.76707794e-05, data: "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" },
    br: { scale: 4.73282672e-05, data: "FWEdXbYkYFGIZUhe/3+HR9xlZknXb4lPSkvZPYpbzmmuS9okhFCoNelfSFc6RDdwLlhoWNo5d1SaUPhRL2CWXw==" },
    Wh: { scale: 3.04529802e-05, data: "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" },
    Uh: { scale: 4.12919303e-05, data: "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" },
    bh: { scale: 1.8604793e-05, data: "BCGRxbT+CJnMQJPPbjtHxhTjj+8Rr8Q5siaNK6sJBkPJT2blwSr7Ikr7beHgwJMX7x2HWuX+rtuvTCfrooUBgA==" },
    V: { scale: 3.60713114e-05, data: "j81RHMLmib3jMqred/ArV4b1W/nr9OfbUMi5D5ZFqxDvTXvN/SLD1BQy8SVYqwjzsQXUvGejqu5TxhnFMgD7zK4jzvD/f0HuycS5wXj+UKjCqwv9iUdLLtlS2P7hFwy9FUqh+FoEm5xeRHnI7Fr7LRwka8aOT+lM991EPPXySSY=" },
    c: { scale: 6.82825877e-05, data: "rIkBgA==" },
  },
];

// src/audio/drums.js
// Tells the kick (p) from the snare (pf) and gives the picture the one push every zoom shares.
// Hats, voices and the bass are left out: only a hit moves `Pump`, and between two hits it only falls.
var drumNets;
var DrumNet = class extends Net {
  /** One tick; writes the logarithms of the odds that a kick and that a snare has struck. */
  hear(seen, out) {
    const { input, update, forget, fresh } = this;
    const w = this.net, h = this.state;
    for (let i = 0; i < input.length; i++) input[i] = (seen[i]-w.mu[i])/w.sd[i];
    layer(update,w.bz,input,w.Wz,h,w.Uz);
    layer(forget,w.br,input,w.Wr,h,w.Ur);
    for (let j=0;j<h.length;j++) forget[j]=sigmoid(forget[j])*h[j];
    layer(fresh,w.bh,input,w.Wh,forget,w.Uh);
    for (let j=0;j<h.length;j++) h[j]+=(Math.tanh(fresh[j])-h[j])*sigmoid(update[j]);
    const { net, state } = this;
    const count = out.length;
    for (let k = 0; k < count; k += 1) {
      let sum = net.c[k];
      for (let j = 0; j < state.length; j += 1) sum += state[j] * net.V[j * count + k];
      out[k] += sum;
    }
  }
};
/** Require a fresh attack as well as a high probability. A sustained tail cannot re-arm itself. */
var Trigger = class {
  constructor(need) {
    this.need = need;
    this.reset();
  }
  reset() {
    this.armed = true;
    this.previous = this.attack = 0;
  }
  step(p, attack, adjust) {
    if (p < 0.24 || attack < 0.07) this.armed = true;
    const fresh = this.armed || p > this.previous + 0.28 || attack > this.attack + 0.58;
    this.previous = p;
    this.attack = attack;
    if (!fresh || attack < 0.23 || p + 0.09 * attack < this.need + adjust) return false;
    this.armed = false;
    return true;
  }
};
/** Beats a minute and beats a bar of what is being heard, for streams and until a song has been analysed. It looks at how sounds begin in all bands, not at the drums that were made out. */
var LivePulse = class {
  constructor() {
    this.env = new Float32Array(720);
    this.low = new Float32Array(720);
    this.body = new Float32Array(720);
    // Eight sounds a second would be too few for 215 beats a minute: twelve, for the last 24 seconds.
    this.look = new Float32Array(288 * BANDS);
    this.sum = new Float32Array(BANDS);
    this.hold = new Float64Array(181);
    this.reset();
  }
  reset() {
    this.ticks = this.looks = this.proof = this.done = this.pace = this.bpm = this.meter = this.pending = 0;
    this.hold.fill(0);
    this.sum.fill(0);
    this.bars = [0, 0, 0, 0];
    this.strokes = [];
  }
  /** One tick of the listener, sixty times a second. */
  hear(seen) {
    let all = 0, low = 0, body = 0;
    for (let b = 0; b < BANDS; b += 1) {
      const v = seen[SEEN + b];
      all += b < 6 ? 0.8 * v : v;
      if (b < 6) low += v;
      else if(b<13) body+=v;
      this.sum[b] += seen[b];
    }
    const at = this.ticks % 720;
    this.env[at] = Math.min(12, all);
    this.low[at] = Math.min(6, low);
    this.body[at] = body;
    this.ticks += 1;
    if (this.ticks % 5) return;
    const row = this.looks % 288 * BANDS;
    for (let b = 0; b < BANDS; b += 1) { this.look[row + b] = this.sum[b] / 5; this.sum[b] = 0; }
    this.looks += 1;
  }
  /** When kicks and snares came: of two paces, one twice the other, they tell which is played. */
  strike(now) {
    if (this.strokes.push(now) > 48) this.strokes.shift();
  }
  /** For each pace, the share of the last seconds that is filled by drums which follow one another at that very distance. */
  beaten(now) {
    const out = new Float32Array(181), from = now - 3, { strokes } = this;
    for (let i = 1; i < strokes.length; i += 1) {
      if (strokes[i - 1] < from) continue;
      let gap = strokes[i] - strokes[i - 1];
      // A loud stroke is timed a little otherwise than a soft one: two distances that are nearly alike count as their mean.
      const next = strokes[i + 1] - strokes[i], last = strokes[i - 1] - strokes[i - 2];
      if (Math.abs(next / gap - 1) < 0.24) gap = (gap + next) / 2; else if (Math.abs(last / gap - 1) < 0.24) gap = (gap + last) / 2;
      const mid = 70 * Math.log2(60 / gap / 54);
      for (let s = Math.max(0, Math.ceil(mid - 8)); s <= Math.min(180, mid + 8); s += 1) out[s] += gap / 3 * Math.exp(-0.5 * ((s - mid) / 3) ** 2);
    }
    return out;
  }
  alike(ring, len) {
    const w = new Float32Array(len), out = new Float32Array(272), from = this.ticks - len;
    let run = 0, p = 1e-6;
    for (let i = 0; i < len; i += 1) w[i] = ring[(from + i) % 720];
    // Only what stands out from the third of a second round it.
    const flat = w.slice();
    for (let i = -10; i < len; i += 1) {
      run += (i + 10 < len ? flat[i + 10] : 0) - (i > 10 ? flat[i - 11] : 0);
      if (i >= 0) w[i] = Math.max(0, flat[i] - run / 21);
    }
    let mean = 0;
    for (const v of w) mean += v / len;
    for (let i = 0, last = 0; i < len; i += 1) { const v = w[i] - mean; w[i] = 0.5 * (v + last); last = v; p += v * v; }
    for (let lag = 8; lag < 272 && lag < len * 0.75; lag += 1) {
      let sum = 0;
      for (let i = lag; i < len; i += 1) sum += w[i] * w[i - lag];
      out[lag] = sum / p * len / (len - lag);
    }
    return out;
  }
  // A genuine octave change has regular strikes on BOTH sides. A fill or a
  // single missed event must not dislodge the established clock.
  octaveChange(now) {
    const a=this.strokes, n=a.length;
    if(!this.pace || n<10 || now-a[n-1]>.65) return 0;
    const step=(a[n-1]-a[n-6])/5, ratio=60/(step*this.pace);
    if(!(Math.abs(ratio-2)<.09 || Math.abs(ratio-.5)<.025)) return 0;
    if(step<60/320 || step>60/70) return 0;
    let j=n-1;
    while(j>0 && Math.abs((a[j]-a[j-1])/step-1)<.11) j--;
    if(n-1-j<5 || j<4) return 0;
    // The boundary gap may straddle the transition.
    for(let i=j-1;i>=j-3;i--) if(Math.abs((a[i]-a[i-1])*this.pace/60-1)>.12) return 0;
    return 60/step;
  }
  /** Called when a reading is wanted; works twice a second at the most. */
  read(now) {
    if (this.ticks < 150 || this.ticks - this.done < 30) return this.pace && this.proof > .07 ? this : null;
    this.done = this.ticks;
    const len = Math.min(540, this.ticks), { hold } = this;
    let loud = 0;
    for (let i = this.ticks - 120; i < this.ticks; i += 1) loud += this.env[i % 720];
    if (loud <= 2) {
      this.reset();
      return null;
    }
    {
      const a = this.alike(this.env, len), b = this.alike(this.low, len), old = hold.slice(), fits = (lag) => { const i = lag | 0; return i < 271 ? 0.7 * (a[i] + (a[i + 1] - a[i]) * (lag - i)) + 0.3 * (b[i] + (b[i + 1] - b[i]) * (lag - i)) : 0; };
      const top = Math.max(...old), told = new Float32Array(181), drums = this.beaten(now);
      for (let s = 0; s < 181; s += 1) {
        const bpm = 54 * 2 ** (s / 70), lag = 3600 / bpm;
        let sum = 0, share = 0;
        for (let q = 1; q <= 4; q += 1) if (lag * q < Math.min(271, len * 0.6)) { const k = [0, 0.34, 0.26, 0.16, 0.24][q]; sum += k * fits(lag * q); share += k; }
        told[s] = share >= 0.3 ? sum / share : 0;
      }
      const most = Math.max(0.05, ...told);
      const mid=this.alike(this.body,len);
      const recent=this.strokes.length>=6 && now-this.strokes[this.strokes.length-6]<5;
      const atLag=x=>{const j=x|0;return mid[j]+(mid[j+1]-mid[j])*(x-j);};
      for (let s = 0; s < 181; s += 1) {
        const bpm = 54 * 2 ** (s / 70), wide = Math.log2(bpm / 130) / 0.8;
        // Only where the sound as a whole comes back as well: a drum before the beat makes such distances too.
        // Repeated offbeat bass can look like a second drum in the low band.
        // Require the body of the sound to recur as well, especially when alternating.
        const period=3600/bpm;
        const odd=(atLag(period)+atLag(3*period))*.5;
        const even=(atLag(2*period)+atLag(4*period))*.5;
        const conflict=s>=120 && even>.28 && odd<.58*even;
        const extra=s>=136 && recent && !conflict && odd>.66*even ?
          .32*pulseGrid(b,period,told[s],most) : 0;
        // Let a long unbroken sequence of direct hits override a stale half-time clock.
        const direct=extra>0 && drums[s]>.70 && told[s]>.08 ? .4*(drums[s]-.70)/.3 : 0;
        const played = (conflict ? 0 : .8) * drums[s] ** 2 * clamp((bpm - 95) / 20, 0, 1) * clamp((told[s] / most - 0.55) / 0.3, 0, 1);
        const near = Math.max(old[s], (old[s - 1] ?? -9) - 0.02, (old[s + 1] ?? -9) - 0.02, top - 1);
        // What was heard before fades over some six seconds.
        hold[s] = near * 0.85 + told[s] + played + extra + direct - (conflict ? .14 : 0) + 0.25 * Math.exp(-0.5 * wide * wide);
      }
      let best = 0;
      for (let s = 1; s < 181; s += 1) if (hold[s] > hold[best]) best = s;
      // Half or double the pace is close to it at all times: that alone is no reason to change.
      if (this.pace) {
        const own = Math.round(70 * Math.log2(this.pace / 54));
        let keep = clamp(own, 0, 180);
        for (let s = Math.max(0, own - 3); s <= Math.min(180, own + 3); s += 1) if (hold[s] > hold[keep]) keep = s;
        // Above 200 a minute it has to be played all the time.
        const far = Math.abs(Math.abs(best - keep) - 70) < 5 && !(keep > 132 && drums[keep] < 0.3) ? 0.12 * Math.min(8, this.ticks / 180) : 0.1;
        if (hold[best] < hold[keep] + far) best = keep;
      }
      const [x, y, z] = [hold[best - 1] ?? hold[best], hold[best], hold[best + 1] ?? hold[best]], off = y > x || y > z ? (x - z) / (2 * (x - 2 * y + z) || 1) : 0;
      const change=this.octaveChange(now);
      const bpm = change || 54 * 2 ** ((best + clamp(off, -0.5, 0.5)) / 70);
      this.proof = Math.max(this.proof * 0.985, told[best]);
      // A jump has to be seen twice.
      if (!this.pace || Math.abs(bpm / this.pace - 1) < 0.04) { this.pace += (bpm - this.pace) * (this.pace ? 0.3 : 1); this.pending = 0; }
      else if (this.pending && Math.abs(bpm / this.pending - 1) < 0.04) {
        this.pace = bpm; this.pending = 0; this.bars = [0, 0, 0, 0]; this.meter = 0;
        if(change) {
          this.hold.fill(0);
          this.hold[Math.round(70*Math.log2(change/54))]=1;
        }
      } else this.pending = bpm;
      if (this.pace) this.count();
    }
    this.bpm = this.pace;
    return this.pace && this.proof > 0.07 ? this : null;
  }
  /** Which number of beats brings the same sound back. */
  count() {
    const have = Math.min(288, this.looks), beat = 720 / this.pace, most = Math.min(16, Math.floor(have * 0.55 / beat));
    if (most < 6) return;
    const avg = new Float32Array(BANDS), from = this.looks - have, look = (i, b) => this.look[(from + i) % 288 * BANDS + b] - avg[b], sim = [0];
    for (let i = 0; i < have; i += 1) for (let b = 0; b < BANDS; b += 1) avg[b] += this.look[(from + i) % 288 * BANDS + b] / have;
    let power = 1e-6;
    for (let i = 0; i < have; i += 1) for (let b = 0; b < BANDS; b += 1) power += look(i, b) ** 2 / have;
    for (let m = 1; m <= most; m += 1) {
      const lag = m * beat, k = Math.floor(lag), f = lag - k;
      let sum = 0;
      for (let i = k + 1; i < have; i += 1) for (let b = 0; b < BANDS; b += 1) sum += look(i, b) * (look(i - k, b) * (1 - f) + look(i - k - 1, b) * f);
      sim[m] = sum / (have - k - 1) / power;
    }
    const fit = (m) => {
      let on = 0, i = 0, off = 0, j = 0;
      for (let q = 1; q <= most; q += 1) if (q % m) { off += sim[q]; j += 1; } else { on += sim[q]; i += 1; }
      return i > 1 ? on / i - off / j : 0;
    };
    const now = [fit(3), Math.max(fit(2), fit(4)), fit(5), fit(7)];
    now.forEach((v, i) => { this.bars[i] = this.bars[i] * 0.95 + v; });
    const top = this.bars.indexOf(Math.max(...this.bars)), rest = Math.max(...this.bars.filter((_, i) => i !== top), 0), need = top === 1 ? 1 : 3;
    // The rarer ones need more to go by.
    if (this.bars[top] > 0.2 * need && this.bars[top] > rest * (1 + 0.3 * need) + 0.1) this.meter = [3, 4, 5, 7][top];
    else if (this.bars[[3, 4, 5, 7].indexOf(this.meter)] < 0.05) this.meter = 0;
  }
};
var Drums = class {
  constructor() {
    drumNets ??= DRUM_WEIGHTS.map((net) => Object.fromEntries(Object.entries(net).map(([name, packed]) => [name, unpack(packed)])));
    this.nets = drumNets.map((net) => new DrumNet(net));
    this.odds = new Float32Array(2);
    this.chance = new Float32Array(2);
    this.kick = new Trigger(0.64);
    this.snare = new Trigger(0.67);
    this.pump = new Pump();
    this.pulse = new LivePulse();
    this.pace = null;
    this.reset();
  }
  reset() {
    for (const net of this.nets) net.state.fill(0);
    this.chance.fill(0);
    this.kick.reset();
    this.snare.reset();
    this.pump.reset();
    this.pulse.reset();
    this.cue = null;
    this.hint = null;
    this.clipped=this.shellPeak=0;
    this.masked=false;
    this.lastNoise=this.lastShell=Infinity;this.shellRise=false;
    this.falling=false;this.pitchHead=this.lastLow=0;
    this.tone=this.both=this.layer=false; this.fresh = this.hit = false;
    this.kind = "";
    this.wide = this.low = this.crack = this.lock = 0;
    this.edge = this.support = this.roll = this.repeat = 0;
    this.struck = [];
    this.age = 9;
    this.interval = 0.4;
  }
  hear(seen, reference) {
    if (!this.pace) this.pulse.hear(seen);
    this.odds.fill(0);
    for (const net of this.nets) net.hear(seen, this.odds);
    for (let k = 0; k < 2; k += 1) {
      const p = sigmoid(this.odds[k] / this.nets.length);
      this.chance[k] = this.fresh ? Math.max(this.chance[k], p) : p;
    }
    // Reuse Ear's positive log flux. The first 12 bands cover 36–380 Hz.
    // A pitched bass drum can start above 120 Hz before it falls into the sub.
    let sub = 0;
    for (let b = 0; b < 6; b += 1) sub += seen[SEEN + b];
    const i = SEEN;
    const punch = seen[i + 5] + seen[i + 6] + 0.65 * seen[i + 7];
    const body = seen[i + 8] + seen[i + 9] + seen[i + 10];
    const pitchDrop = smoothstep(0.66, 0.94, this.chance[0]) * smoothstep(2, 5, body);
    const low = clamp(Math.max(sub / 2, punch / 3, pitchDrop));
    // Recover absolute levels only where needed, so a lone high hat over silence
    // cannot look like a full kit after per-band normalisation.
    const bassLevel = reference ? Math.max(Math.expm1(seen[3]) * reference[3], Math.expm1(seen[5]) * reference[5]) / 9 : 1;
    const shellLevel = reference ? Math.max(Math.expm1(seen[7]) * reference[7], Math.expm1(seen[8]) * reference[8]) / 9 : 1;
    // A snare has a body and a wide crack. Isolated high-frequency hat splashes lack both.
    const mid = (seen[i + 12] + seen[i + 13]) / 2;
    const snap = Math.min(seen[i + 14], seen[i + 15]);
    const air = (seen[i + 16] + seen[i + 17]) / 2;
    const shell = seen[i + 7] + body;
    const broad = Math.min(1.6 * snap, mid + 0.42 * shell, 2 * snap + 0.12 - 0.82 * air);
    const hiss = reference ? Math.expm1(seen[17]) * reference[17] / 9 : 0;
    const wide = smoothstep(0.00085, 0.00165, hiss) * clamp(1.6 * air) * clamp(2 * (seen[i + 14] + seen[i + 15]));
    // A bright hat over an existing bass note can have a high absolute level
    // in every band. Its new energy is confined to the top few octaves.
    const topOnly = smoothstep(0.98, 1.65, air - snap) * (1 - smoothstep(0.4, 1.2, shell + punch));
    const crack = clamp(Math.max(broad, wide * (1 - topOnly)));
    const balance = smoothstep(0.065, 0.145, hiss / (shellLevel + 1e-4));
    this.wide = Math.max(wide, balance, this.fresh ? this.wide : 0);
    // A new low note alone is ambiguous. Look for a short click or a steep
    // attack across the upper bass. Thin top-heavy splashes stay on the bars.
    const click = Math.expm1(seen[13]) * reference[13] / 9;
    const tonal = Math.max(hiss, click) < 0.00010 && snap < 0.1;
    const thin = shellLevel < Math.max(0.00135, 2.05 * hiss) && (air > 0.14 || hiss > 0.00028);
    const faint = Math.max(bassLevel, shellLevel) < 0.009 && click < 0.00018;
    const pitched = hiss < 0.000038 && (shellLevel < Math.max(0.00165, 0.085 * bassLevel) || faint);
    const soft = this.falling && this.chance[0]>.65;
    const supported = soft || !thin && !pitched && (!tonal || (body > 3.2 && punch > 3.5 && this.chance[0] > 0.90));
    this.support = Math.max(supported ? 1 : 0, this.fresh ? this.support : 0);
    const edge = Math.max(Math.min(body / 1.6, punch + sub + mid), Math.min(snap * 1.8, air * 1.8), Math.min(mid * 1.4, snap * 2));
    this.edge = Math.max(this.fresh ? this.edge : this.edge * 0.48, supported ? edge : 0);
    const shellBurst = shellLevel > 0.003 && hiss > 0.00032 && snap > 0.16 && air > 0.16;
    this.repeat = Math.max(this.fresh ? this.repeat : 0, supported && shellBurst ? clamp(1.9 * Math.min(snap, air)) : 0);
    // Fall back to a steep isolated bass attack or a wide noise burst when the nets disagree.
    const thump = smoothstep(0.002, 0.008, bassLevel) * smoothstep(2, 5, sub) * (1 - smoothstep(0.1, 0.8, snap));
    const noise = smoothstep(0.45, 1.4, snap) * smoothstep(0.15, 1.1, mid) * (1 - smoothstep(1.2, 2.2, air - snap));
    if(this.chance[0]>.4) this.chance[0]=Math.max(this.chance[0], .58*thump);
    this.chance[1] = Math.max(this.chance[1], (shellBurst && shellLevel > bassLevel ? .82 : .55) * noise);
    this.shellAttack = shellLevel > .001 && shellLevel > bassLevel*.7 && snap>.18 && shell>.6;
    if(this.shellAttack && this.chance[1]>.56) this.wide=Math.max(this.wide,.5);
    // Pool ticks at low frame rates and retain one tick of evidence for a late network response.
    this.low = Math.max(bassLevel > 0.001 ? low : 0, this.low * (this.fresh ? 1 : 0.32));
    const shellPresent = shellLevel > 0.0008 && (hiss > 0.0003 || shellLevel > 0.005);
    this.crack = Math.max(shellPresent || (air < 0.1 && mid > 0.25) ? crack : 0, this.crack * (this.fresh ? 1 : 0.32));
    this.fresh = true;
  }
  /** The hits in (from, to] of a finished recording and how the picture stands at `to`. */
  follow(track, from, to) {
    this.beamTrack=track;this.beamTime=to;
    const { pump } = this;
    const a = track.upTo(Math.min(from,to));
    const b = track.upTo(to);
    let value = track.value(to);
    this.struck = [];
    for (let i = a; i < b; i += 1) {
      // A frame that comes late shows the hit all the same.
      value = Math.max(value, track.height(i) * 0.97);
      this.struck.push({ kind: track.kinds[i] & KICK ? "kick" : "snare", both: track.kinds[i] === 3, age: Math.min(0.05, to - track.at[i]), score: track.sure[i], force: track.height(i), at: track.at[i], minor: track.minor?.[i] === 1, between: track.minor?.[i] === 2 });
      pump.count += 1;
    }
    this.hit = b > a;
    this.kind = this.hit ? this.struck.some((x) => x.kind === "kick") ? "kick" : "snare" : this.kind;
    this.cue = null;
    this.hint = null;
    const last = b - 1;
    this.roll = last >= 0 && to - track.at[last] < 0.215 ? Math.min(4, track.row[last]) : 0;
    this.age = last >= 0 ? to - track.at[last] : 9;
    if (last >= 0) {
      this.confidence = track.sure[last];
      this.force = track.size[last];
      pump.weight = track.kinds[last] & KICK ? 1 : 0.74;
      pump.gap = clamp(last ? track.at[last] - track.at[last - 1] : 0.4, 0.04, 0.8);
    }
    this.rush = 0;
    const { rush } = track;
    if(rush?.length){
      let lo=0,hi=rush.length/3;
      while(lo<hi){const m=(lo+hi)>>>1;if(rush[3*m]<=to)lo=m+1;else hi=m;}
      if(lo && to<rush[3*lo-2]) this.rush=rush[3*lo-1];
    }
    pump.age = this.age;
    pump.value = pump.aim = value;
  }
  step(dt, power, sensitivity = 1, analyser = true) {
    if (this.scored) {
      this.cue = null;
      return;
    }
    this.age += dt;
    this.hit = false;
    this.rush = 0;
    if (this.age > 1.5) this.lock = 0;
    if (this.age > 0.215) this.roll = 0;
    this.both=false;
    if(this.cue) this.hint=this.cue;
    this.cue=null;
    if (this.fresh && analyser && !this.tone) this.listen(power, sensitivity);
    if (this.fresh || !analyser) this.hint=null;
    this.fresh = false;
    this.pump.step(dt);
    this.struck = this.hit ? [{ kind: this.kind, both: this.both, age: 0, score: this.confidence, force: this.pump.weight, at: NaN }] : [];
  }
  listen(power, sensitivity) {
    // Timing can lower the threshold near an established beat, never generate a hit.
    const gap = this.age;
    const beats = Math.round(gap / this.interval);
    const error = Math.abs(gap - beats * this.interval);
    const window = clamp(this.interval * 0.14, 0.035, 0.055);
    const aligned = beats >= 1 && beats <= 3 && error < window;
    const steady = clamp((this.lock - 1) / 2);
    const adjust = -0.14 * Math.log2(clamp(sensitivity, 0.5, 2)) + steady * (aligned ? -0.075 : 0.06);
    const hint=this.hint;
    const p = Math.min(1,this.chance[0]+(hint?.kind==="kick" && this.low>.45 ? .06 : 0));
    const pf = Math.min(1,this.chance[1]+(hint?.kind==="snare" && this.crack>.45 ? .06 : 0));
    const rolling = this.roll >= 2 && gap < 0.21;
    const inTime = rolling && aligned && steady > 0 && gap >= 0.06;
    const kick = this.kick.step(p, this.support ? this.low : 0, adjust + 0.08 * (1 - this.low));
    let snare = this.snare.step(pf, !this.support || this.crack < 0.45 || (this.wide < 0.025 && pf < 0.76) ? 0 : this.crack, adjust + 0.18 * (1 - this.crack) + 0.09 * (1 - this.wide));
    if (!this.support || gap < 0.061) return;
    if (this.masked && Math.max(p,pf)<.85+adjust*.35 && !(this.shellRise && pf>.72)) return;
    const shell = this.shellRise && pf>.65+adjust && pf>p+.05;
    if(this.roll && pf>.84 && pf>p+.1 && this.crack>.1 && this.edge>.32) snare=true;
    if(shell || this.shellAttack && pf>.66+adjust && this.crack>.29 && pf>p+.08) snare=true;
    // A single pitch sweep may keep the bass detector high for 100 ms.
    // Let new transients through during that time, not its falling tail.
    const rush = gap < 0.115;
    // Repeated snares can lose neural confidence after a few strikes. A new
    // wide attack at the expected time can sustain the roll, never a timer.
    const rapidSnare = rolling && !this.masked && (this.kind==="snare" || this.shellAttack) && this.repeat > (inTime ? 0.34 : 0.48) &&
      pf > (inTime ? 0.15 : 0.30) && this.crack > 0.25;
    snare ||= rapidSnare;
    const freshEdge = this.edge > (gap < 0.062 ? 0.55 : 0.25);
    const onGrid = inTime && kick && this.low > 0.48 && p > 0.38 && this.edge > 0.55;
    const accent = (freshEdge || snare && this.crack > 0.72) &&
      Math.max(p, pf) > (rolling || aligned && steady ? 0.38 : 0.61);
    if (rush && !accent && !rapidSnare && !onGrid && !shell) return;
    if (!kick && !snare) return;
    const backbeat = snare && (shell || !kick || this.wide>.48 && pf>p-.08 || pf>p+.15);

    const subHit=this.low;
    this.edge = this.low = this.crack = 0;
    this.roll = gap < 0.16 ? Math.min(4, this.roll + 1) : inTime ? Math.max(0, this.roll - 1) : 0;
    this.both=!!(this.layer && !shell && snare && kick && subHit>.55 && p>.7 && pf>.7);
    this.kind = this.both ? "kick" : backbeat ? "snare" : "kick";
    this.hit = true;
    this.age = 0;
    if (this.lock && aligned) {
      this.interval += 0.25 * (gap / beats - this.interval);
      this.lock = Math.min(4, this.lock + 1);
    } else if (this.lock > 1) {
      this.lock -= 1;
    } else if (gap >= 0.061 && gap <= 0.95) {
      this.interval = gap;
      this.lock = 1;
    }
    const confidence = clamp(this.both ? Math.min(p,pf) : backbeat ? pf : p);
    this.confidence = confidence;
    this.force = mix(0.65, 1, clamp(power));
    this.pump.hit(backbeat ? 0.8 : 1, confidence, this.force);
  }
};
/** One envelope drives the cover, the camera and the words. A new hit needs
 * headroom even if the preceding kick is still louder than the new snare. */
var Pump = class {
  constructor() {
    this.reset();
  }
  reset() {
    this.value = this.aim = this.weight = 0;
    this.age = 9;
    this.gap = 0.36;
    this.count = 0;
  }
  hit(weight, chance, force) {
    const want = weight * mix(0.74, 1, smoothstep(0.35, 0.88, chance)) * force;
    if (this.age < 0.042) {
      this.aim = Math.max(this.aim, want);
      this.weight = Math.max(this.weight, weight);
      return;
    }
    const close = 1 - smoothstep(0.11, 0.27, this.age);
    if (this.age < 0.9) this.gap = mix(this.gap, this.age, this.age < this.gap ? 0.66 : 0.34);
    // Keep a minimum *rise*, not a minimum absolute size. Limit energy in fast rolls.
    const lift = want * (0.56 - 0.18 * close) * (1 - 0.62 * this.value);
    this.aim = Math.min(1, Math.max(want * (1 - 0.18 * close), this.value + lift));
    this.weight = weight;
    this.age = 0;
    this.count += 1;
  }
  step(dt) {
    const hold = mix(0.006, 0.017, smoothstep(0.075, 0.185, this.gap));
    const fall = clamp(this.age + dt - hold, 0, dt);
    if (fall > 0 && this.age > 0) this.aim *= Math.exp(-fall / clamp(this.gap * 0.30, 0.024, 0.13));
    this.value += (this.aim - this.value) * ease(dt, this.aim > this.value ? 0.006 : 0.011);
    this.age += dt;
    if (this.value < 1e-4) this.value = 0;
  }
};
// ---------------------------------------------------------------- sections
var DOTS = "......";
var CREDIT = /^\s*[【[(（]?\s*(作词|作詞|作曲|编曲|編曲|词曲|詞曲|词|詞|曲|演唱|原唱|歌手|制作人?|製作人?|监制|監製|混音|母带|母帶|录音|錄音|和声|和聲|吉他|贝斯|鼓|出品|发行|發行|lyrics?(\s*by)?|composed(\s*by)?|composer|music(\s*by)?|arranged(\s*by)?|arranger|produced(\s*by)?|producer|mixed(\s*by)?|mastered(\s*by)?|vocals?)\s*[】\])）]?\s*[:：]/i;
var PLACEHOLDER = /^\s*[【[(（]?\s*(间奏|間奏|前奏|尾奏|纯音乐|純音樂|instrumental|music|drop|interlude|solo)\s*[】\])）]?\s*$/i;
var sungLines = (lines) => (lines || []).filter((l) => Number.isFinite(l.startTime) && /[\p{L}\p{N}]/u.test(l.fullText || "") && !PLACEHOLDER.test(l.fullText) && !CREDIT.test(l.fullText)).sort((a, b) => a.startTime - b.startTime);
/**
 * When a line stops being sung. Line-timed LRC carries no end time, so Folia writes one: the next line's start, or
 * half a second per character plus two. Both run far into the break, above all in English.
 */
function sungUntil(line, after, opt, timed = false) {
  const start = line.startTime;
  const end = Math.max(line.endTime || 0, ...(line.words || []).map((w) => w.endTime || 0));
  if (end <= start) return start + opt.hold;
  if (!opt.estimate) return end;
  // Words with times of their own say when they end. Only a last word that is stretched over a whole break is not believed.
  const last = line.words?.at(-1);
  if (timed && last?.endTime) return Math.min(end, last.startTime + 9);
  const guess = start + (line.fullText || "").length * 0.5 + 2;
  const guessed = after !== undefined && end >= after - 0.06 || Math.abs(end - guess) < 0.02;
  return guessed ? Math.min(end, start + opt.hold) : end;
}
function cuesFor(song, duration, text) {
  const ranges = [];
  const parse = (s) => /^([0-9]+:)?[0-9]+(\.\d+)?$/.test(s) ? s.split(":").reduce((n, x) => n * 60 + Number(x), 0) : NaN;
  const norm = (s) => (s || "").trim().toLowerCase();
  for (const row of (text || "").split(/[;；\n]/)) {
    const [name, cues] = row.split(/[=＝]/);
    const [title, artist] = name.split("@");
    if (!cues || !norm(title) || norm(title) !== norm(song.title) || artist && norm(artist) !== norm(song.artist)) continue;
    for (const cue of cues.split(/[,，]/)) {
      const [a, b] = cue.trim().split(/\s*[-–~～]\s*/).map(parse);
      if (a >= 0 && b - a >= 1 && a < duration) ranges.push([a, Math.min(b, duration)]);
    }
  }
  return ranges;
}
// ---------------------------------------------------------------- when
/**
 * Hears whether the drums are in at full force. On at the kick that brings them, off once they have been gone for
 * a while, so one bar of rest does not switch anything.
 */
var Pulse = class {
  constructor() {
    this.reset();
  }
  reset() {
    this.on = false;
    this.slow = 0;
    this.since = 0;
    this.away = 0;
  }
  /** The prism engine is sure this is a kick, and the low end is really under it. */
  static kick(beat, floor) {
    return beat.kick.age < 0.2 && beat.kick.known > 0.6 && beat.lowBody > beat.lowRef.peak * floor;
  }
  step(dt, beat, need) {
    this.slow += (beat.drive - this.slow) * ease(dt, 0.8);
    this.since += dt;
    if (!this.on) {
      this.away = 0;
      if (beat.drive > need && Pulse.kick(beat, 0.8)) {
        this.on = true;
        this.since = 0;
        this.slow = 0.8;
      }
      return;
    }
    // A single loud hit is not a chorus: it has to hold.
    if (this.since > 1 && this.since < 1.4 && this.slow < 0.77) this.on = false;
    this.away = this.slow < Math.min(0.7, need - 0.12) ? this.away + dt : 0;
    if (this.away > 0.9) this.on = false;
  }
};
// ---------------------------------------------------------------- how
var settle = (x) => 1 - (1 - clamp(x)) ** 3;
var ease5 = (x) => {
  x = clamp(x);
  return x * x * x * (10 + x * (6 * x - 15));
};
/** A value on its way somewhere. Taking a new goal starts from wherever it is. */
var Glide = class {
  constructor(value = 0) {
    this.value = this.from = this.goal = value;
    this.age = this.time = 0;
  }
  to(goal, time, curve = ease5) {
    if (goal === this.goal) return;
    this.from = this.value;
    this.goal = goal;
    this.age = 0;
    this.time = time;
    this.curve = curve;
  }
  step(dt) {
    if (this.value === this.goal) return this.value;
    this.age += dt;
    this.value = this.age >= this.time ? this.goal : this.from + (this.goal - this.from) * this.curve(this.age / this.time);
    return this.value;
  }
};

// ---------------------------------------------------------------- the words
/** Many LRC files carry the translation inside the line: "Lost forever (翻译：永远失去)". */
var INLINE = /\s*[（(【\[]\s*(?:翻译|翻譯|译|譯|译文|中译|translation|trans)\s*[:：]\s*(.+?)\s*[）)】\]]\s*$/i;
var IDEOGRAPH = /[\u2e80-\u9fff\u3040-\u30ff\uf900-\ufaff\uff66-\uff9d\u{20000}-\u{3ffff}]/u;
var LETTER = /[\p{L}\p{N}]/u;
var OPENING = /^[([{（【「『《〈“‘"'¿¡]+$/;
var weightOf = (text) => {
  let sum = 0;
  for (const c of text) sum += IDEOGRAPH.test(c) ? 1.9 : /\s/.test(c) ? 0.35 : 1;
  return sum;
};
var wordCutter = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(void 0, { granularity: "word" }) : null;
/** Words as a reader sees them: Chinese and Japanese cut into words, punctuation kept with its word. */
var cutWords = (text) => {
  const pieces = wordCutter ? Array.from(wordCutter.segment(text), (s) => [s.segment, s.index]) : Array.from(text.matchAll(/\S+/g), (m) => [m[0], m.index]);
  const out = [];
  let lead = null;
  for (const [piece, at] of pieces) {
    if (!piece.trim()) {
      if (out.length) out.at(-1).open = false;
      continue;
    }
    const last = out.at(-1);
    if (!LETTER.test(piece)) {
      if (OPENING.test(piece) && !(last?.open && /^['"’]$/.test(piece))) lead = lead ?? at;
      else if (last) {
        last.text = text.slice(last.at, at + piece.length);
        last.end = at + piece.length;
      }
      continue;
    }
    // "rock-n-roll", "24/7": still one word to the eye.
    if (last?.open && !IDEOGRAPH.test(piece) && !LETTER.test(last.text.at(-1))) {
      last.end = at + piece.length;
      last.text = text.slice(last.at, last.end);
      continue;
    }
    const from = lead ?? at;
    lead = null;
    out.push({ text: text.slice(from, at + piece.length), at: from, end: at + piece.length, open: true });
  }
  return out;
};
/** Folia spreads the words of a line-timed LRC evenly; real word timing never is. */
/** A pause between two words: nobody writes that by spreading them evenly. */
var paused = (line) => (line.words ?? []).some((w, i, all) => i && w.startTime - all[i - 1].endTime > 0.08);
var evenlySpread = (lines) => {
  // Folia says so itself, where it hands the mark on.
  if (lines.length && lines.every((l) => l.estimatedWordTiming)) return true;
  let even = 0;
  let seen = 0;
  for (const { words = [] } of lines) {
    if (words.length < 3) continue;
    seen += 1;
    const spans = words.map((w) => w.endTime - w.startTime);
    const rates = words.map((w, i) => spans[i] / Math.max(1, w.text.trim().length));
    const flat = (list) => {
      const mean = list.reduce((a, b) => a + b, 0) / list.length;
      return list.every((x) => Math.abs(x - mean) < mean * 0.03);
    };
    // What Folia gives a word of a line-timed LRC; the last word may be cut short.
    const shares = words.map((w, i) => !LETTER.test(w.text) || w.text.trim().length === 1 && !IDEOGRAPH.test(w.text) ? 0 : spans[i] / (IDEOGRAPH.test(w.text) ? 1 : 1 + w.text.trim().length * 0.15)).slice(0, -1).filter((x) => x > 0);
    if (flat(spans) || flat(rates) || shares.length > 1 && flat(shares)) even += 1;
  }
  return seen ? even / seen > 0.7 : !lines.some(paused);
};
/** Lines ready to be set: { start, until, text, translation, words: [{ text, from, to, cjk }] }. */
var readLines = (source, opt) => {
  const lines = sungLines(source);
  const guessed = evenlySpread(lines);
  return lines.map((line, i) => {
    const next = lines[i + 1]?.startTime;
    const full = line.fullText;
    const inline = INLINE.exec(full);
    const text = (inline ? full.slice(0, inline.index) : full).trim() || full.trim();
    const shift = Math.max(0, full.indexOf(text));
    const start = line.startTime;
    let until = Math.max(start + 0.4, sungUntil(line, next, opt, !guessed));
    const words = cutWords(text);
    if (!words.length) words.push({ text, at: 0, end: text.length });
    // When each letter is sung. The timed words come with or without the spaces between them, so each is looked up in the line.
    const clock = [];
    let seek = 0;
    for (const w of line.words || []) {
      const piece = w.text.trim();
      if (!piece) continue;
      const at = full.indexOf(piece, seek);
      if (at < 0) continue;
      seek = at + piece.length;
      for (let k = 0; k < piece.length; k += 1) clock[at + k] = [mix(w.startTime, w.endTime, k / piece.length), mix(w.startTime, w.endTime, (k + 1) / piece.length)];
    }
    for (const w of words) {
      const own = clock.slice(w.at + shift, w.end + shift).filter(Boolean);
      w.from = own.length ? own[0][0] : NaN;
      w.to = own.length ? own.at(-1)[1] : NaN;
    }
    // A word without a time of its own starts where the one before it ends.
    words.forEach((w, i) => {
      if (!Number.isFinite(w.from)) w.from = i ? words[i - 1].to : start;
      if (!Number.isFinite(w.to)) w.to = words.slice(i + 1).find((x) => Number.isFinite(x.from))?.from ?? until;
      w.to = Math.max(w.from + 0.08, w.to);
    });
    if (guessed && !paused(line)) {
      // Only the line has a time. About how long it takes to sing this much, but never later than Folia's own effects.
      const wanted = 0.5 + 0.17 * weightOf(text);
      const span = Math.min(until - start, Math.max(wanted, (until - start) * 0.62)) * 0.92;
      const total = weightOf(text) || 1;
      for (const w of words) {
        w.from = Math.min(w.from, start + span * weightOf(text.slice(0, w.at)) / total);
        w.to = Math.max(w.from + 0.08, Math.min(w.to, start + span * weightOf(text.slice(0, w.end)) / total));
      }
    }
    for (const w of words) {
      w.text = w.text.trim();
      w.cjk = IDEOGRAPH.test(w.text);
      delete w.open;
    }
    const translation = (line.translation || inline?.[1] || "").trim();
    return { index: i, start, until, next, text, translation: translation === text ? "" : translation, words, chorus: line.isChorus === true, timed: Boolean(line.words?.length) && (!guessed || paused(line)) };
  });
};
var seedOf = (text) => {
  let h = 2166136261;
  for (const c of String(text ?? "")) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return h >>> 0;
};
var dice = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = a + 0x6d2b79f5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
};

/** One word, drawn once at its size and then only moved: white ink with a halo, dark ink, and the two colour ghosts. */
var Ink = class {
  constructor(scale) {
    this.scale = scale;
    this.made = new Map();
    this.widths = new Map();
    this.area = 0;
  }
  font(size, weight = this.weight) {
    return `${weight} ${this.stretch ?? ""}${size}px ${this.family}`;
  }
  style(family, weight) {
    if (family === this.family && weight === this.weight) return;
    this.family = family;
    this.weight = weight;
    this.clear();
  }
  measure(text, size, weight = this.weight) {
    const key = weight + "\n" + text;
    let width = this.widths.get(key);
    if (width === undefined) {
      const g = measurer();
      g.font = this.font(100, weight);
      width = g.measureText(text).width / 100;
      if (this.widths.size >= 4096) this.widths.clear();
      this.widths.set(key, width);
    }
    return width * size;
  }
  /** Where each letter of a sprite begins and ends, so that letters can move one by one. */
  letters(s, text, size) {
    if (s.cuts) return s.cuts;
    // Scripts that join their letters move as whole words.
    const pieces = /[\u0590-\u08ff\u0900-\u0dff]/.test(text) ? [text] : graphemes(text);
    const g = measurer();
    g.font = this.font(100);
    const k = size / 100;
    let sum = "";
    const marks = [0];
    for (const piece of pieces) {
      sum += piece;
      marks.push(g.measureText(sum).width * k);
    }
    s.cuts = pieces.map((_, i) => [i ? s.pad + marks[i] : 0, i < pieces.length - 1 ? s.pad + marks[i + 1] : s.w]);
    return s.cuts;
  }
  clear() {
    for (const s of this.made.values()) s.canvas.width = s.canvas.height = 1;
    this.made.clear();
    this.widths.clear();
    this.area = 0;
  }
  has(text, size, kind) {
    return this.made.has(`${text}\n${Math.round(size * 10)}\n${kind}\n${this.weight}`);
  }
  /** kind: "lit", "dark", "line" or a colour. */
  get(text, size, kind = "lit", weight = this.weight) {
    const key = `${text}\n${Math.round(size * 10)}\n${kind}\n${weight}`;
    let s = this.made.get(key);
    if (s) {
      this.made.delete(key);
      this.made.set(key, s);
      return s;
    }
    const pad = Math.ceil(size * (kind === "lit" ? 0.42 : kind === "glow" || kind === "ember" ? 0.95 : 0.2)) + 6;
    const width = this.measure(text, size, weight);
    const w = width + pad * 2;
    const h = size * 1.3 + pad * 2;
    const k = Math.min(this.scale, 3200 / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(w * k));
    canvas.height = Math.max(1, Math.ceil(h * k));
    const g = canvas.getContext("2d");
    g.scale(k, k);
    g.font = this.font(size, weight);
    g.textBaseline = "alphabetic";
    const y = pad + size * 1.0;
    if (kind === "line") {
      g.strokeStyle = "#fff";
      g.lineWidth = Math.max(1.2, size * 0.008);
      g.lineJoin = "round";
      g.strokeText(text, pad, y);
    } else if (kind === "lit") {
      // A soft dark bed first, so that white words hold on a bright cover.
      g.shadowColor = "rgba(3,5,20,0.8)";
      g.shadowBlur = size * 0.34 * k;
      g.fillStyle = "#fff";
      g.fillText(text, pad, y);
      g.shadowColor = "rgba(225,235,255,0.55)";
      g.shadowBlur = size * 0.16 * k;
      g.fillText(text, pad, y);
    } else if (kind === "glow" || kind === "ember") {
      // Light only, laid under or over the white word: two soft rims, no letters of its own.
      const [near, far] = kind === "glow" ? ["rgba(255,244,214,0.95)", "rgba(255,214,140,0.8)"] : ["rgba(255,92,106,0.55)", "rgba(190,24,44,0.6)"];
      g.fillStyle = near;
      g.shadowOffsetX = (w + 40) * k;
      for (const [blur, colour] of [[0.62, far], [0.3, far], [0.12, near]]) {
        g.shadowBlur = size * blur * k;
        g.shadowColor = colour;
        g.fillText(text, pad - w - 40, y);
      }
    } else {
      g.fillStyle = kind === "dark" ? "#070a1c" : kind;
      g.fillText(text, pad, y);
    }
    // The ink's middle sits at 0.36 em above the baseline for capitals and ideographs alike.
    s = { canvas, w, h, pad, width, mid: pad + size * 0.64, cuts: null };
    this.made.set(key, s);
    this.area += canvas.width * canvas.height;
    // Kept by the memory they take: 28 million pixels are about 110 MB.
    while (this.area > (this.limit??28e6) && this.made.size > 24) {
      const [old, first] = this.made.entries().next().value;
      this.area -= first.canvas.width * first.canvas.height;
      first.canvas.width = first.canvas.height = 1;
      this.made.delete(old);
    }
    return s;
  }
};
// ---- where the prism may take the whole screen
/** Lines that follow each other closely are one phrase. `end` is about when its last word is over, `until` when it is over for certain. */
function phrases(lines, starts, opt, timed) {
  const out = [];
  for (const line of lines) {
    const after = starts.find((s) => s > line.startTime + 1e-3), until = sungUntil(line, after, opt, timed), text = (line.fullText || "").replace(INLINE, "");
    // Where only the start of a line is known: how long it takes to sing this much.
    const end = timed || !opt.estimate ? until : Math.min(until, line.startTime + 0.6 + 0.15 * weightOf(text)), last = out.at(-1);
    if (last && line.startTime - last.end < 3.5) {
      if (line.startTime - last.at > 0.05) last.count += 1;
      last.at = line.startTime;
      last.end = Math.max(last.end, end);
      last.until = Math.max(last.until, until);
      last.sung += end - line.startTime;
    } else out.push({ from: line.startTime, at: line.startTime, end, until, count: 1, sung: end - line.startTime });
  }
  return out;
}
/** Seconds of singing between two moments. */
var sungWithin = (list, from, to) => list.reduce((sum, p) => {
  const part = Math.min(to, p.end) - Math.max(from, p.from);
  return part > 0 ? sum + part * Math.min(1, p.sung / Math.max(0.1, p.end - p.from)) : sum;
}, 0);
/**
 * { from, to, sure, bridged, first, drop }. `sure` ones were asked for by name and skip the "is there enough time left"
 * question; `bridged` ones go on under words, which then stand on top; `first` is where the first of these begins.
 */
function sections(ctx, opt, force = null) {
  const duration = ctx.getDuration() || Infinity, cues = cuesFor(ctx.song || {}, duration, opt.cues);
  if (cues.length) return join(cues.map(([from, to]) => ({ from, to, sure: true })));
  const lines = sungLines(ctx.lines);
  if (!lines.length) return [];
  const starts = (ctx.lines || []).filter((l) => l.fullText !== DOTS && Number.isFinite(l.startTime)).map((l) => l.startTime).sort((a, b) => a - b);
  const timed = !evenlySpread(lines), sung = phrases(lines, starts, opt, timed), heard = opt.chorus !== "words" ? force : null, found = [];
  if (opt.autoGap) {
    // Rests between the phrases; one with full music under it need not be as long.
    const rests = [], hot = (r) => heard ? heard.hot(r.from, r.to) >= 0.6 : false;
    if (opt.edges) rests.push({ from: 0, to: sung[0].from, after: -1 });
    sung.forEach((p, i) => {
      const to = sung[i + 1]?.from ?? (opt.edges && Number.isFinite(duration) ? duration : null);
      if (to !== null) rests.push({ from: Math.min(p.until, to), to, after: i });
    });
    for (let i = 0; i < rests.length; i += 1) {
      const range = { from: rests[i].from, to: rests[i].to };
      let j = i, words = 0;
      // Rest, a few words, rest: the words were thrown into the break, and the picture goes on under them.
      while (j + 1 < rests.length) {
        const a = rests[j], b = rests[j + 1], p = sung[b.after], long = p.end - p.from, left = p.from - a.from, right = b.to - p.end, full = hot(a) && hot(b);
        if (p.count > (full ? 4 : 3) || long > (full ? 9 : timed ? 5 : 6.5) || Math.min(left, right) < (full ? 2.5 : 4) || Math.max(left, right) < (full || long <= 2.5 ? 6 : opt.gap)) break;
        if (words + long > (full ? 0.5 : 0.35) * (b.to - range.from)) break;
        words += long;
        j += 1;
        range.to = b.to;
        range.first ??= p.from;
        range.bridged = true;
      }
      const long = range.to - range.from;
      if (long >= opt.gap || long >= Math.min(opt.gap, 6) && hot(range)) found.push({ ...range, hot: hot(range) });
      i = j;
    }
  }
  if (heard && opt.autoGap) for (const drop of heard.drops) {
    // The music comes in at full force. How long it stays there, short breaths left out.
    let end = drop + 4;
    while (end < duration && heard.hot(end, end + 3) >= 0.4) end += 1;
    if (end - drop < 8) continue;
    // Words all the way through are a sung chorus: that one belongs to the lyrics, unless the listener wants every one.
    const share = sungWithin(sung, drop, end) / (end - drop);
    if (opt.chorus !== "always" && share > 0.55) continue;
    const next = sung.find((p) => p.from >= end - 1.5), inside = lines.filter((l) => l.startTime > drop - 1.2 && l.startTime < (next?.from ?? duration) - 1e-3);
    let to = next?.from ?? duration;
    // A phrase that goes on into the next part takes the words back with its first line there.
    const late = lines.find((l) => l.startTime >= end - 1.5);
    if (late && late.startTime < to) to = late.startTime;
    if (!Number.isFinite(to)) to = end;
    const range = { from: drop - 0.1, to, drop, hot: true };
    const first = inside.find((l) => l.startTime < to - 1e-3);
    if (first) Object.assign(range, { bridged: true, first: first.startTime });
    // Never more than a breath before it: a rest that leads up to the drop begins with it.
    for (let i = found.length - 1; i >= 0; i -= 1) {
      const other = found[i];
      if (other.to <= range.from || other.from >= range.to) continue;
      if (other.from < drop - 8) {
        // A long quiet break of its own is already open when the drop comes.
        range.from = other.from;
        delete range.drop;
      } else if (other.from < range.from) range.from = other.from;
      range.to = Math.max(range.to, other.to);
      if (other.first !== undefined) range.first = Math.min(range.first ?? Infinity, other.first);
      range.bridged ||= other.bridged;
      found.splice(i, 1);
    }
    found.push(range);
  }
  found.sort((a, b) => a.from - b.from);
  // Sing, rest, sing, rest: a short verse between two breaks stays with the lyrics, unless the break is long or the music full.
  const kept = [];
  for (const gap of found) {
    const before = kept.at(-1);
    if (before && gap.from - before.to < opt.rest && gap.to - gap.from < opt.gap * 1.5 && !gap.hot && !gap.bridged) continue;
    kept.push(gap);
  }
  return join(kept);
}
function join(ranges) {
  const merged = [];
  for (const range of ranges.sort((a, b) => a.from - b.from)) {
    const prev = merged.at(-1);
    if (prev && range.from <= prev.to + 0.5) {
      prev.to = Math.max(prev.to, range.to);
      prev.sure = prev.sure || range.sure;
      prev.first ??= range.first;
      prev.drop ??= range.drop;
      prev.bridged ||= range.bridged;
    } else merged.push({ ...range });
  }
  return merged;
}
// ---- how a word appears. All of it is light, glass and turning faces, like the picture.
//   flip     a card opens and turns over like a page of a billboard; the letter is on its other side
//   slats    the word turns in upright slats, like a billboard with three faces: first in colour, then in white
//   sweep    a slanted light runs over the word and leaves it written
//   refract  three colours come together into white
//   beam     a hair of light stands up and opens into the letter
//   glide    letters come in along the slant, one after the other, and slow down into their place
// All of them only slow down: nothing swings past its place, nothing is stretched.
var ENTER = ["flip", "sweep", "glide", "refract", "beam"];
var ENTER_BIG = ["flip", "slats", "flip", "refract", "slats", "sweep"];
var LEAD = 0.13;
/** How far a slanted edge moves sideways for one unit down: the background line's own slope. */
var SLOPE = 0.62;
/** Seconds from the first letter to the last, and for one letter. A word can be read a moment after it is sung, whatever its entrance. */
var pace = (it) => {
  const n = Math.max(1, it.word.text.length), time = it.word.to - it.word.from;
  const sung = clamp(time, 0.1, 0.085 * n) * 0.8, each = 0.46 * clamp(time / 0.3, 0.6, 1);
  const k = Math.min(1, (LEAD + (it.key ? 0.17 : 0.1)) / (sung * (n - 1) / n + each * 0.5));
  return { sung: sung * k, each: each * Math.max(k, 0.62) };
};
/** Keeps what is between two slanted edges; `a` and `b` are where they cross the middle of the line. */
var between = (g, a, b, size) => {
  const up = size * 1.2, lean = up * SLOPE;
  g.beginPath();
  g.moveTo(a - lean, -up);
  g.lineTo(b - lean, -up);
  g.lineTo(b + lean, up);
  g.lineTo(a + lean, up);
  g.closePath();
  g.clip();
};
/** The card is paper white. */
var CARD = [0.97, 0.98, 1];
/** A colour with only part of its light. */
var mixed = ([r, g, b], light) => `rgb(${Math.round(255 * r * light)},${Math.round(255 * g * light)},${Math.round(255 * b * light)})`;
var Entrance = {
  /** The whole word under a slanted light: accent and glow run ahead, white stays. */
  sweep(g, s, it, p, alpha, [first, second]) {
    const reach = s.w / 2 + it.size * 0.8, front = mix(-reach, reach + it.size * 0.5, 1 - (1 - p) ** 2), band = it.size * 0.24;
    for (const [sprite, a, b] of [[s, -reach * 2, front - band * 2], [second, front - band * 2, front - band], [first, front - band, front]]) {
      g.save();
      between(g, a, b, it.size);
      g.globalAlpha = alpha;
      g.drawImage(sprite.canvas, -sprite.w / 2, -sprite.mid, sprite.w, sprite.h);
      g.restore();
    }
  },
  /** Upright slats, each a prism that turns by one face: what leaves gets narrower while what comes gets wider, so there is never a hole. */
  slats(g, s, it, p, alpha, [first]) {
    const n = clamp(Math.round(s.width / it.size * 5), 6, 26), left = s.pad, wide = s.width / n, k = s.canvas.width / s.w, q = first.canvas.width / first.w, turn = (x) => x < 0.5 ? 4 * x ** 3 : 1 - 4 * (1 - x) ** 3;
    // The part [a, b] of slat i, squeezed into [from, to] of its width.
    const face = (sprite, scale, i, from, to, light) => {
      if (to - from < 0.01) return;
      const edge = sprite === s ? s.pad * 0.6 : first.pad * 0.6, a = (i ? 0 : -edge), b = wide + (i < n - 1 ? 0 : edge), x = left + wide * i, shift = sprite.pad - s.pad;
      g.globalAlpha = alpha * light;
      g.drawImage(sprite.canvas, (x + shift + a) * scale, 0, (b - a) * scale, sprite.canvas.height, x - s.w / 2 + a + (b - a) * from, -sprite.mid, (b - a) * (to - from) + 0.3, sprite.h);
    };
    for (let i = 0; i < n; i += 1) {
      const t = clamp((p - 0.42 * i / n) / 0.58), one = turn(clamp(t / 0.5)), two = turn(clamp((t - 0.36) / 0.64));
      if (one > two) face(first, q, i, two, one, 0.45 + 0.55 * one);
      face(s, k, i, 0, two, 0.5 + 0.5 * two);
    }
  },
  /** One letter. `draw(sprite, dx, y0, y1, across, depth)` paints its slice of a sprite; turned out of the plane if `across` is below 1. */
  letter(g, enter, p, size, alpha, tints, draw, wide, force) {
    const e = 1 - (1 - p) ** 4;
    g.globalAlpha = alpha * clamp(p * 5);
    if (enter === "flip") {
      // One steady turn that only slows down: edge on, the card, edge on, the letter.
      const angle = Math.PI * 1.5 * (1 - (1 - p) ** 2.4), across = Math.sin(angle), depth = Math.cos(angle) * 0.17, half1 = Math.max(1, wide * 0.56);
      if (angle < Math.PI) {
        const w = half1 * across, a = size * 0.53 / (1 - depth), b = size * 0.53 / (1 + depth);
        g.globalAlpha = alpha;
        g.fillStyle = mixed(tints.card, 0.35 + 0.65 * across);
        g.beginPath();
        g.moveTo(-w, -a);
        g.lineTo(w, -b);
        g.lineTo(w, b);
        g.lineTo(-w, a);
        g.fill();
        return;
      }
      g.globalAlpha = alpha * (0.45 + 0.55 * -across);
      draw(null, 0, -9, 9, -across, -depth);
    } else if (enter === "glide") {
      const far = (1 - e) * size * 0.62 * force;
      g.globalAlpha = alpha * smoothstep(0, 0.45, p);
      g.translate(far * SLOPE, far);
      draw(null, 0);
    } else if (enter === "beam") {
      const open = clamp((p - 0.24) / 0.76), w = 1 - (1 - open) ** 4;
      if (open < 0.6) {
        const h = size * 1.5 * (1 - (1 - clamp(p / 0.24)) ** 3) * (1 - open / 0.6);
        g.globalAlpha = alpha;
        g.fillStyle = "#fff";
        g.fillRect(-Math.max(1, size * 0.014), -h / 2, Math.max(2, size * 0.028), h);
      }
      if (open <= 0) return;
      g.scale(Math.max(0.02, w), 1);
      draw(null, 0);
    } else {
      const slip = (1 - e) * size * 0.75 * force;
      g.globalCompositeOperation = "lighter";
      g.globalAlpha = alpha * clamp(p * 6) * (1 - 0.4 * p);
      draw(tints[0], -slip);
      draw(tints[1], slip);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = alpha * smoothstep(0.12, 0.6, p);
      draw(null, 0);
    }
  }
};
// ---- the storyboard: words set as posters on one large sheet, with a camera that follows the singing
var SMALL = new Set("a an the and or but of to in on at by for from with as is are was were be been am i you he she it we they me my your his her its our their him them us that this these those so if then than just not no do does did don't i'm you're it's we're i'll i've 的 了 在 是 我 你 他 她 它 们 我们 你们 他们 和 与 也 都 就 还 这 那 着 过 吧 吗 呢 啊 不 有 会 要 の は が を に で と も へ な だ て".split(" "));
var plain = (text) => text.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
var RED = "#dc4656";
var keyOf = (words) => {
  if (words.mood) return words.length - 1;
  let best = 0;
  let score = -1;
  words.forEach((w, i) => {
    const s = weightOf(plain(w.text)) * (SMALL.has(plain(w.text)) ? 0.25 : 1) + i * 0.02;
    if (s > score) {
      score = s;
      best = i;
    }
  });
  return best;
};
/** A line too long for one poster becomes two. */
var paginate = (line) => {
  const { words } = line;
  if (words.length < 5 || weightOf(line.text) <= 34 && words.length <= 9) return [words];
  const total = weightOf(line.text);
  let sum = 0;
  let cut = 0;
  let best = Infinity;
  words.forEach((w, i) => {
    sum += weightOf(w.text) + 0.35;
    if (i < 1 || i > words.length - 3) return;
    const cost = Math.abs(sum / total - 0.5) - (/[,，、。.!！?？;；]$/.test(w.text) ? 0.2 : 0);
    if (cost < best) {
      best = cost;
      cut = i + 1;
    }
  });
  return [words.slice(0, cut), words.slice(cut)];
};
var SPACE = 0.27;
/** Splits words into `count` rows of about the same width. */
var rowsOf = (words, wide, count) => {
  const goal = wide.reduce((a, b) => a + b, 0) / count;
  const rows = [[]];
  let sum = 0;
  words.forEach((_, i) => {
    const left = words.length - i;
    if (rows.at(-1).length && rows.length < count && (sum + wide[i] / 2 > goal * rows.length || left <= count - rows.length)) rows.push([]);
    rows.at(-1).push(i);
    sum += wide[i];
  });
  return rows;
};
var compose = (words, ink, area, roll, last) => {
  const [ax, ay, aw, ah] = area;
  const unit = words.map((w) => ink.measure(w.text, 1));
  const key = keyOf(words);
  const n = words.length;
  const items = [];
  const put = (i, x, y, size, more) => items.push({ word: words[i], x, y, size, turn: 0, width: unit[i] * size, key: i === key, ...more });
  const row = (list, x, y, size) => {
    let pen = x;
    for (const i of list) {
      put(i, pen + unit[i] * size / 2, y, size);
      pen += (unit[i] + (words[i].cjk && words[i + 1]?.cjk ? 0.06 : SPACE)) * size;
    }
  };
  const widthOf = (list) => list.reduce((a, i, k) => a + unit[i] + (k < list.length - 1 ? words[i].cjk && words[i + 1]?.cjk ? 0.06 : SPACE : 0), 0);
  const stack = (list, x, y, width, most, justify) => {
    const count = list.length <= 1 ? 1 : list.length <= 4 ? 2 : list.length <= 7 ? 3 : 4;
    const rows = rowsOf(list.map((i) => words[i]), list.map((i) => unit[i] + SPACE), count).map((r) => r.map((k) => list[k]));
    let pen = y;
    for (const r of rows) {
      const natural = widthOf(r);
      const size = clamp(width / natural, 30, most);
      const slack = width - natural * size;
      pen += size * 0.56;
      row(r, x + slack * justify, pen, size);
      pen += size * 0.56;
    }
    return pen - y;
  };
  const others = words.map((_, i) => i).filter((i) => i !== key);
  let kind = last;
  const big = clamp(aw * 0.72 / unit[key], 60, 190);
  // A banner whose small rows would be too small to read is no banner.
  const thin = Math.max(widthOf(others.filter((i) => i < key)), widthOf(others.filter((i) => i > key)));
  if (kind === "banner" && thin > 0 && unit[key] * big * 0.86 / thin < 42) kind = "stack";
  if (kind === "banner") {
    const size = big;
    const before = others.filter((i) => i < key);
    const after = others.filter((i) => i > key);
    const wide = unit[key] * size;
    put(key, 0, 0, size);
    const small = (list) => clamp(wide * 0.86 / Math.max(widthOf(list), 0.1), 26, size * 0.42);
    if (before.length) {
      const s = small(before);
      row(before, -wide / 2 + size * 0.03, -size * 0.52 - s * 0.62, s);
    }
    if (after.length) {
      const s = small(after);
      row(after, wide / 2 - widthOf(after) * s - size * 0.03, size * 0.52 + s * 0.62, s);
    }
  } else if (kind === "pillar") {
    const tall = ah * 0.92;
    const side = key < n / 2 ? -1 : 1;
    const room = aw * 0.56;
    if (words[key].cjk && Array.from(words[key].text).length > 1) {
      // Ideographs stand upright, one below the other.
      const chars = Array.from(words[key].text);
      const size = Math.min(150, tall / (chars.length * 1.06));
      chars.forEach((c, k) => {
        const from = mix(words[key].from, words[key].to, k / chars.length);
        items.push({ word: { text: c, from, to: mix(words[key].from, words[key].to, (k + 1) / chars.length), cjk: true }, x: side * (room / 2 + size * 0.72), y: (k - (chars.length - 1) / 2) * size * 1.06, size, turn: 0, width: size, key: true });
      });
    } else {
      const size = clamp(tall / unit[key], 50, 150);
      put(key, side * (room / 2 + size * 0.66), 0, size, { turn: side * Math.PI / 2 });
    }
    const high = stack(others, 0, 0, room, 104, side < 0 ? 0 : 1);
    for (const it of items) if (!it.key) {
      it.x -= room / 2;
      it.y -= high / 2;
    }
  } else if (kind === "couplet") {
    // Balanced phrase rows share an axis and one typographic rhythm.
    const count = n >= 7 && widthOf(words.map((_, i) => i)) > 16 ? 3 : 2;
    const rows = rowsOf(words, unit.map((u) => u + SPACE), count);
    const emphasis = rows.map((r) => r.includes(key) ? 1.18 : 1);
    const natural = Math.max(...rows.map((r, i) => widthOf(r) * emphasis[i]));
    const size = Math.min(132, aw * 0.83 / Math.max(0.1, natural), ah * 0.89 / (emphasis.reduce((a, b) => a + b, 0) * 1.24));
    const axis = roll() < 0.48 ? 0 : 0.5;
    let pen = 0;
    rows.forEach((r, i) => {
      const own = size * emphasis[i];
      const w = widthOf(r) * own;
      pen += own * 0.56;
      row(r, -w * axis, pen, own);
      pen += own * 0.68;
    });
  } else if (kind === "stairs") {
    const count = Math.min(4, Math.ceil(n / 2));
    const rows = rowsOf(words, unit.map((u) => u + SPACE), count);
    const down = roll() < 0.5 ? 1 : -1;
    let pen = 0;
    rows.forEach((r, k) => {
      const size = Math.min(aw * 0.66 / widthOf(r), r.includes(key) ? 118 : 66);
      pen += size * 0.56;
      row(r, down * k * aw * 0.085, pen, size);
      pen += size * 0.56;
    });
  } else stack(words.map((_, i) => i), 0, 0, aw * mix(0.6, 0.84, roll()), 150, roll() < 0.6 ? 0 : 1);
  // Into the area, whole.
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const it of items) {
    const [hw, hh] = it.turn ? [it.size * 0.5, it.width / 2] : [it.width / 2, it.size * 0.5];
    x0 = Math.min(x0, it.x - hw);
    x1 = Math.max(x1, it.x + hw);
    y0 = Math.min(y0, it.y - hh);
    y1 = Math.max(y1, it.y + hh);
  }
  const fit = Math.min(1, aw / (x1 - x0), ah / (y1 - y0));
  const width = (x1 - x0) * fit;
  const height = (y1 - y0) * fit;
  const at = [0, 0.5, 1][Math.floor(roll() * 3)];
  const ox = ax + (aw - width) * at;
  const oy = ay + (ah - height) * mix(0.35, 0.65, roll());
  for (const it of items) {
    it.x = ox + (it.x - x0) * fit;
    it.y = oy + (it.y - y0) * fit;
    it.size *= fit;
    it.width *= fit;
  }
  items.sort((a, b) => a.word.from - b.word.from);
  return { kind, items, box: [ox, oy, width, height] };
};
// ---------------------------------------------------------------- feeling: the word a line ends on
var DARK = new Set("pain hopeless alone lonely loneliness broken heartbroken misery despair sorrow grief agony numb empty shattered suffering hurt hurting tears dying helpless worthless lifeless crying 绝望 痛苦 心碎 孤独 崩溃 悲伤 泪水 絶望 孤独 痛み 涙".split(" "));
var BRIGHT = new Set("hope hopeful light sunlight sunshine heaven alive paradise miracle shine dawn sunrise 希望 光芒 阳光 天堂 奇迹 黎明 光 奇跡 夜明け".split(" "));
var DENIED = /\b(not|no|never|none|nothing|nobody|without|neither|nor|cannot|\w+n['’]?t|less|hardly|barely|isnt|aint|dont|wont|cant)\b/i;
var LOST = /\b(lost|lose|losing|loses|gave up|give up|giving up|gone|over|end|ended|past|away from|free from|instead of|out of|kill|killed|steal|stole|if|like)\b/i;
var DENIED_CJK = /[不没無无别莫未]|没有|失去|ない|失/;
/**
 * Which lines end on a word that carries the feeling: Map of line index to { kind, room }. Careful on purpose:
 * a line that denies the word, asks, or runs on into the next one stays as it is, and so does one with no time for it.
 */
var feelings = (lines) => {
  const found = new Map();
  let last = -99;
  lines.forEach((line, i) => {
    const word = line.words.at(-1);
    if (!word) return;
    const text = plain(word.text);
    const kind = DARK.has(text) ? "dark" : BRIGHT.has(text) ? "bright" : null;
    if (!kind || /[?？]/.test(line.text.slice(-4))) return;
    const before = line.text.slice(0, line.text.toLowerCase().lastIndexOf(text));
    // Only what stands in the same clause can turn the word round.
    const clause = before.split(/[.;!?。；！？]/).at(-1);
    if (word.cjk ? DENIED_CJK.test(clause.slice(-6)) : DENIED.test(clause) || LOST.test(clause)) return;
    const next = lines[i + 1];
    const until = Math.min(next?.start ?? Infinity, line.until + 1.6);
    const room = until - word.from;
    // "The pain / will fade": the line runs on.
    if (next && next.start - word.to < 0.35 && !/[.,;!…。，；！]["'”’)\]]*$/.test(line.text) && /^[a-z]/.test(next.text)) return;
    if (room < 0.45 || word.from - last < 9) return;
    last = word.from;
    found.set(line.index, { kind, room });
  });
  return found;
};
/** How far the feeling has come at `t`: { turn } the colour or the glow, { near } the camera. Both follow from the song's time alone. */
var moodAt = (mood, word, t, amount) => {
  const a = t - word.from;
  const full = smoothstep(0.45, 1, mood.room) * amount;
  const wait = Math.min(0.42, mood.room * 0.34);
  const time = clamp(Math.max(word.to - word.from - wait, mood.room * 0.5), 0.3, 1.9);
  return { turn: ease5(clamp((a - wait) / time)) * mix(0.45 * amount, amount, smoothstep(0.45, 1, mood.room)), near: smoothstep(0.02, Math.min(0.95, mood.room * 0.7), a) * full };
};

// The whole song is one large sheet. Every line is set somewhere on it, the next one beside the last, and a camera
// follows the singing from word to word. Everything is a function of the lyric time, so a seek lands on the same picture.
var STILL = ["stack", "banner", "pillar", "stairs"];
var RUNNING = ["ribbon", "turn", "steps", "tower", "track"];
/** Hands out everything in the list before anything comes twice, and never the same twice running. */
var bag = (list, roll) => {
  let left = [];
  let last = null;
  return () => {
    if (!left.length) left = [...list];
    let i = Math.floor(roll() * left.length);
    if (left[i] === last) i = (i + 1) % left.length;
    return last = left.splice(i, 1)[0];
  };
};
var span2 = (items, turn = 0) => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const co = Math.cos(turn);
  const si = Math.sin(turn);
  for (const it of items) {
    const c = Math.abs(Math.cos(it.turn));
    const s = Math.abs(Math.sin(it.turn));
    const hw = (it.width * c + it.size * s) / 2;
    const hh = (it.width * s + it.size * c) / 2;
    for (const [dx, dy] of [[-hw, -hh], [hw, -hh], [-hw, hh], [hw, hh]]) {
      const x = (it.x + dx) * co - (it.y + dy) * si;
      const y = (it.x + dx) * si + (it.y + dy) * co;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  return [x0, y0, x1, y1];
};
/** Lines that run: the words follow a path and only part of it is in the picture at a time. */
var run = (kind, words, ink, roll) => {
  const key = keyOf(words);
  const items = [];
  const big = 128;
  const small = 74;
  const sizeOf = (i) => i === key ? big : small * mix(0.86, 1.2, roll());
  const gapOf = (i, size) => (words[i].cjk && words[i + 1]?.cjk ? 0.1 : 0.3) * size;
  const put = (i, x, y, size, turn) => items.push({ word: words[i], x, y, size, turn, width: ink.measure(words[i].text, size), key: i === key });
  if (kind === "ribbon" || kind === "track") {
    let x = 0;
    words.forEach((w, i) => {
      const size = kind === "track" ? 112 : sizeOf(i);
      const wide = ink.measure(w.text, size);
      put(i, x + wide / 2, kind === "track" || i === key ? 0 : (big - size) * mix(-0.34, 0.34, roll()), size, 0);
      x += wide + gapOf(i, size);
    });
  } else if (kind === "steps") {
    // Every word one step lower than the last.
    let x = 0;
    let y = 0;
    let above = 0;
    words.forEach((w, i) => {
      const size = sizeOf(i);
      const wide = ink.measure(w.text, size);
      if (i) y += (above + size) * 0.53;
      put(i, x + wide / 2, y, size, 0);
      x += Math.min(wide * 0.62, 260);
      above = size;
    });
  } else if (kind === "tower") {
    // One word to a row, flush left; the camera rides down.
    let y = 0;
    let above = 0;
    words.forEach((w, i) => {
      const size = clamp(430 / ink.measure(w.text, 1), 78, i === key ? 170 : 118);
      if (i) y += (above + size) * 0.53;
      put(i, ink.measure(w.text, size) / 2, y, size, 0);
      above = size;
    });
  } else {
    // Along, down the long word, and on from its foot.
    let x = 0;
    let y = 0;
    for (let i = 0; i < words.length; i += 1) {
      const size = sizeOf(i);
      const wide = ink.measure(words[i].text, size);
      if (i !== key || words.length === 1) {
        put(i, x + wide / 2, y, size, 0);
        x += wide + gapOf(i, size);
        continue;
      }
      if (words[i].cjk && graphemes(words[i].text).length > 1) {
        const chars = graphemes(words[i].text);
        const { from, to } = words[i];
        chars.forEach((c, k) => {
          items.push({ word: { text: c, from: mix(from, to, k / chars.length), to: mix(from, to, (k + 1) / chars.length), cjk: true }, x: x + size / 2, y: y - size * 0.2 + k * size * 1.04, size, turn: 0, width: size, key: true });
        });
        y += (chars.length - 1) * size * 1.04 - size * 0.2;
      } else {
        put(i, x + size * 0.5, y - size * 0.4 + wide / 2, size, Math.PI / 2);
        y += wide - size * 0.75;
      }
      x += size * 1.16;
    }
  }
  return items;
};
// How letters come in. All of it runs along or across the line; nothing turns in the plane of the picture.
// What the camera does while a line is sung, and how it gets to the next one.
var SHOT = ["follow", "push", "pull", "punch", "snap", "drift"];
var MOVE = ["glide", "corner", "hop", "glide", "whip"];
var Verse = class {
  constructor(show) {
    this.show = show;
    this.pages = [];
    let count = 0;
    const moods = show.feel > 0 ? feelings(show.lines) : new Map();
    for (const line of show.lines) {
      const sets = paginate(line);
      const mood = moods.get(line.index);
      if (mood) (sets[sets.length - 1] = sets.at(-1).slice()).mood = mood;
      sets.forEach((words, k) => {
        this.pages.push({ line, words, number: count, from: k ? words[0].from : Math.min(line.start, words[0].from), rest: k < sets.length - 1 ? Infinity : line.until + 2.4 });
      });
      count += 1;
    }
    this.pages.forEach((page, i) => {
      page.index = i;
      page.next = this.pages[i + 1]?.from ?? Infinity;
    });
    this.laid = false;
  }
  lay() {
    this.laid = false;
    this.work = null;
  }
  /** Sets the sheet, reads it through once, and sets lines that went by too fast again, calmer. A step for every line, so that a new song need not wait for the whole sheet. */
  *steps() {
    for (const page of this.pages) {
      page.calm = 0;
      page.best = null;
      page.sure = false;
    }
    yield* this.set();
    for (let round = 0; round < 4; round += 1) {
      let again = false;
      for (const page of this.pages) {
        if (page.sure) continue;
        const score = this.legible(page);
        yield;
        if (!page.best || score > page.best.score + 0.06) page.best = { score, calm: page.calm };
        page.sure = score >= 1 || page.calm === 3;
        if (!page.sure) page.calm += 1;
        else if (page.calm === page.best.calm) continue;
        // Calm is only kept where it helps.
        else page.calm = page.best.calm;
        again = true;
      }
      if (!again) break;
      yield* this.set();
    }
    this.near = 0;
  }
  /** Live layouts and relayouts yield between pages. Only a static preview runs to completion. */
  build(budget = 6) {
    if (this.laid) return true;
    this.work ??= this.steps();
    const stage=this.show.stage;
    const slice=stage.settings?.quality==="low"?2.2:3.6;
    const start=performance.now();
    const until=this.show.ctx.staticMode?Infinity:Math.max(start+1.25,Math.min(start+Math.min(budget,slice),stage.frameDeadline??Infinity));
    while (!this.work.next().done) if (performance.now() > until) {
      if(this.show.ctx.isPaused() && stage.attached)stage.wake(.2);
      return false;
    }
    this.work = null;
    this.laid = this.shown = true;
    return true;
  }
  /** How long the hardest word of a line stands still enough in the picture, against the time it takes to read; 1 is enough. */
  legible(page) {
    const { set } = page;
    const { view, place } = this.show;
    const [, ay, , ah] = place.words;
    const left = view.w * 0.47;
    const up = ay + ah / 2;
    const down = place.sub - ay - ah / 2;
    const step = 1 / 20;
    const end = Math.min(page.next + 0.35, page.rest);
    const seen = set.items.map(() => 0);
    let last = null;
    this.near = page.index;
    for (let t = page.from; t < end; t += step) {
      const eye = this.look(t, 0.68, true);
      const speed = last ? Math.hypot(eye[0] - last[0], eye[1] - last[1]) / step * eye[2] : 0;
      last = eye;
      if (speed > 620) continue;
      for (let i = 0; i < set.items.length; i += 1) {
        const it = set.items[i];
        if (t < it.word.from + 0.12 - (LEAD - 0.05)) continue;
        const tall = Math.abs(it.turn) > 1.2;
        const x = (set.x + it.x - eye[0]) * eye[2];
        const y = (set.y + it.y - eye[1]) * eye[2];
        const hw = (tall ? it.size * 0.4 : it.width / 2) * eye[2];
        const hh = (tall ? it.width / 2 : it.size * 0.36) * eye[2];
        if (Math.abs(x) + hw < left && y - hh > -up && y + hh < down) seen[i] += step;
      }
    }
    const time = Math.max(0.3, end - page.from);
    return Math.min(...set.items.map((it, i) => seen[i] / Math.min(0.42 + 0.02 * it.word.text.length, time * 0.45, Math.max(0.05, (page.next - it.word.from) * 0.7))));
  }
  *set() {
    const { show, pages } = this;
    const { place, ink, view } = show;
    const [, , aw, ah] = place.words;
    const song = dice(show.seed + 77);
    const enters = bag(ENTER, song);
    const bigs = bag(ENTER_BIG, song);
    const shots = bag(SHOT, song);
    const moves = bag(MOVE, song);
    const done = [];
    let last = null;
    let way = "down";
    let before = null;
    for (const page of pages) {
      const roll = dice(show.seed + page.index * 7919);
      const { words } = page;
      const n = words.length;
      const pool = n === 1 ? ["banner"] : n === 2 ? ["ribbon", "stack", "turn", "banner", "tower", "steps"] : [...RUNNING, ...STILL];
      let kind = pool[Math.floor(roll() * pool.length)];
      if (kind === last || kind === "pillar" && last === "turn") kind = pool[(pool.indexOf(kind) + 1 + Math.floor(roll() * 2)) % pool.length];
      // A standing word at the side reads in order only if it is the first or the last.
      if (kind === "pillar" && keyOf(words) % (n - 1)) kind = last === "turn" ? "tower" : "turn";
      if (page.calm > 1 && RUNNING.includes(kind) && kind !== "steps") kind = n > 2 ? "stack" : "ribbon";
      if (kind === "stack" && n >= 3 && n <= 9 && (page.calm > 1 || hash(show.seed + page.index * 13.7) < 0.62)) kind = "couplet";
      // The word that carries the line stands level, so that it can be large.
      if (words.mood && (kind === "pillar" || kind === "turn" || kind === "couplet")) kind = n > 3 ? "steps" : "tower";
      last = kind;
      let items;
      const running = RUNNING.includes(kind);
      if (running) items = run(kind, words, ink, roll);
      else {
        items = compose(words, ink, [0, 0, aw, ah], roll, kind).items;
      }
      items.sort((a, b) => a.word.from - b.word.from);
      const raw = span2(items);
      const cx = (raw[0] + raw[2]) / 2;
      const cy = (raw[1] + raw[3]) / 2;
      for (const it of items) {
        it.x -= cx;
        it.y -= cy;
      }
      const wide = raw[2] - raw[0];
      const tall = raw[3] - raw[1];
      const fit = Math.min(aw / wide, ah / tall);
      const set = { kind, items, wide, tall, key: items.find((it) => it.key) ?? items[0] };
      // How close the camera is, and how much it goes along with the single word.
      const near = running ? clamp(fit * 0.95, view.portrait ? 0.62 : 1, 1.4) : clamp(fit * 0.93, 0.5, 1.45);
      set.zoom = near * show.size;
      // A standing word has to fit between the top and the translation.
      const upright = items.filter((it) => it.key);
      const high = upright.length > 1 ? upright.at(-1).y - upright[0].y + upright[0].size : Math.abs(set.key.turn) > 1.2 ? set.key.width : 0;
      set.close = set.zoom;
      if (kind === "turn" && high) set.zoom = Math.min(set.zoom, Math.max(0.55, ah * 0.96 / high));
      set.track = clamp(running ? 1 - 0.3 * clamp(fit * 0.9) : 0.2, 0, 1);
      set.side = roll() < 0.5 ? -1 : 1;
      set.salt = Math.floor(roll() * 1e4);
      set.shot = shots();
      set.move = moves();
      if (page.calm) {
        // Fast words: the camera stays further off and follows less, until the whole line is in the picture.
        set.shot = "follow";
        if (set.move === "whip") set.move = "glide";
        const whole = clamp(fit * 0.94, 0.5, 1.45) * show.size;
        const k = page.calm / 3;
        set.zoom = Math.min(set.zoom, mix(set.zoom, whole, k));
        set.close = Math.min(set.close, mix(set.close, whole, k));
        set.track = mix(set.track, fit < 1 ? 0.35 : 0.12, k);
      }
      // The camera does not leave for this line before the last word of the one before could be read.
      const spare = before ? page.from - before.words.at(-1).from - 0.4 : 9;
      // It never leaves so late, though, that the first word is sung on the way.
      set.lead = clamp(spare, 0.17, 0.7);
      set.mood = words.mood ?? null;
      set.enter = enters();
      set.big = bigs();
      if (set.big === set.enter) set.big = bigs();
      const cadence = words.length > 1 ? (words.at(-1).from - words[0].from) / (words.length - 1) : Infinity;
      const flow = cadence < 0.27;
      const edition = hash(set.salt + 19.7);
      // Fast singing takes the entrances that can be read from their first moment on.
      if (flow) set.enter = edition < 0.4 ? "sweep" : edition < 0.75 ? "refract" : "glide";
      else if (page.calm > 0) set.enter = edition < 0.5 ? "sweep" : "refract";
      if (page.calm > 0) set.big = "sweep";
      else if (flow) set.big = edition < 0.5 ? "slats" : "refract";
      else if (set.mood || n < 3 || before && page.from - before.words.at(-1).to > 1.1 || edition < 0.2) {
        // The turning card has its moment where there is room: after a rest, on short lines, on the word that matters.
        set.big = edition < 0.6 || set.mood ? "flip" : "slats";
      }
      set.brisk = ["sweep", "refract", "glide"].includes(set.enter) ? set.enter : "sweep";
      for (let k = 0; k < items.length; k += 1) {
        const it = items[k];
        const ahead = items[k + 1]?.word.from ?? Infinity;
        const behind = items[k - 1]?.word.from ?? -Infinity;
        it.quick = flow || ahead - it.word.from < 0.17 || it.word.from - behind < 0.17;
      }
      set.end = Math.max(page.from + 1, page.words.at(-1).to);
      set.x = set.y = 0;
      page.set = set;
      const box = span2(items);
      if (before) {
        // The next line lies straight below, beside or above, so that the camera travels level or plumb.
        const from = this.target(before, page.from);
        const to = this.target(page, page.from);
        const gap = mix(70, 130, roll());
        const aside = set.move === "corner" ? (roll() < 0.5 ? -1 : 1) * mix(0.3, 0.5, roll()) : 0;
        const spot = (w) => {
          const b = before.set.box;
          if (w === "right") return [b[2] + gap - box[0], from[1] - to[1] + aside * ah];
          if (w === "left") return [b[0] - gap - box[2], from[1] - to[1] + aside * ah];
          return [from[0] - to[0] + aside * aw, w === "up" ? b[1] - gap - box[3] : b[3] + gap - box[1]];
        };
        const free = ([x, y]) => done.slice(-3).every((b) => x + box[0] > b[2] + 24 || x + box[2] < b[0] - 24 || y + box[1] > b[3] + 24 || y + box[3] < b[1] - 24);
        const back = { down: "up", up: "down", left: "right", right: "left" }[way];
        const order = ["down", "right", "up", "down", "right", "left"].filter((w) => w !== back && (w !== "left" || before.set.wide < aw * 0.8));
        const start = Math.floor(roll() * order.length);
        let at = null;
        for (let k = 0; k < order.length && !at; k += 1) {
          const w = order[(start + k) % order.length];
          const a = spot(w);
          if (free(a)) {
            at = a;
            way = w;
          }
        }
        if (!at) {
          way = "down";
          at = [from[0] - to[0], Math.max(...done.slice(-3).map((b) => b[3])) + gap - box[1]];
        }
        [set.x, set.y] = at;
        set.way = way;
      }
      set.box = [set.x + box[0], set.y + box[1], set.x + box[2], set.y + box[3]];
      done.push(set.box);
      const plates = items.filter((it) => !it.key && !it.word.cjk && Math.abs(it.turn) < 0.5);
      if (plates.length > 1 && roll() < 0.5) plates[Math.floor(roll() * plates.length)].plate = true;
      set.charms = show.charms ? this.scatter(set, roll, aw, ah) : [];
      set.cursor = 0;
      set.jobs = [];
      if (set.mood) set.jobs.push([set.key, set.mood.kind === "dark" ? "ember" : "glow"], ...set.mood.kind === "dark" ? [[set.key, RED]] : []);
      for (const it of items) {
        set.jobs.push([it,it.plate?"dark":"lit"]);
        if (it.key && show.decor) set.jobs.push([it,"line"]);
      }
      before = page;
      yield;
    }
  }
  world(set, it) {
    return [set.x + it.x, set.y + it.y];
  }
  /** Splinters round a line, nearer and farther than the words. */
  scatter(set, roll, aw, ah) {
    const list = [];
    const { items } = set;
    const count = 5 + Math.floor(roll() * 3);
    for (let i = 0; i < count; i += 1) {
      const by = items[Math.floor((i + roll()) / count * items.length)] ?? items[0];
      const side = roll() < 0.5 ? -1 : 1;
      list.push({
        x: by.x + (roll() - 0.5) * aw * 0.55,
        y: by.y + side * (by.size * 0.75 + roll() * ah * 0.3 + 20),
        size: mix(9, 30, roll() ** 1.6),
        depth: roll() < 0.5 ? mix(0.55, 0.85, roll()) : mix(1.1, 1.45, roll()),
        from: by.word.from + roll() * 0.25,
        salt: roll()
      });
    }
    return list;
  }
  /** What the camera looks at while one line is on: x, y, closeness. */
  target(page, t) {
    const { set } = page;
    const { items } = set;
    let k = 0;
    while (k < items.length - 1 && items[k + 1].word.from <= t) k += 1;
    const a = items[k];
    const b = items[Math.min(k + 1, items.length - 1)];
    const { shot, key, side, end } = set;
    const strength = Math.min(1.2, this.show.camera);
    const [, , aw, ah] = this.show.place.words;
    let part = clamp((t - a.word.from) / Math.max(0.05, b.word.from - a.word.from));
    const q = clamp((t - page.from) / (end - page.from));
    const since = t - key.word.from;
    let close = 0;
    let scale = 1 + 0.012 * clamp(t - page.from, 0, 8);
    let aside = 0;
    if (shot === "push") scale *= 1 + (mix(-0.13, 0.12, smoothstep(0, 1, q))) * strength;
    else if (shot === "pull") close = 1 - smoothstep(0.1, 0.85, q);
    else if (shot === "punch") close = smoothstep(-0.14, 0.08, since) * (1 - smoothstep(0.5, 1.2, since));
    else if (shot === "snap") part = smoothstep(0.5, 1, part);
    else if (shot === "drift") aside = (q - 0.5) * 120 * side * strength;
    close *= Math.min(1, strength);
    scale *= 1 + 0.32 * close;
    const last = items.at(-1);
    const fitted = !RUNNING.includes(set.kind) && set.wide * set.zoom <= aw && set.tall * set.zoom <= ah;
    const frame = fitted ? smoothstep(0.13, 0.82, t - last.word.from) * Math.min(1, strength) * (1 - close) : 0;
    const track = mix(set.track, Math.max(set.track, 0.85), close) * (1 - 0.68 * frame);
    scale *= 1 - 0.055 * frame;
    const near = mix(set.close, set.zoom, smoothstep(-0.55, 0.05, since));
    // Never so close that the word does not fit.
    const most = (it) => Math.abs(it.turn) > 1.2 ? Math.min(ah * 0.96 / it.width, aw * 0.9 / it.size) : Math.min(aw * 0.9 / it.width, ah * 0.9 / it.size);
    const zoom = Math.min(near * scale, Math.max(near, mix(most(a), most(b), part)));
    const down = set.kind === "tower";
    const eye = [set.x + mix(a.x, b.x, part) * track + (down ? 0 : aside), set.y + mix(a.y, b.y, part) * track + (down ? aside * 0.5 : 0), zoom];
    if (set.mood) {
      // The word that carries the line gets most of the room, by its width or by its height.
      const { near } = moodAt(set.mood, key.word, t, this.show.feel);
      if (near > 0) {
        const [kw, kh] = Math.abs(key.turn) > 1.2 ? [key.size, key.width] : [key.width, key.size];
        const own = Math.min(aw * 0.74 / kw, ah * 0.6 / kh, zoom * 2.4);
        eye[0] = mix(eye[0], set.x + key.x, near);
        eye[1] = mix(eye[1], set.y + key.y, near);
        eye[2] = mix(zoom, Math.max(zoom * 0.9, own), near);
      }
    }
    return eye;
  }
  /** Word to word, rounded off over time: the same picture after a seek as in playing. */
  along(page, t) {
    const out = [0, 0, 0];
    let sum = 0;
    for (let i = -4; i <= 4; i += 1) {
      const w = Math.exp(-(i * i) / 6);
      const p = this.target(page, t + 0.06 + i * 0.07);
      for (let k = 0; k < 3; k += 1) out[k] += p[k] * w;
      sum += w;
    }
    return out.map((v) => v / sum);
  }
  /** From line to line in one curve that starts before the line does. */
  look(t, width, rough = false) {
    const { pages } = this;
    let i = this.near ?? 0;
    while (i > 0 && pages[i].from > t) i -= 1;
    while (i < pages.length - 1 && pages[i + 1].from <= t) i += 1;
    this.near = i;
    // Only the line it is on and those it has not quite left count; the newest that is reached in full hides the rest.
    const parts = [];
    let k = Math.min(pages.length - 1, i + 2);
    for (; k > 0; k -= 1) {
      const [one, two] = [pages[k - 1].set, pages[k].set];
      const { move } = two;
      // A long way takes a little longer.
      const time = width * clamp(Math.hypot(two.x - one.x, two.y - one.y) / 900, 0.9, 1.4) * (move === "corner" ? 1.3 : move === "whip" ? 0.86 : 1);
      const p = (t - pages[k].from + Math.min(time * 0.72, two.lead)) / time;
      if (p >= 1) break;
      if (p > 0) parts.push([k, p]);
    }
    const at = rough ? (page) => this.target(page, t) : (page) => this.along(page, t);
    let eye = at(pages[k]);
    for (const [n, p] of parts.reverse()) {
      const { move, side } = pages[n].set;
      const next = at(pages[n]);
      const u = ease5(p);
      // Round a corner: first the one way, then the other.
      const early = move === "corner" ? ease5(p / 0.66) : u;
      const late = move === "corner" ? ease5((p - 0.34) / 0.66) : u;
      const hop = move === "hop" ? 1 - 0.34 * 4 * u * (1 - u) * Math.min(1, this.show.camera) : 1;
      eye = [mix(eye[0], next[0], side > 0 ? early : late), mix(eye[1], next[1], side > 0 ? late : early), mix(eye[2], next[2], u) * hop];
    }
    return eye;
  }
  /** Where the camera stands: on its way through the lines, and once a line is sung with time left, a step back until all of it is in sight. */
  stand(t, width, aw, ah) {
    const eye = this.look(t, width);
    if (this.show.ctx.staticMode) return eye;
    const p = this.pages[this.near], end = p.set.items.at(-1).word.to, w = p.next - end > 1.5 || this.stay(p) > p.rest ? smoothstep(end + 0.2, end + 1.4, t) * (p.next < Infinity ? 1 - smoothstep(p.next - 0.45, p.next, t) : 1) : 0;
    if (w <= 0) return eye;
    return [mix(eye[0], p.set.x, w), mix(eye[1], p.set.y, w), mix(eye[2], Math.min(0.86 * aw / p.set.wide, 0.8 * ah / p.set.tall, 1.25 * eye[2]), w)];
  }
  draw(g, t, dt) {
    const { show, pages } = this;
    if (!pages.length) return;
    if (!this.laid && !timed("words", () => this.build())) return;
    const { alpha, motion, camera, place, kick, tension, view, out } = show, press = out < 0 ? 0 : clamp(out / 0.13) ** 1.6;
    const [ax, ay, aw, ah] = place.words;
    // A calm setting lengthens the moves, it does not cut them.
    const width = mix(0.95, 0.68, clamp(camera));
    const eye = this.stand(t, width, aw, ah);
    if (show.ctx.staticMode) {
      const set = pages[this.near].set;
      eye[0] = set.x;
      eye[1] = set.y;
      eye[2] = Math.min(set.zoom, 0.92 * aw / set.wide, 0.9 * ah / set.tall);
    }
    // The word being sung stays inside the picture, however close the camera is.
    const sung = show.ctx.staticMode ? null : pages[this.near].set.items.findLast((x) => x.word.from <= t + 0.1);
    let aside = 0;
    if (sung && !sung.turn) {
      const x = pages[this.near].set.x + sung.x, room = Math.max(0, aw / 2 / eye[2] - sung.width * 0.56);
      aside = clamp(eye[0], x - room, x + room) - eye[0];
    }
    this.aside = (this.aside ?? 0) + (aside - (this.aside ?? 0)) * ease(dt || 1 / 60, 0.09);
    eye[0] += this.aside;
    // Measured on the very path that is shown, corrections and all, or the lens would answer to a movement that is not there.
    const later = show.ctx.staticMode ? eye : this.stand(t + 1 / 60, width, aw, ah);
    if (later !== eye) later[0] += this.aside;
    const vx = (later[0] - eye[0]) * 60;
    const vy = (later[1] - eye[1]) * 60;
    const speed = Math.hypot(vx, vy);
    let current = -1;
    let i = this.near;
    while (i < pages.length - 1 && pages[i + 1].from <= t) i += 1;
    while (i > 0 && pages[i].from > t) i -= 1;
    current = pages[i].from <= t + 0.1 ? i : -1;
    const page = pages[current];
    // Only the drums push; it draws back a little on the way to the next line.
    const zoom = eye[2] * (1 - 0.16 * camera * clamp(speed / 2600)) * (1 + 0.04 * kick * motion + 0.12 * tension * motion);
    const swayX = noise1(t * 0.4, 5) * 13 * camera;
    const swayY = noise1(t * 0.33, 6) * 9 * camera;
    const center = [ax + aw / 2 + swayX, ay + ah / 2 + swayY];
    this.view = { eye, zoom, center, reach: Math.hypot(view.w, view.h) / 2 / zoom };
    this.smear = [vx, vy];
    this.shown = press < 1 ? alpha : 0;
    if (this.shown > 3e-3) {
      g.save();
      if (press > 0) {
        // Everything lies down to one line before the picture opens.
        g.translate(0, center[1]);
        g.scale(1, Math.max(0.004, 1 - press));
        g.translate(0, -center[1]);
      }
      const base = g.getTransform();
      for (let k = Math.max(0, i - 3); k <= Math.min(pages.length - 1, i + 1); k += 1) {
        const p = pages[k];
        if (t < p.from - 0.5) continue;
        const gone = t - p.next;
        // A sung line stays behind as a shade while the camera leaves it.
        const fade = (gone > 0 ? mix(1, 0.22, clamp(gone / 0.32)) * (1 - smoothstep(0.45, 1.5, pages[k + 1]?.set.way === "up" ? gone * 2.2 : gone)) : 1) * (1 - clamp((t - this.stay(p)) / 0.45));
        if (fade > 0.01) this.line(g, base, p, t, fade * this.shown);
        g.setTransform(base);
      }
      g.restore();
    }
    if (out > 0.115) this.lines(g, pages[i], out, center, zoom, eye);
    this.prefetch(i, t);
    if (page) {
      const seen = clamp((t - page.line.start) / 0.35) * (1 - clamp((t - Math.min(page.line.until + 2.4, page.line.next ?? Infinity)) / 0.3));
      show.subtitle(g, page.line.translation, ax + aw / 2, place.sub, 25, seen * alpha * (1 - clamp(out / 0.1)), "center");
    }
  }
  /** A line that is followed by the opening of the picture waits for it, so that there is something to fold up. */
  stay(page) {
    const cue = this.show.cueAfter(page.line);
    return cue && page.rest < Infinity && cue.out < page.next && cue.out - page.line.until < 9 ? Math.max(page.rest, cue.out + 1) : page.rest;
  }
  /** The words of the last line as strokes, on their way to the floor of the bars. */
  lines(g, page, out, center, zoom, eye) {
    const { items } = page.set, full = this.show.stage.style.box, total = items.reduce((a, it) => a + it.width, 0);
    let run = 0;
    g.fillStyle = "#fcfcfc";
    g.globalAlpha = this.show.alpha;
    items.forEach((it, i) => {
      const share = it.width / total, k = clamp((out - 0.12 - 0.05 * i / Math.max(1, items.length - 1)) / 0.26), move = k < 0.5 ? 8 * k ** 4 : 1 - 8 * (1 - k) ** 4, w = it.width * zoom * clamp((out - 0.105) / 0.03), x = center[0] + (page.set.x + it.x - eye[0]) * zoom - w / 2;
      g.fillRect(mix(x, full.x + full.w * run, move), mix(center[1] - 1.5, full.base - 2.4, move), mix(w, full.w * share + 0.5, move), mix(3, 2.4, move));
      run += share;
    });
  }
  /** Points the pen at the sheet, as seen by the camera; `depth` is how far in front of the words a thing floats. */
  aim(g, base, depth, anchor) {
    const { eye, zoom, center } = this.view;
    g.setTransform(base);
    g.translate(center[0], center[1]);
    const k = zoom * mix(1, depth, 0.35);
    g.scale(k, k);
    if (depth === 1) g.translate(-eye[0], -eye[1]);
    else g.translate(-(anchor[0] + (eye[0] - anchor[0]) * depth), -(anchor[1] + (eye[1] - anchor[1]) * depth));
  }
  // Paint only the expensive glyph layers ahead of time. The final pose,
  // camera and drum reaction always use the current song clock.
  prefetch(index, t) {
    const { show, pages } = this;
    if (show.ctx.staticMode || this.pending || show.ctx.isPaused()) return;
    const { ink } = show;
    const first = pages[index];
    if (!first || first.from > t + 3.5) return;
    let ready = true;
    for (let i=index; i<=index+2 && pages[i]?.from <= t+3.5; i++) {
      const set = pages[i].set;
      if (show.tints && show.chroma>0.05 && set.warmedTints!==show.tints) {
        set.warmedTints=show.tints;
        set.jobs.length=set.baseJobs??=set.jobs.length;
        set.cursor=Math.min(set.cursor,set.jobs.length);
        for (const it of set.items) if (!it.plate) {
          for (const kind of show.tints) set.jobs.push([it,kind]);
        }
      }
      if (set.cursor < set.jobs.length) ready = false;
    }
    if (ready) return;
    const work = (deadline) => {
      this.pending = false;
      if (show.stage.scenario !== show || show.words !== this || !this.laid ||
          Math.abs(show.now - t) > 0.25 || deadline && deadline.timeRemaining() < 1.4) return;
      for (let i=index; i<=index+2 && pages[i]?.from <= t+3.5; i++) {
        const set = pages[i].set;
        while (set.cursor < set.jobs.length) {
          const [it, kind] = set.jobs[set.cursor++];
          if (it.word.to < t || ink.has(it.word.text, it.size, kind)) continue;
          const sprite = ink.get(it.word.text, it.size, kind);
          if (kind === "lit") ink.letters(sprite, it.word.text, it.size);
          return;
        }
      }
    };
    if (typeof requestIdleCallback === "function") {
      this.pending = true;
      requestIdleCallback(work);
    } else if (show.step <= 0.022 && show.kick < 0.25) work();
  }
  line(g, base, page, t, visible) {
    const { show } = this;
    const { ink, kick, motion, chroma } = show;
    const { set } = page;
    const here = [set.x, set.y];
    if (show.decor) this.ghost(g, base, page, t, visible);
    for (const charm of set.charms) {
      const age = t - charm.from;
      if (age <= 0) continue;
      this.aim(g, base, charm.depth, here);
      const [x, y] = this.world(set, charm);
      g.translate(x, y);
      this.sliver(g, charm, age, t, visible);
    }
    this.aim(g, base, 1);
    g.translate(set.x, set.y);
    // The camera's own speed tears the colours apart.
    const [vx, vy] = this.smear;
    const pace = Math.hypot(vx, vy);
    const tear = pace > 1 ? Math.min(9, pace * 0.0042) / pace * chroma * motion : 0;
    const tx = vx * tear;
    const ty = vy * tear;
    const local = set.items.length;
    const mood = set.mood ? moodAt(set.mood, set.key.word, t, show.feel) : null;
    for (let n = 0; n < local; n += 1) {
      const it = set.items[n];
      const a = t - it.word.from + LEAD;
      if (a <= 0) continue;
      const lit = 1 - clamp((t - it.word.to) / 0.5);
      const toss = hash(set.salt + n * 3.1) - 0.5;
      // Words breathe where they stand and jump a little with the drum.
      const x = it.x + noise1(t * 0.5, n + set.salt) * it.size * 0.03 * motion;
      const y = it.y + noise1(t * 0.45, n + set.salt + 40) * it.size * 0.045 * motion - kick * it.size * (it.key ? 0.03 : 0.07 * Math.abs(toss) * 2) * motion;
      const own = mood && it === set.key;
      const s = 1 + 0.05 * lit * settle(a / 0.3) + (it.key ? own ? 0.02 : 0.055 : 0.025) * kick * motion;
      g.save();
      g.translate(x, y + (own && set.mood.kind === "dark" ? mood.turn * it.size * 0.05 * motion : 0));
      if (it.turn) g.rotate(it.turn);
      g.scale(s, s);
      const shown = mood && !own ? visible * (1 - 0.62 * mood.near) : visible;
      if (own && mood.turn > 0) this.aura(g, it, mood.turn * visible, set.mood.kind);
      if (it.plate) this.plate(g, it, a, shown);
      else {
        const enter = it.quick ? set.brisk : it.key ? set.big : set.enter;
        this.word(g, it, a, lit, shown, enter, own ? 0 : tx, own ? 0 : ty);
      }
      if (own && set.mood.kind === "dark" && mood.turn > 0) {
        g.globalAlpha = visible * mood.turn;
        this.stamp(g, ink.get(it.word.text, it.size, RED), 0, 0);
      }
      g.restore();
    }
  }
  /** The light round a word that carries the line. */
  aura(g, it, alpha, kind) {
    const s = this.show.ink.get(it.word.text, it.size, kind === "dark" ? "ember" : "glow");
    g.save();
    if (kind !== "dark") g.globalCompositeOperation = "lighter";
    g.globalAlpha = alpha * (kind === "dark" ? 0.8 : 1);
    this.stamp(g, s, 0, 0);
    g.restore();
  }
  plate(g, it, a, visible) {
    const { ink } = this.show;
    const w = it.width + it.size * 0.24;
    const h = it.size * 1.06;
    const duration = it.quick ? 0.17 : 0.3;
    const e = settle(a / duration);
    g.globalAlpha = visible * 0.94;
    g.fillStyle = "#fff";
    g.fillRect(-w / 2, -h / 2, w * e, h);
    g.save();
    g.beginPath();
    g.rect(-w / 2, -h / 2, w * e, h);
    g.clip();
    g.globalAlpha = visible;
    const up = 1 - settle((a - duration * 0.24) / (duration * 1.05));
    this.stamp(g, ink.get(it.word.text, it.size, "dark"), 0, up * it.size * 0.9);
    g.restore();
  }
  stamp(g, s, x, y) {
    g.drawImage(s.canvas, x - s.w / 2, y - s.mid, s.w, s.h);
  }
  word(g, it, a, lit, visible, enter, tx, ty) {
    const { ink, tints, chroma, kick, motion } = this.show, { text } = it.word, sprite = ink.get(text, it.size);
    const tint = visible * (0.86 + 0.14 * lit), force = clamp(motion, 0.25, 1.3), whole = enter === "sweep" || enter === "slats";
    const time = whole ? clamp((it.word.to - it.word.from) * 0.7 + 0.1, 0.17, it.quick ? 0.24 : enter === "slats" ? 0.62 : 0.42) : 0, { sung, each } = pace(it), colours = () => [ink.get(text, it.size, tints[0]), ink.get(text, it.size, tints[1])];
    if (whole && a < time) {
      if (enter === "sweep") Entrance.sweep(g, sprite, it, a / time, tint, colours());
      else Entrance.slats(g, sprite, it, a / time, tint, colours());
      return;
    }
    if (whole || a >= sung + each) {
      const apart = chroma * it.size * (it.key ? 0.05 : 0.018) * kick;
      if (apart + Math.abs(tx) + Math.abs(ty) > 0.5) {
        const [first, second] = colours();
        g.globalCompositeOperation = "lighter";
        g.globalAlpha = visible * 0.6;
        this.stamp(g, first, -apart - tx, -ty);
        this.stamp(g, second, apart + tx, ty);
        g.globalCompositeOperation = "source-over";
      }
      g.globalAlpha = tint;
      this.stamp(g, sprite, 0, 0);
      return;
    }
    const cuts = ink.letters(sprite, text, it.size), n = cuts.length, pair = enter === "refract" ? colours() : { card: CARD };
    for (let i = 0; i < n; i += 1) {
      const p = clamp((a - i / n * sung) / each);
      if (p <= 0) continue;
      const [x0, x1] = cuts[i], from = Math.max(x0, sprite.pad), to = Math.min(x1, sprite.pad + sprite.width), mid = (from + to) / 2;
      g.save();
      g.translate(mid - sprite.w / 2, 0);
      Entrance.letter(g, enter, p, it.size, tint, pair, (other, dx, top = -9, end = 9, across = 1, depth = 0) => {
        // The tinted copies carry less margin than the lit one.
        const s = other ?? sprite, k = s.canvas.width / s.w, shift = s.pad - sprite.pad, l = Math.max(0, x0 + shift), w = Math.min(s.w, x1 + shift) - l, y = Math.max(0, s.mid + top * it.size), h = Math.min(s.h, s.mid + end * it.size) - y;
        if (across < 1 && w > 0 && h > 0) {
          // Turned out of the plane: upright strips, taller where they are nearer.
          const strips = 8, half1 = Math.max(1, (to - from) / 2);
          for (let j = 0; j < strips; j += 1) {
            const a = l + w * j / strips, u = a + w / strips / 2 - shift - mid, tall = 1 / (1 + depth * u / half1 * 0.9);
            g.drawImage(s.canvas, a * k, y * k, w / strips * k, h * k, (a - shift - mid) * across, (y - s.mid) * tall, w / strips * across + 0.15, h * tall);
          }
        } else if (w > 0 && h > 0) g.drawImage(s.canvas, l * k, y * k, w * k, h * k, l - shift - mid + dx, y - s.mid, w, h);
      }, to - from, force);
      g.restore();
    }
  }
  /** The big word once more behind everything, as an outline, slower than the rest. */
  ghost(g, base, page, t, visible) {
    const { ink, view } = this.show;
    const { set } = page;
    const { key } = set;
    const age = t - key.word.from;
    if (age <= 0) return;
    const text = key.word.text;
    const s = ink.get(text, key.size, "line");
    const cuts = ink.letters(s, text, key.size);
    const grow = Math.min(3.4, view.w * 1.15 / s.w);
    this.aim(g, base, 0.5, [set.x, set.y]);
    const [x, y] = this.world(set, key);
    g.translate(x, y + key.size * 0.7 * set.side);
    g.scale(grow, grow);
    const k = s.canvas.width / s.w;
    for (let i = 0; i < cuts.length; i += 1) {
      const e = settle((age - i * 0.05) / 0.7);
      if (e <= 0) continue;
      const [x0, x1] = cuts[i];
      g.globalAlpha = visible * 0.26 * e;
      g.drawImage(s.canvas, x0 * k, 0, (x1 - x0) * k, s.canvas.height, x0 - s.w / 2, -s.mid + (1 - e) * 26, x1 - x0, s.h);
    }
  }
  /** A splinter of the mirror: thin glass with one bright edge, turning slowly. */
  sliver(g, c, age, t, visible) {
    const { kick, motion, tints } = this.show, pop = settle(age / 0.6), s = c.size * pop * (1 + 0.3 * kick * motion);
    g.rotate(c.salt * TAU + t * (c.salt - 0.5) * 0.5 * motion);
    const a = [-s * 1.5, s * (0.2 + 0.5 * c.salt)], b = [s * 1.6, s * 0.1], d = [-s * (0.9 - c.salt), -s * 0.75];
    g.beginPath();
    g.moveTo(...a);
    g.lineTo(...b);
    g.lineTo(...d);
    g.closePath();
    g.fillStyle = tints[c.salt < 0.5 ? 0 : 1];
    g.globalAlpha = visible * clamp(age * 5) * (0.2 + 0.35 * kick);
    g.fill();
    g.strokeStyle = "#fff";
    g.lineWidth = 1.6;
    g.globalAlpha = visible * clamp(age * 5) * (c.depth > 1 ? 0.95 : 0.6);
    g.beginPath();
    g.moveTo(...a);
    g.lineTo(...b);
    g.lineTo(...d);
    g.stroke();
  }
};
// ---- one line of words along the top: beside the wordmark, while the picture stays open
/** Where it stands follows from the song's time alone, so a seek lands right. */
var TopLine = class {
  constructor(show) {
    this.show = show;
    this.spans = [];
    this.set = new Map();
  }
  /** `everywhere`: every line of the song belongs up here; otherwise only those sung inside a bridged break. */
  read(lines, ranges, everywhere) {
    const spans = [];
    for (const line of lines) {
      if (!everywhere && !ranges.some((r) => r.bridged && line.start > (r.drop ? r.drop - 1.2 : r.from + 1e-3) && line.start < r.to - 1e-3)) continue;
      const last = spans.at(-1);
      // Some files give the translation as a second line at the same time.
      if (last && line.start - last.from < 0.05) {
        last.under ||= line.text === last.line.text ? "" : line.text;
        continue;
      }
      if (last && line.start - last.to < 0.4) {
        last.to = line.start;
        last.joined = true;
      }
      spans.push({ line, from: line.start, to: line.until, under: line.translation, joined: false });
    }
    this.spans = spans;
    this.clear();
  }
  clear() {
    this.set.clear();
  }
  /** How much of the place the words take at `t`, from 0 to 1. The wave and the tiles leave just before a line and come back after it. */
  room(t) {
    let most = 0;
    for (const { from, to, joined } of this.spans) {
      if (from - 0.12 > t) break;
      if (t < to + 0.18) most = Math.max(most, Math.min(clamp((t - from + 0.12) / 0.12), joined ? 1 : clamp((to + 0.18 - t) / 0.18)));
    }
    return most;
  }
  /** The place between the wordmark and the right edge. */
  area() {
    const { place, stage, view } = this.show, { mark, scope, tiles } = place, { showPoster } = stage.style.settings;
    if (scope.w) return { x: scope.x, w: scope.w, y: scope.y + 10, size: 30 };
    const x = showPoster ? Math.max(mark.x, stage.style.markEnd ?? 0) + 30 : mark.x;
    return { x, w: tiles.right - x, y: scope.y - (view.portrait ? 0 : 6), size: 33 };
  }
  /** A line in one row, or in two where one would become too small to read. */
  lay(span, { x, w, y, size: full }) {
    const { ink, size: scale, translate } = this.show, { line } = span, whole = clamp(full * Math.min(scale, 1.25), 16, 40), wide = w - 16;
    const natural = ink.measure(line.text, whole), rows = [];
    let size = natural > wide ? whole * wide / natural : whole;
    if (size >= whole * 0.68 || line.words.length < 2) rows.push(line.words);
    else {
      // Cut where the wider of the two halves is narrowest.
      let cut = 1, least = Infinity;
      for (let i = 1; i < line.words.length; i += 1) {
        const at = line.words[i].at, most = Math.max(ink.measure(line.text.slice(0, at).trimEnd(), 1), ink.measure(line.text.slice(at), 1));
        if (most < least) {
          least = most;
          cut = i;
        }
      }
      size = Math.min(whole * 0.74, wide / least);
      rows.push(line.words.slice(0, cut), line.words.slice(cut));
    }
    const words = [];
    const under = translate ? span.under : "", small = under ? Math.min(Math.max(13, size * 0.52), 17, 17 * wide / Math.max(1, ink.measure(under, 17, 600))) : 0;
    const tall = rows.length * size * 1.16 + (small ? small * 1.5 : 0), top = y - tall / 2;
    rows.forEach((row, r) => {
      const start = row[0].at;
      for (const word of row) words.push({ word, x: x + 16 + ink.measure(line.text.slice(start, word.at), size), y: top + (r + 0.5) * size * 1.16 });
    });
    return { words, size, small, under, x, top, tall, low: top + rows.length * size * 1.16 + small * 0.75 };
  }
  draw(g, t, alpha) {
    const area = this.area(), key = `${area.x}|${area.w}|${area.y}`;
    if (key !== this.key) {
      this.key = key;
      this.clear();
    }
    for (const span of this.spans) {
      const { line, from, to, joined } = span;
      if (from - 0.04 > t) break;
      const leave = joined ? clamp((to - 0.02 - t) / 0.07) : clamp((to + 0.14 - t) / 0.14), come = clamp((t - from + 0.04) / 0.12), seen = alpha * Math.min(come, leave);
      if (seen <= 0) continue;
      let set = this.set.get(span);
      if (!set) this.set.set(span, set = this.lay(span, area));
      this.line(g, set, line, t, seen, (1 - (1 - (1 - come) ** 3)) * -10, clamp((t - from) / Math.max(0.2, to - from)));
    }
    g.globalAlpha = 1;
  }
  line(g, set, line, t, alpha, slide, done) {
    const { ink, tints, chroma } = this.show, { size } = set, put = (s, x, y, a) => {
      if (a <= 3e-3) return;
      g.globalAlpha = a;
      g.drawImage(s.canvas, x - s.pad, y - s.mid, s.w, s.h);
    };
    for (const { word, x, y } of set.words) {
      const at = x + slide;
      if (!line.timed) {
        put(ink.get(word.text, size, "lit"), at, y, alpha);
        continue;
      }
      // Only words with a time of their own are told apart.
      const sung = clamp((t - word.from + 0.05) / 0.09), now = sung * (1 - clamp((t - word.to) / 0.16)), part = now * Math.min(1.8, size * 0.055) * Math.min(1, chroma);
      if (part > 0.05) {
        put(ink.get(word.text, size, tints[1]), at - part, y, alpha * now * 0.7);
        put(ink.get(word.text, size, tints[0]), at + part, y, alpha * now * 0.7);
      }
      put(ink.get(word.text, size, "lit"), at, y, alpha * mix(0.6, 1, sung));
      put(ink.get(word.text, size, tints[0]), at, y, alpha * now);
    }
    if (set.under) put(ink.get(set.under, set.small, "lit", 600), set.x + 16 + slide, set.low, alpha * 0.8);
    g.globalAlpha = alpha * 0.34;
    g.fillStyle = "#fff";
    g.fillRect(set.x, set.top, 2.5, set.tall);
    g.globalAlpha = alpha;
    g.fillStyle = tints[0];
    g.fillRect(set.x, set.top, 2.5, set.tall * done);
  }
};
// ---- words or none, for one song
/** What the listener chose for single songs, by source and the song's own number there: "show" or "hide"; no entry means as everywhere. Kept on this computer. */
var CHOICES = "shardlight:lyrics:v1";
var SongChoice = class {
  constructor(folium) {
    this.folium = folium;
    this.subs = new Set();
    this.everywhere = true;
    this.kept = {};
    try {
      const read = JSON.parse(localStorage.getItem(CHOICES) ?? "{}");
      if (read && typeof read === "object" && !Array.isArray(read)) this.kept = read;
    } catch {
    }
  }
  /** The song that plays, or null while the player does not say for certain which one it is. `title` is what the picture was opened for. */
  current(title) {
    try {
      const { song } = this.folium.playback?.getState?.() ?? {};
      if (!song?.source || !song.id || title && song.title && title !== song.title) return null;
      return { key: `${song.source}\n${song.id}`, title: song.title, artist: song.artist };
    } catch {
      return null;
    }
  }
  of(song) {
    const own = song && Object.hasOwn(this.kept, song.key) ? this.kept[song.key] : null;
    return own === "show" || own === "hide" ? own : null;
  }
  shown(song) {
    const own = this.of(song);
    return own ? own === "show" : this.everywhere;
  }
  set(song, value) {
    if (value) this.kept[song.key] = value;
    else delete this.kept[song.key];
    let saved = true;
    try {
      localStorage.setItem(CHOICES, JSON.stringify(this.kept));
    } catch {
      saved = false;
    }
    this.tell();
    return saved;
  }
  all(on) {
    if (this.everywhere === on) return;
    this.everywhere = on;
    this.tell();
  }
  tell() {
    for (const fn of [...this.subs]) fn();
  }
};
var setupChoice = (folium, choice) => {
  const names = (zh) => zh ? { null: "跟随全局", show: "显示歌词", hide: "隐藏歌词" } : { null: "As everywhere", show: "Show", hide: "Hide" };
  const panel = (root, ctx) => {
    const zh = isChinese(ctx.locale), box = document.createElement("div"), row = document.createElement("label"), check = document.createElement("input"), name = document.createElement("div"), buttons = document.createElement("div"), note = document.createElement("small"), made = {};
    box.style.cssText = "display:grid;gap:10px;font:inherit;color:inherit;line-height:1.6;padding:4px 0";
    check.type = "checkbox";
    check.onchange = () => ctx.settings.set({ lyrics: check.checked });
    row.append(check, zh ? " 全局：显示歌词（所有碎光样式）" : " Everywhere: show lyrics (all Shardlight styles)");
    buttons.style.cssText = "display:flex;gap:8px;flex-wrap:wrap";
    for (const [value, text] of Object.entries(names(zh))) {
      const b = made[value] = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      b.onclick = () => {
        const song = choice.current();
        if (song && !choice.set(song, value === "null" ? null : value)) note.textContent = zh ? "没能存下来，重启后会失效。" : "Could not be saved; it will be gone after a restart.";
      };
      buttons.appendChild(b);
    }
    note.textContent = zh ? "隐藏后直接用整幅可视化，切歌和重启后都记得。Folia 自己关闭了歌词时，以 Folia 为准。" : "Hidden, the full picture stays on. Remembered for the song. If Folia itself has lyrics turned off, that comes first.";
    const render = () => {
      const song = choice.current(), own = String(choice.of(song));
      check.checked = choice.everywhere;
      name.textContent = song ? `${zh ? "本曲：" : "This song: "}${song.title}${song.artist ? ` · ${song.artist}` : ""}` : zh ? "没有正在播放的歌曲" : "No song is playing";
      for (const [value, b] of Object.entries(made)) {
        const on = song && own === value;
        b.disabled = !song;
        b.setAttribute("aria-pressed", String(Boolean(on)));
        b.style.cssText = `cursor:pointer;border:1px solid currentColor;border-radius:10px;padding:6px 12px;color:inherit;background:${on ? "rgba(128,128,128,0.35)" : "transparent"};font-weight:${on ? 700 : 400};opacity:${song ? 1 : 0.5}`;
      }
    };
    box.append(row, name, buttons, note);
    root.appendChild(box);
    choice.subs.add(render);
    const timer = setInterval(render, 1e3);
    render();
    return () => {
      clearInterval(timer);
      choice.subs.delete(render);
      box.remove();
    };
  };
  const section = folium.registries.settingsSections?.register({
    id: "song-lyrics",
    label: label("本曲歌词", "Lyrics of this song"),
    settings: [toggle("words", "lyrics", "显示歌词", "Show lyrics", true)],
    settingsPanel: panel
  });
  const settings = section?.settings, sync = () => choice.all(settings?.get?.()?.lyrics !== false);
  sync();
  const off = settings?.onChange?.(sync);
  try {
    folium.registries.commands?.register({
      id: "song-lyrics",
      label: label("碎光：显示或隐藏本曲歌词", "Shardlight: show or hide the lyrics of this song"),
      globalShortcut: true,
      run() {
        const song = choice.current();
        if (!song) return "没有正在播放的歌曲 / No song is playing";
        const next = choice.shown(song) ? "hide" : "show";
        choice.set(song, next);
        return `${song.title}: ${next === "show" ? "显示歌词 / lyrics shown" : "隐藏歌词 / lyrics hidden"}`;
      }
    });
  } catch (error) {
    folium.log?.warn?.("song-lyrics command", error);
  }
  return () => off?.();
};
// ---- the show: words, picture, and the way from one to the other
var FOLD = 0.7;
var TRAVEL = 0.26;
var kept = null;
var Show = class {
  constructor(folium, id, stage, canvas, ctx, { top = false, choice = null } = {}) {
    Object.assign(this, { folium, id, stage, canvas, ctx, top, choice });
    this.above = new TopLine(this);
    this.pen = canvas.getContext("2d");
    this.seed = seedOf(ctx.seed ?? ctx.song?.title);
    this.ink = new Ink(1);
    this.pulse = new Pulse();
    this.song = `${ctx.seed ?? ""}\n${ctx.song?.title ?? ""}\n${ctx.song?.artist ?? ""}`;
    const before = kept && kept.id === id && performance.now() - kept.at < 1500 ? kept : null;
    kept = null;
    this.dimmer = new Glide(before ? before.dim : 1);
    this.voice = new Glide(1);
    this.cues = before?.song === this.song ? before.cues : new Map();
    this.fresh = true;
    this.tension = 0;
    this.out = -1;
    this.prev = null;
    this.now = NaN;
    this.asked = 0;
    this.configure();
  }
  /** Whether words are wanted at all. What Folia itself says comes first, then what was chosen for this song. */
  wanted() {
    const { ctx } = this;
    if (ctx.isPreview || ctx.staticMode) return true;
    return ctx.getDisplay().showText !== false && (this.choice?.shown(this.choice.current(ctx.song?.title)) ?? true);
  }
  configure(poll=false) {
    const { ctx, folium } = this, raw = ctx.getSettings(), display = ctx.getDisplay(), theme = ctx.getTheme(), duration = ctx.getDuration();
    // The host announces every change, a new current line too; only these matter here.
    const lines=ctx.lines;
    const cached=poll && lines===this.source && lines?.length===this.lineCount && this.signature!=null && performance.now()<this.audit;
    const text = cached?this.signature:(lines ?? []).map((l) => `${l.startTime}|${l.fullText}|${l.translation ?? ""}|${l.words?.length ?? 0}|${l.words?.at(-1)?.startTime ?? ""}`).join("\n");
    if(!cached){this.signature=text;this.source=lines;this.lineCount=lines?.length;this.audit=performance.now()+3500;}
    const wanted = this.wanted(), force = this.force();
    // A fresh settings object with unchanged values must not restart a multi-frame layout.
    const state = [text,force,JSON.stringify(raw),duration,display.lyricsFontScale,display.hideTranslationSubtitle,wanted];
    let family=CHINESE;
    try {family=folium.theme.resolveFontStack(theme);} catch {}
    state.push(family);
    if (this.state?.every((x, i) => x === state[i])) return;
    this.state = state;
    const opt=readOptions(WORD_BASE,WORD_FIELDS,raw);
    opt.backdrop=raw.backdrop;
    opt.autoGap=opt.chorus!=="never";
    if(opt.autoGap && typeof raw.cues==="string") opt.cues=raw.cues;
    const level=levelOf(raw);
    if(level==="off" || level==="low"){
      opt.camera=level==="off"?0:.5;
      opt.charms=false;
      if(level==="off")opt.outline=false;
    }
    this.opt = opt;
    keepBehind(this.id, opt.backdrop === "host");
    this.duration = duration;
    this.feel = opt.feel;
    const reading = `${opt.estimate}|${opt.hold}|${opt.feel > 0}|${wanted}|${text}`;
    if (reading !== this.reading) {
      this.reading = reading;
      // Without words the picture stays open from beginning to end.
      this.lines = wanted ? readLines(ctx.lines, opt) : [];
      if(!this.top)this.words = new Verse(this);
    }
    this.ranges = this.top || !wanted ? [] : sections(ctx, opt, force);
    this.above.read(this.lines, this.ranges, this.top);
    const plan = JSON.stringify([opt.chorus, opt.autoGap, opt.gap, opt.rest, opt.edges, opt.onBeat, opt.wait, opt.leave, opt.cues, opt.estimate, opt.hold, duration, wanted, text]);
    if (plan !== this.plan) {
      if (this.plan) this.cues.clear();
      this.plan = plan;
    } else this.adopt();
    const own = opt.font !== "theme";
    this.ink.stretch = own ? "expanded " : "";
    this.ink.style(own ? `"${FACE}",${family}` : family, Math.round(opt.weight));
    this.size = clamp(opt.size * (display.lyricsFontScale ?? 1), 0.5, 1.8);
    this.translate = opt.translation && !display.hideTranslationSubtitle;
    this.decor = opt.outline;
    this.charms = opt.charms;
    this.camera = opt.camera;
    this.above.clear();
    const layoutKey=[reading,opt.size,opt.weight,opt.font,family,this.size,this.decor,this.charms,this.camera,opt.feel].join("|");
    if(this.layoutKey!==layoutKey){this.layoutKey=layoutKey;this.words?.lay();}
  }
  resize() {
    const { stage, canvas } = this, { width, height, view } = stage;
    const density = Math.min(globalThis.devicePixelRatio ?? 1, 2, Math.sqrt((stage.settings.quality==="low"?18e5:stage.settings.quality==="auto"?42e5:6e6) / (width * height))), w = Math.max(1, Math.round(width * density)), h = Math.max(1, Math.round(height * density));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    this.view = view;
    this.portrait = view.portrait;
    this.pixels = view.scale * density;
    // The camera comes close to the words, so they are drawn a little larger.
    const eco=stage.settings.quality==="low";
    this.ink.limit=eco?11e6:28e6;
    const sharp = this.pixels * (eco?1.05:1.2);
    if (this.ink.scale !== sharp) {
      this.ink.scale = sharp;
      this.ink.clear();
    }
    this.place = lookLayout(view, stage.style.edge, stage.frameLook.letterbox);
    this.above.clear();
    this.words?.lay();
  }
  time() {
    const { ctx } = this;
    if (!ctx.staticMode) return ctx.lyricTime.get();
    const line = this.lines[0] && (this.lines.find((l) => l.start >= (ctx.lines[ctx.staticLineIndex ?? 0]?.startTime ?? 0) - 1e-3) ?? this.lines[0]);
    return line ? line.words.at(-1).to + 0.1 : 0;
  }
  // ---------------------------------------------------------------- when the picture opens
  /** The hits of the whole song, if they are known as far as `until`. */
  score(until) {
    const { local } = this.stage, job = local?.enabled && local.matched ? local.job : null;
    if (job?.near && job.near.from <= Math.max(0, until - 12) && job.near.to >= until) return job.near.track;
    return job?.track && (job.done || job.to >= Math.min(until, this.duration || Infinity)) ? job.track : null;
  }
  /** What is known of the loudness of this song, once it has been analysed. */
  force() {
    const { local } = this.stage;
    return local?.enabled && local.matched && local.job?.force || null;
  }
  /** The ranges were drawn anew while the song plays, for its loudness has become known. A picture that is open stays open. */
  adopt() {
    const t = this.now;
    for (const [key, cue] of [...this.cues]) {
      if (this.ranges.some((r) => `${r.from}|${r.to}` === key)) continue;
      if (t >= cue.back && t < cue.back + FOLD) continue;
      const open = t >= cue.out && t < cue.back, range = open && this.ranges.find((r) => t >= r.from && t < r.to);
      if (!open || range) this.cues.delete(key);
      if (range) this.cues.set(`${range.from}|${range.to}`, { ...cue, back: this.backOf(range) });
    }
  }
  /** When the words come back after a range. */
  backOf(range) {
    const { opt, duration } = this;
    return duration && range.to >= duration - 0.05 ? Infinity : range.to - (range.sure ? Math.min(opt.leave, (range.to - range.from) * 0.3) : opt.leave);
  }
  /** The beat a range opens on: the first strong one, unless a clearly longer silence leads up to one a little later. Never later than the longest wait. */
  beatFor(range, track) {
    if (range.drop) {
      // Heard in the loudness: the strongest beat right there.
      let best = null, most = 0;
      for (let i = track.upTo(range.drop - 0.45); i < track.at.length && track.at[i] <= range.drop + 0.9; i += 1) {
        const worth = track.size[i] + (track.kinds[i] & KICK ? 0.3 : 0) + Math.min(1, i ? track.at[i] - track.at[i - 1] : 1);
        if (worth > most + 0.05) {
          most = worth;
          best = track.at[i];
        }
      }
      return best ?? range.drop;
    }
    const { opt } = this, end = Math.min(range.from + opt.wait, range.to - (range.sure ? opt.leave * 0.5 + 0.8 : Math.max(4, opt.gap * 0.5)), range.first ? Math.max(range.first - 0.5, range.from + 1) : Infinity);
    let best = null, most = 0;
    for (let i = track.upTo(range.from - 0.05); i < track.at.length && track.at[i] <= end; i += 1) {
      const at = track.at[i], since = at - (i ? track.at[i - 1] : 0);
      if (track.size[i] < 0.55) continue;
      const worth = Math.min(since, 3) - 0.2 * (at - range.from) + (track.kinds[i] & KICK ? 0.15 : 0);
      if (best === null || worth > most + 0.3) {
        most = worth;
        best = at;
      }
    }
    return best;
  }
  /** Decides once for every range: words go at `out`, the picture bursts at `hit`, words are back at `back`. */
  cueFor(range, t, engine) {
    const key = `${range.from}|${range.to}`, { opt, cues } = this;
    let cue = cues.get(key);
    const back = this.backOf(range);
    if (cue) return cue;
    const make = (hit, power, lead = 0.545, late = false) => {
      // A beat right after the last word gets a shorter run-up, so that the word is not cut off.
      cue = { out: Math.min(hit - Math.min(lead, 0.26), Math.max(hit - lead, range.from - 0.1)), hit, back, power, from: range.from };
      // Heard only now: the bars rise at once and the row travels while they do.
      if (late) Object.assign(cue, { out: hit, late });
      if (back - hit < (range.sure ? 0.7 : 1.5)) cue = { out: Infinity, hit: Infinity, back: Infinity, power: 0, from: range.from };
      cues.set(key, cue);
      return cue;
    };
    if (range.from <= 0) return make(-1e6, 0);
    if (!opt.onBeat) return t >= range.from - 0.1 || this.score(range.from) ? make(range.from + 0.75, 0.5) : null;
    const track = this.score((range.drop ?? range.from) + opt.wait + 3);
    if (track) {
      const hit = this.beatFor(range, track);
      // Only now known for a chorus, with the words still standing: the picture opens on the next beat, not from one frame to the next.
      if (range.drop && !this.landed && t > (hit ?? range.drop) + 0.3 && t < range.to - 4) return Pulse.kick(engine, 0.55) ? make(t, 0.8, 0, true) : null;
      return hit === null ? make(range.from + Math.min(opt.wait, 1.5, (range.to - range.from) * 0.3), 0.35) : make(hit, 1);
    }
    // Listening along: the beat that opens the picture is only known once it has been heard, so the words fold on it.
    const since = t - range.from;
    if (since > (this.landed ? 1.5 : opt.wait) && this.landed) return range.sure || range.to - t >= opt.gap ? make(-1e6, 0) : null;
    if (since >= 0 && since < opt.wait && Pulse.kick(engine, 0.55) && range.to - t >= Math.min(opt.gap, 6)) return make(t, 0.8, 0, true);
    if (since >= opt.wait && range.to - t >= Math.min(opt.gap, 6)) return make(t + 0.545, 0.35);
    return null;
  }
  cueAfter(line) {
    let found = null;
    for (const cue of this.cues.values()) if (cue.from >= line.start && cue.out < Infinity && (!found || cue.out < found.out)) found = cue;
    return found;
  }
  /** How the picture stands at song time `t`. It follows from the time alone, so a seek lands right. */
  poseAt(t, dim) {
    if (!this.lines.length || this.top) return OPEN;
    const part = (a, b) => clamp((t - a) / (b - a)), soon = (x) => 1 - (1 - x) ** 4, glide = (x) => x * x * (3 - 2 * x), dash = (x) => x * x * (2.4 - 1.4 * x);
    const words = { phase: "words", f: 0, squash: 1, show: 0, dim, burst: 0, keep: 0 };
    // The row never lies down flat and never waits: it draws in, keeps playing while it travels, and arrives with the beat.
    for (const { out, hit, back, power, late } of this.cues.values()) {
      if (t < out || t >= back + FOLD) continue;
      if (t < hit) return { phase: "squeeze", power, f: dash(part(out, hit)), squash: 1 - 0.4 * glide(part(out, mix(out, hit, 0.6))), show: 0, dim: mix(dim, 0.12, part(out, hit) ** 1.4), burst: 0, keep: 0 };
      if (t < back) {
        const a = t - hit;
        const coming = late && a < TRAVEL;
        return { phase: "full", power, late: coming, f: coming ? soon(a / TRAVEL) : 1, squash: 1 + 0.14 * power * Math.exp(-a / 0.22), show: soon(clamp((late ? a - 0.1 : a) / 0.34)), dim: 1 + 0.35 * power * Math.exp(-a / 0.25), burst: power > 0.5 ? power * Math.exp(-a / 0.075) : 0, keep: power * clamp(1.3 - a * 1.2) };
      }
      return { phase: "fold", fold: part(back, back + FOLD), f: 1 - glide(part(back, back + 0.6)), squash: 1 - 0.5 * Math.sin(Math.PI * part(back, back + FOLD)), show: 1 - soon(part(back, back + 0.3)), dim: mix(1, dim, soon(part(back, back + 0.5))), burst: 0, keep: 0 };
    }
    return words;
  }
  update(dt, engine, playhead) {
    const { ctx, opt, stage } = this, { style } = stage;
    this.asked += dt;
    // The player may name the song a moment after the picture has opened for it.
    if (this.duration !== ctx.getDuration() || this.asked > 0.5) {
      this.asked = 0;
      this.configure(true);
    }
    const t = ctx.staticMode ? this.time() : playhead;
    if (!Number.isFinite(t) || !this.view) return;
    // The picture runs ahead by what is set for the loudspeakers, as its drums do; the words keep the host's time.
    const tm = t + (engine.drums.scored ? this.stage.local?.early ?? 0 : 0);
    const jump = this.prev !== null && Math.abs(t - this.prev) > 0.35;
    if (jump || this.prev === null) {
      this.pulse.reset();
      this.landed = true;
      // What was decided by listening counts for that pass only.
      if (jump) this.cues.clear();
    }
    this.prev = t;
    const quick = this.fresh || ctx.staticMode;
    this.fresh = false;
    const range = this.ranges.find((r) => tm >= r.from && tm < r.to);
    if (!ctx.staticMode && this.lines.length && !this.top) {
      for (const r of this.ranges) if (r === range || r.from > t && r.from - t < 30) if (r === range || this.score((r.drop ?? r.from) + opt.wait + 3)) this.cueFor(r, tm, engine);
      if (!range) this.landed = false;
    }
    this.pulse.step(dt, engine, mix(0.99, 0.85, clamp(opt.keen / 2)));
    const act = this.pulse.on ? 1 : 0, show = (glide, goal, time, curve) => {
      glide.to(goal, quick ? 0 : time, curve);
      glide.step(quick ? 1 : dt);
    };
    show(this.dimmer, act ? opt.strength : opt.calm, act ? 0.25 : 1.6, act ? settle : ease5);
    show(this.voice, ctx.getDisplay().showText === false && !ctx.isPreview ? 0 : 1, 0.35, ease5);
    style.pose = this.top ? OPEN : ctx.staticMode ? { ...OPEN, phase: "words", f: 0, show: 0, dim: 0.75 } : this.poseAt(tm, this.dimmer.value);
    if (style.settings.reduceFlash && style.pose !== OPEN && !ctx.staticMode) {
      // No fall into black and no flash out of it: the row alone makes the change.
      const { pose } = style;
      pose.dim = pose.phase === "squeeze" ? this.dimmer.value : Math.min(1, pose.dim);
      pose.burst *= style.settings.fixed ? 0 : .4;
      pose.keep = 0;
    }
    if (!this.lines.length) style.pose = OPEN;
    // Tie the handoff to song time, including seeks and low refresh rates.
    const fold=style.pose.fold;
    const topMix=fold!=null ? 1-smoothstep(0,.58,fold) : style.pose.phase==="full" && !style.pose.late ? 1 : 0;
    this.topAlpha=this.voice.value*topMix;
    this.over=topMix>0 ? this.above.room(t)*topMix : 0;
    style.quiet = this.over;
    if (stage.foreign) stage.foreign.style.opacity = style.pose.show.toFixed(3);
    this.alpha = this.voice.value * (fold==null ? 1 : smoothstep(.06,.78,fold));
    this.kick = engine.drums.pump.value * (style.settings.fixed ? 0 : style.settings.gentle ? .3 : 1);
    this.motion = opt.move * clamp(style.settings.motion, 0, 1.3);
    this.chroma = opt.ghost * clamp(style.settings.chroma, 0, 1.4);
    this.tension += ((style.pose.phase === "words" ? engine.tension : 0) - this.tension) * ease(dt, 0.45);
    // How long ago the words began to fold up; below zero while they stand.
    this.out = -1;
    if (!ctx.staticMode) for (const { out, hit, late } of this.cues.values()) {
      const end = late ? hit + TRAVEL : hit;
      if (tm >= out && tm < end) this.out = (tm - out) * 0.545 / Math.max(0.05, Math.min(0.545, end - out));
    }
    this.now = t;
    this.step = dt;
  }
  draw() {
    const { pen: g, canvas, stage, pixels } = this;
    if (!this.view || !Number.isFinite(this.now)) return;
    const marks = stage.local?.marks && !this.ctx.staticMode && !this.ctx.isPreview;
    if (marks) this.log(stage.engine.drums);
    const { late } = stage.style.pose, phase = late ? "squeeze" : stage.style.pose.phase, hidden = !marks && (!this.lines.length || phase === "full" && this.over <= 0 || (this.alpha <= 0 && !(this.over>0 && this.topAlpha>0)));
    if (hidden && this.blank) {
      if (this.lines.length && phase === "full" && !this.top) {
        if (!this.words.laid && !timed("words", () => this.words.build())) return;
        const pages=this.words.pages;
        let next=this.words.upcoming??0;
        while(next>0 && pages[next-1].from>this.now)next--;
        while(next<pages.length && pages[next].from<=this.now)next++;
        this.words.upcoming=next;
        if(next<pages.length)this.words.prefetch(next,this.now);
      }
      return;
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    if (this.blank !== hidden) canvas.style.visibility = hidden ? "hidden" : "visible";
    this.blank = hidden;
    if (hidden) return;
    g.setTransform(pixels, 0, 0, pixels, 0, 0);
    const { accent, glow } = stage.palette;
    // While colours cross-fade the words keep their old inks, so that they are not drawn anew in every frame.
    if (!this.tones || stage.palette === stage.paletteGoal && this.toned !== stage.palette) {
      this.toned = stage.palette;
      this.tones = true;
      this.tints = [css(mixColor(accent, [1, 0.1, 0.55], 0.45)), css(mixColor(glow, [0.1, 0.9, 1], 0.35))];
    }
    if (!this.top && this.lines.length && phase !== "full" && this.alpha > 0) {
      this.words.draw(g, this.now, this.step);
    }
    if (this.over > 0 && this.topAlpha > 0) {
      g.setTransform(pixels,0,0,pixels,0,0);
      this.above.draw(g, this.now, this.topAlpha);
    }
    if (marks) this.drawMarks(g);
    g.globalAlpha = 1;
  }
  /** For checking by ear: what the mod takes for a kick and a snare, and whether it knows the song or listens live. */
  log(drums) {
    if(!this.hits || this.now<this.logTime-.06 || this.now>this.logTime+.4 || this.known!==drums.scored || drums.pump.count<this.logged){
      this.hits=[]; this.logged=-1;
    }
    this.logTime=this.now;
    this.known = drums.scored;
    if (this.logged === drums.pump.count) return;
    this.logged = drums.pump.count;
    for (const x of drums.struck) {
      const kind=x.both?"K+S":x.kind==="kick"?"K":"S";
      const opt=this.stage.settings;
      const weight=beamWeight(opt,x);
      const beam=!opt.beams?"关":this.stage.style?.rush?"连鼓":
        weight===0?"不推":weight<1?"弱推":x.kind==="snare"?"轻推":"主推";
      const stamp=Number.isFinite(x.at)?x.at:this.now;
      const score=Number.isFinite(x.score)?Math.round(100*x.score):"–";
      this.hits.push({text:stamp.toFixed(3)+"s   "+kind+"   "+score+"   "+beam,kind,t:this.now});
    }
    if(this.hits.length>5)this.hits.splice(0,this.hits.length-5);
  }
  drawMarks(g) {
    const { w } = this.view;
    this.hits=(this.hits??[]).filter(x=>this.now-x.t<1.6);
    g.save();
    g.textAlign="right"; g.textBaseline="middle";
    g.font="600 18px "+CHINESE;
    for(let i=0;i<this.hits.length;i++){
      const x=this.hits[this.hits.length-1-i], y=222-25*i;
      g.globalAlpha=clamp((1.6-this.now+x.t)*3);
      g.fillStyle="rgba(8,14,24,.76)";
      const width=g.measureText(x.text).width;
      g.fillRect(w-54-width,y-12,width+26,24);
      g.fillStyle=x.kind==="K"?"#fff":x.kind==="S"?"#8fd0ff":"#ffd27a";
      g.fillText(x.text,w-40,y);
    }
    g.restore();
    g.textAlign="right";g.textBaseline="middle";
    const s = Math.max(0, this.now);
    g.globalAlpha = 0.75;
    g.fillStyle = "#fff";
    g.font = `500 15px ${CHINESE}`;
    g.fillText(`${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}  ${this.known ? "整曲分析 · 秒 / 鼓 / 分 / 斜边" : "实时识别 · 秒 / 鼓 / 分 / 斜边"}`, w - 40, 256);
    const { pace } = this.stage;
    const phrase=this.stage.style?.phrase;
    const detail=phrase?.ready ? "旋律轻推  "+Math.round(phrase.speed*this.stage.style.settings.motion)+" /s    持续 "+Math.round(100*phrase.hold)+"%    起音 "+Math.round(100*phrase.activity)+"%" : "";
    [pace.rates, pace.text, pace.change,detail, this.stage.style.rush?"连续外推":this.stage.style.director?.main?"主底鼓":({auto:"自动",hide:"隐藏",phrase:"旋律",old:"原版"})[this.stage.style.director?.mode]].filter(Boolean).forEach((line, i) => g.fillText(line, w - 40, 278 + i * 22));
    g.textAlign = "left";
    g.textBaseline = "alphabetic";
  }
  subtitle(g, text, x, y, size, alpha) {
    if (!text || !this.translate || alpha <= 3e-3) return;
    const natural = this.ink.measure(text, size, 600), width = this.place.words[2], own = natural > width ? Math.max(size * 0.6, size * width / natural) : size;
    const s = this.ink.get(text, own, "lit", 600);
    g.globalAlpha = alpha * 0.92;
    g.drawImage(s.canvas, x - s.w / 2, y - s.mid, s.w, s.h);
  }
  leave() {
    kept = { id: this.id, at: performance.now(), song: this.song, dim: this.dimmer.value, cues: this.cues };
    this.stage.style.pose = OPEN;
    this.ink.clear();
    this.canvas.width = this.canvas.height = 1;
  }
};
// ---- registration
/** Folia draws its own background under a style whether it can be seen or not. This one covers it whole, so it is
    asked for only where the user has chosen it; the choice is read when the style is registered. */
var BEHIND = "shardlight:folia-background:";
var behind = (id) => {
  try {
    return localStorage.getItem(BEHIND + id) === "1";
  } catch {
    return false;
  }
};
var keepBehind = (id, wanted) => {
  if (wanted === behind(id)) return;
  try {
    if (wanted) localStorage.setItem(BEHIND + id, "1");
    else localStorage.removeItem(BEHIND + id);
  } catch {
  }
};

function activate(folium) {
  const local = new LocalScore(folium), disposeLocal = setupPanel(folium, local), choice = new SongChoice(folium), disposeChoice = setupChoice(folium, choice), unwatch = power.watch();
  // Two effects, told apart by where the words are; all else is a setting of each.
  for (const [i, [id, zh, en, top]] of [
    ["shardlight", "碎光 · 大字歌词", "Shardlight Large Lyrics", false],
    ["shardlight-topline", "碎光 · 顶栏歌词", "Shardlight Top Line", true]
  ].entries()) {
    const hosted = behind(id);
    folium.registries.visualizers.register({
      id,
      label: label(zh, en),
      order: 464 + i,
      settings: simpleSettings(top),
      hostLayers: { background: hosted, subtitles: false },
      mount(container, ctx) {
        held.clear();
        const stage = takeStage("prism", folium);
        stage.local = local;
        stage.hosted = hosted;
        // The stage outlives a change of song; its settings are read anew.
        stage.values = null;
        const canvas = document.createElement("canvas");
        canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none";
        const show = new Show(folium, id, stage, canvas, ctx, { top, choice });
        stage.scenario = show;
        timed("mount", () => stage.attach(container, ctx));
        container.appendChild(canvas);
        const leaveTake=local.recorder.mount(stage,ctx,container);
        const again = () => {
          show.configure();
          stage.wake(0.8);
        }, off = ctx.onChange(() => show.configure());
        choice.subs.add(again);
        return () => {
          off?.();
          leaveTake();
          choice.subs.delete(again);
          show.leave();
          stage.scenario = null;
          canvas.remove();
          restStage(stage);
        };
      }
    });
  }
  return () => {
    local.recorder.detach?.();
    unwatch();
    disposeLocal();
    disposeChoice();
    disposeStages();
    releaseFace();
  };
}
export default activate;
