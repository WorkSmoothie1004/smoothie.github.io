// WebGL2 렌더러: 깊이 메쉬 장면 패스 → 후처리 패스
import { SCENE_VS, SCENE_FS, QUAD_VS, POST_FS, OVERLAY_FS } from './glsl.js';
import { CAM_DIST, cameraBasis, mat4View, mat4Perspective, mat4Mul } from './camera.js';
import { FX_DEFAULTS, FX_KEYS } from './fx.js';

const GRID = 288; // 격자 해상도 (칸 수)
const UV_MARGIN = 0.2; // 이미지 바깥으로 넓힌 여유(거울 반사로 채움)

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error('셰이더 컴파일 실패: ' + log);
  }
  return s;
}

function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('셰이더 링크 실패: ' + gl.getProgramInfoLog(p));
  const uniforms = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    uniforms[info.name] = gl.getUniformLocation(p, info.name);
  }
  return { p, u: uniforms };
}

const fxUniform = (key) => 'u' + key[0].toUpperCase() + key.slice(1);

export class Renderer {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('이 브라우저는 WebGL2를 지원하지 않아 영상 엔진을 쓸 수 없습니다.');
    this.gl = gl;
    this.sources = new Map();
    this.showDepth = false; // true 면 색 대신 깊이 맵을 보여 준다
    this.scene = program(gl, SCENE_VS, SCENE_FS);
    this.post = program(gl, QUAD_VS, POST_FS);
    this.overlay = program(gl, QUAD_VS, OVERLAY_FS);
    this.overlayTex = null;
    this._buildGrid();
    this._buildQuad();
    this.fbos = [];
    this.setSize(canvas.width || 1280, canvas.height || 720);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    this.aniso = aniso ? { ext: aniso, max: Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) } : null;
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  }

  _buildGrid() {
    const gl = this.gl;
    const n = GRID + 1;
    const verts = new Float32Array(n * n * 2);
    let k = 0;
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        verts[k++] = -UV_MARGIN + (x / GRID) * (1 + 2 * UV_MARGIN);
        verts[k++] = -UV_MARGIN + (y / GRID) * (1 + 2 * UV_MARGIN);
      }
    const idx = new Uint32Array(GRID * GRID * 6);
    k = 0;
    for (let y = 0; y < GRID; y++)
      for (let x = 0; x < GRID; x++) {
        const a = y * n + x, b = a + 1, c = a + n, d = c + 1;
        idx[k++] = a; idx[k++] = c; idx[k++] = b;
        idx[k++] = b; idx[k++] = c; idx[k++] = d;
      }
    this.gridVao = gl.createVertexArray();
    gl.bindVertexArray(this.gridVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.gridCount = idx.length;
  }

  _buildQuad() {
    const gl = this.gl;
    this.quadVao = gl.createVertexArray();
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
  }

  get width() { return this.canvas.width; }
  get height() { return this.canvas.height; }
  get aspect() { return this.canvas.width / this.canvas.height; }

  setSize(w, h) {
    const gl = this.gl;
    if (this.canvas.width === w && this.canvas.height === h && this.fbos.length) return;
    this.canvas.width = w;
    this.canvas.height = h;
    for (const f of this.fbos) {
      gl.deleteFramebuffer(f.fb);
      gl.deleteTexture(f.tex);
      gl.deleteRenderbuffer(f.rb);
    }
    this.fbos = [this._makeFbo(w, h), this._makeFbo(w, h)];
  }

  _makeFbo(w, h) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('프레임버퍼 생성 실패');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb, tex, rb };
  }

  hasSource(key) { return this.sources.has(key); }
  getSource(key) { return this.sources.get(key); }

  /**
   * 소스(이미지 + 깊이) 텍스처를 올린다.
   * @param {string} key
   * @param {ImageBitmap|HTMLCanvasElement|HTMLVideoElement} image 영상이면 지금 보이는 장면이 올라간다
   * @param {{width:number,height:number,data:Uint8Array,focus?:number}} depth
   */
  setSource(key, image, depth) {
    const gl = this.gl;
    this.dropSource(key);
    const live = !!image.videoWidth; // 영상은 장면마다 다시 올리므로 밉맵을 만들지 않는다
    const width = image.videoWidth || image.width;
    const height = image.videoHeight || image.height;
    const color = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, color);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    if (!live) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, live ? gl.LINEAR : gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.ext.TEXTURE_MAX_ANISOTROPY_EXT, this.aniso.max);
    const src = { color, depth: null, aspect: width / height, width, height, focus: 0.5, live };
    this.sources.set(key, src);
    this.setDepth(key, depth);
  }

  /** 영상 클립의 지금 장면을 이미 만든 텍스처에 다시 올린다 */
  updateSource(key, video) {
    const gl = this.gl;
    const src = this.sources.get(key);
    if (!src || !video.videoWidth) return false;
    gl.bindTexture(gl.TEXTURE_2D, src.color);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, video);
    return true;
  }

  /** 깊이 맵만 교체 (AI 깊이가 나중에 도착했을 때) */
  setDepth(key, depth) {
    const gl = this.gl;
    const src = this.sources.get(key);
    if (!src) return;
    if (src.depth) gl.deleteTexture(src.depth);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, depth.width, depth.height, 0, gl.RED, gl.UNSIGNED_BYTE, depth.data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    src.depth = tex;
    src.focus = depth.focus ?? 0.5;
  }

  dropSource(key) {
    const src = this.sources.get(key);
    if (!src) return;
    this.gl.deleteTexture(src.color);
    if (src.depth) this.gl.deleteTexture(src.depth);
    this.sources.delete(key);
  }

  /** 한 샷을 FBO에 그린다. shot: { layers:[{src,mix}], cam, strength, safeZoom } */
  _drawShot(fbo, shot) {
    const gl = this.gl;
    const { p, u } = this.scene;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo.fb);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(p);
    gl.bindVertexArray(this.gridVao);
    const cam = shot.cam;
    const view = mat4View([cam.x, cam.y, CAM_DIST + cam.z], cameraBasis(cam.yaw, cam.pitch, cam.roll));
    const outAspect = this.aspect;
    let drawn = 0;
    for (const layer of shot.layers) {
      const src = this.sources.get(layer.src);
      if (!src || !src.depth) continue;
      if (drawn > 0) {
        // 두 번째 레이어(시작·끝 프레임 모핑)는 일정 비율로 섞어 그린다.
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.BLEND);
        gl.blendColor(0, 0, 0, Math.min(1, Math.max(0, layer.mix ?? 1)));
        gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
      } else {
        gl.disable(gl.BLEND);
      }
      const cover = Math.max(1, outAspect / src.aspect);
      const tanY = 1 / (CAM_DIST * cover * cam.zoom * (shot.safeZoom || 1));
      const proj = mat4Perspective(tanY, outAspect, 0.05, 60);
      gl.uniformMatrix4fv(u.uViewProj, false, mat4Mul(proj, view));
      gl.uniform1f(u.uAspect, src.aspect);
      gl.uniform1f(u.uCamDist, CAM_DIST);
      gl.uniform1f(u.uStrength, shot.strength);
      gl.uniform1f(u.uPlane, src.focus);
      gl.uniform2f(u.uTexSize, src.width, src.height);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src.color);
      gl.uniform1i(u.uColor, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, src.depth);
      gl.uniform1i(u.uDepth, 1);
      gl.drawElements(gl.TRIANGLES, this.gridCount, gl.UNSIGNED_INT, 0);
      drawn++;
    }
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, fbo.tex);
    gl.generateMipmap(gl.TEXTURE_2D);
    return drawn;
  }

  /**
   * 한 프레임을 캔버스에 그린다.
   * @param {{a:object,b?:object,mix?:number,trans?:number,fx?:object,post?:object,time?:number}} frame
   */
  render(frame) {
    const gl = this.gl;
    if (!frame || !frame.a) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.width, this.height);
      gl.clearColor(0.04, 0.04, 0.06, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }
    this._drawShot(this.fbos[0], frame.a);
    const hasB = !!frame.b;
    if (hasB) this._drawShot(this.fbos[1], frame.b);

    const { p, u } = this.post;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos[0].tex);
    gl.uniform1i(u.uA, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos[hasB ? 1 : 0].tex);
    gl.uniform1i(u.uB, 1);
    gl.uniform1i(u.uHasB, hasB ? 1 : 0);
    gl.uniform1f(u.uMix, frame.mix || 0);
    gl.uniform1i(u.uTrans, frame.trans || 0);
    gl.uniform2f(u.uRes, this.width, this.height);
    gl.uniform1f(u.uTime, frame.time || 0);
    gl.uniform1f(u.uShowDepth, this.showDepth ? 1 : 0);
    const post = frame.post || {};
    gl.uniform1f(u.uDof, post.dof || 0);
    gl.uniform1f(u.uFocus, post.focus ?? 0.5);
    gl.uniform1f(u.uZBlur, post.zblur || 0);
    gl.uniform2f(u.uMBlur, post.mblurX || 0, post.mblurY || 0);
    const fx = frame.fx || FX_DEFAULTS;
    for (const key of FX_KEYS) {
      const loc = u[fxUniform(key)];
      if (loc) gl.uniform1f(loc, fx[key] ?? FX_DEFAULTS[key]);
    }
    gl.bindVertexArray(this.quadVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  /** 덧그릴 그림(자막을 그린 캔버스, 출력과 같은 크기)을 올려 둔다. 그리는 것은 drawOverlay 가 한다. */
  setOverlay(canvas) {
    const gl = this.gl;
    if (!this.overlayTex) {
      this.overlayTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.overlayTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.bindTexture(gl.TEXTURE_2D, this.overlayTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }

  /** 올려 둔 덧그림을 방금 그린 장면 위에 얹는다. alpha: 0(안 보임)~1 */
  drawOverlay(alpha = 1) {
    if (!this.overlayTex || !(alpha > 0)) return;
    const gl = this.gl;
    const { p, u } = this.overlay;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(p);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.overlayTex);
    gl.uniform1i(u.uTex, 0);
    gl.uniform1f(u.uAlpha, Math.min(1, alpha));
    gl.bindVertexArray(this.quadVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  snapshot(type = 'image/png', quality = 0.92) {
    return new Promise((resolve, reject) =>
      this.canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('스냅샷 실패'))), type, quality)
    );
  }
}
