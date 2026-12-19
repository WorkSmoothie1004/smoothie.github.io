// 카메라 무브 프리셋.
// 한 장의 이미지 + 깊이 맵으로 만든 2.5D 장면 안에서 가상 카메라를 움직인다.
// 좌표: 이미지 평면은 z=0, 세로 절반 높이 1. 기본 카메라는 (0,0,CAM_DIST)에서 원점을 본다.
// 각 프리셋은 t(0~1), k(강도), ctx({time,dur}: 초 단위)를 받아 기본 카메라에 더해질 변화량을 돌려준다.

export const CAM_DIST = 2.4;

const clamp01 = (v) => Math.min(1, Math.max(0, v));
export const Ease = {
  lin: (t) => t,
  io: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  out: (t) => 1 - Math.pow(1 - t, 3),
  in: (t) => t * t * t,
  expoOut: (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  expoIO: (t) =>
    t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2,
  sine: (t) => 0.5 - 0.5 * Math.cos(Math.PI * t),
};
const { io, expoOut, expoIO, sine } = Ease;
const seg = (t, a, b) => clamp01((t - a) / (b - a)); // 구간 [a,b]를 0~1로
const bump = (u) => Math.sin(Math.PI * clamp01(u)); // 0→1→0
const TAU = Math.PI * 2;

// 부드러운 손떨림용 의사 노이즈 (서로 맞물리지 않는 주파수의 사인 합)
function wobble(time, seed, f = 1) {
  return (
    Math.sin(time * 1.31 * f + seed * 12.9) * 0.5 +
    Math.sin(time * 2.17 * f + seed * 78.2) * 0.3 +
    Math.sin(time * 4.73 * f + seed * 37.7) * 0.2
  );
}

/**
 * 프리셋 정의. fn 반환값(모두 선택):
 *  x,y,z  : 카메라 위치 이동 (오른쪽+, 위+, 뒤로+)
 *  yaw,pitch,roll : 회전(rad). yaw+ 는 오른쪽을 봄, pitch+ 는 위를 봄, roll+ 는 시계 방향 기울임
 *  zoom   : 배율(곱)
 *  dof, focus : 심도 흐림 양(0~1), 초점 깊이(0=먼 곳, 1=가까운 곳)
 *  mblurX, mblurY, zblur : 방향/방사형 모션 블러
 */
export const CAMERA_PRESETS = [
  // ───── 기본
  { id: 'static', name: '고정', group: '기본', icon: '⏹', desc: '카메라를 움직이지 않습니다', fn: () => ({}) },
  { id: 'dolly-in', name: '돌리 인', group: '기본', icon: '⬆', desc: '피사체를 향해 전진', fn: (t, k) => ({ z: -0.6 * k * io(t) }) },
  { id: 'dolly-out', name: '돌리 아웃', group: '기본', icon: '⬇', desc: '뒤로 물러나며 넓어짐', fn: (t, k) => ({ z: -0.6 * k * (1 - io(t)) }) },
  { id: 'zoom-in', name: '줌 인', group: '기본', icon: '🔍', desc: '렌즈로 천천히 확대', fn: (t, k) => ({ zoom: 1 + 0.35 * k * io(t) }) },
  { id: 'zoom-out', name: '줌 아웃', group: '기본', icon: '🔎', desc: '렌즈로 천천히 축소', fn: (t, k) => ({ zoom: 1 + 0.35 * k * (1 - io(t)) }) },
  { id: 'pan-left', name: '팬 왼쪽', group: '기본', icon: '↩', desc: '제자리에서 왼쪽으로 회전', fn: (t, k) => ({ yaw: -0.2 * k * (io(t) - 0.5) }) },
  { id: 'pan-right', name: '팬 오른쪽', group: '기본', icon: '↪', desc: '제자리에서 오른쪽으로 회전', fn: (t, k) => ({ yaw: 0.2 * k * (io(t) - 0.5) }) },
  { id: 'tilt-up', name: '틸트 업', group: '기본', icon: '⤴', desc: '아래에서 위로 고개 들기', fn: (t, k) => ({ pitch: 0.16 * k * (io(t) - 0.5) }) },
  { id: 'tilt-down', name: '틸트 다운', group: '기본', icon: '⤵', desc: '위에서 아래로 고개 숙이기', fn: (t, k) => ({ pitch: -0.16 * k * (io(t) - 0.5) }) },
  { id: 'truck-left', name: '트럭 왼쪽', group: '기본', icon: '⬅', desc: '카메라가 왼쪽으로 평행 이동', fn: (t, k) => ({ x: -0.5 * k * (io(t) - 0.5) }) },
  { id: 'truck-right', name: '트럭 오른쪽', group: '기본', icon: '➡', desc: '카메라가 오른쪽으로 평행 이동', fn: (t, k) => ({ x: 0.5 * k * (io(t) - 0.5) }) },
  {
    id: 'crane-up', name: '크레인 업', group: '기본', icon: '🏗', desc: '위로 솟으며 내려다봄',
    fn: (t, k) => { const y = 0.42 * k * (io(t) - 0.5); return { y, pitch: -Math.atan2(y, CAM_DIST) * 0.85 }; },
  },
  {
    id: 'crane-down', name: '크레인 다운', group: '기본', icon: '🪝', desc: '아래로 내려오며 올려다봄',
    fn: (t, k) => { const y = -0.42 * k * (io(t) - 0.5); return { y, pitch: -Math.atan2(y, CAM_DIST) * 0.85 }; },
  },

  // ───── 시네마틱
  {
    id: 'orbit-left', name: '오비트 왼쪽', group: '시네마틱', icon: '🌀', desc: '피사체를 중심으로 왼쪽으로 돌기',
    fn: (t, k) => orbit(-0.3 * k * (io(t) - 0.5)),
  },
  {
    id: 'orbit-right', name: '오비트 오른쪽', group: '시네마틱', icon: '🌀', desc: '피사체를 중심으로 오른쪽으로 돌기',
    fn: (t, k) => orbit(0.3 * k * (io(t) - 0.5)),
  },
  {
    id: 'dolly-zoom', name: '돌리 줌 (버티고)', group: '시네마틱', icon: '😵', desc: '뒤로 빠지며 줌 인 — 배경이 밀려옴',
    fn: (t, k) => { const z = 1.1 * k * io(t); return { z, zoom: (CAM_DIST + z) / CAM_DIST }; },
  },
  {
    id: 'dolly-zoom-rev', name: '돌리 줌 (역방향)', group: '시네마틱', icon: '🫨', desc: '전진하며 줌 아웃 — 배경이 멀어짐',
    fn: (t, k) => { const z = -0.9 * Math.min(k, 1.6) * io(t); return { z, zoom: (CAM_DIST + z) / CAM_DIST }; },
  },
  {
    id: 'hero-rise', name: '히어로 라이즈', group: '시네마틱', icon: '🦸', desc: '낮은 곳에서 솟아오르며 다가감',
    fn: (t, k) => { const e = io(t); const y = 0.4 * k * (e - 0.55); return { y, z: -0.4 * k * e, pitch: -Math.atan2(y, CAM_DIST) * 0.9 }; },
  },
  {
    id: 'ken-burns', name: '켄 번즈', group: '시네마틱', icon: '🎞', desc: '느린 확대와 부드러운 흐름',
    fn: (t, k) => ({ zoom: 1 + 0.2 * k * t, x: 0.22 * k * (t - 0.5), y: 0.08 * k * (t - 0.5) }),
  },
  {
    id: 'reveal', name: '리빌', group: '시네마틱', icon: '🎬', desc: '클로즈업에서 전체 장면으로 펼쳐짐',
    fn: (t, k) => ({ zoom: 1 + 0.9 * k * (1 - expoOut(t)), y: 0.12 * k * (1 - io(t)) }),
  },
  {
    id: 'rack-near-far', name: '랙 포커스 (앞→뒤)', group: '시네마틱', icon: '🎯', desc: '초점이 앞에서 뒤로 넘어감',
    fn: (t, k) => ({ dof: Math.min(1, 0.85 * k), focus: 0.9 - 0.8 * io(seg(t, 0.2, 0.8)), z: -0.15 * k * io(t) }),
  },
  {
    id: 'rack-far-near', name: '랙 포커스 (뒤→앞)', group: '시네마틱', icon: '🎯', desc: '초점이 뒤에서 앞으로 넘어감',
    fn: (t, k) => ({ dof: Math.min(1, 0.85 * k), focus: 0.1 + 0.8 * io(seg(t, 0.2, 0.8)), z: -0.15 * k * io(t) }),
  },

  // ───── 다이내믹
  {
    id: 'crash-zoom-in', name: '크래시 줌 인', group: '다이내믹', icon: '💥', desc: '순간적으로 빨려 들어가는 급줌',
    fn: (t, k) => { const u = seg(t, 0.25, 0.6); return { zoom: 1 + 0.8 * k * expoOut(u), zblur: 0.22 * k * bump(u) * (1 - u) * 2 }; },
  },
  {
    id: 'crash-zoom-out', name: '크래시 줌 아웃', group: '다이내믹', icon: '💨', desc: '순간적으로 튕겨 나오는 급줌',
    fn: (t, k) => { const u = seg(t, 0.25, 0.6); return { zoom: 1 + 0.8 * k * (1 - expoOut(u)), zblur: 0.22 * k * bump(u) * (1 - u) * 2 }; },
  },
  {
    id: 'whip-pan', name: '휩 팬', group: '다이내믹', icon: '⚡', desc: '채찍처럼 빠르게 휘두르는 팬',
    fn: (t, k) => { const u = seg(t, 0.35, 0.65); return { yaw: 0.36 * k * (expoIO(u) - 0.5), mblurX: 0.07 * k * bump(u) }; },
  },
  {
    id: 'fpv', name: 'FPV 드론', group: '다이내믹', icon: '🚁', desc: '드론처럼 기울며 돌진',
    fn: (t, k) => ({ z: -1.0 * k * io(t), roll: 0.1 * k * Math.sin(TAU * t * 1.5), y: 0.07 * k * Math.sin(TAU * t), x: 0.1 * k * Math.sin(TAU * t * 0.75), zblur: 0.05 * k * bump(t) }),
  },
  {
    id: 'spiral-in', name: '스파이럴 인', group: '다이내믹', icon: '🌪', desc: '회전하며 빨려 들어감',
    fn: (t, k) => ({ z: -0.65 * k * io(t), roll: 0.4 * k * io(t) }),
  },
  {
    id: 'snap-zoom', name: '3단 스냅 줌', group: '다이내믹', icon: '📸', desc: '탁·탁·탁 끊어서 확대',
    fn: (t, k) => { const s = expoOut(seg(t, 0.12, 0.24)) + expoOut(seg(t, 0.42, 0.54)) + expoOut(seg(t, 0.72, 0.84)); return { zoom: 1 + 0.16 * k * s }; },
  },
  {
    id: 'pulse', name: '비트 펄스', group: '다이내믹', icon: '💓', desc: '박자에 맞춰 쿵쿵 울리는 줌',
    fn: (t, k, c) => { const ph = (c.time * 2) % 1; return { zoom: 1 + 0.09 * k * Math.exp(-6 * ph) }; },
  },
  {
    id: 'dutch-roll', name: '더치 롤', group: '다이내믹', icon: '📐', desc: '화면이 기울어지는 불안한 앵글',
    fn: (t, k) => ({ roll: 0.22 * k * (io(t) - 0.5) }),
  },
  {
    id: 'swing', name: '스윙', group: '다이내믹', icon: '🎢', desc: '그네처럼 좌우로 흔들림',
    fn: (t, k) => ({ roll: 0.09 * k * Math.sin(TAU * t), x: 0.2 * k * Math.sin(TAU * t) }),
  },
  {
    id: 'handheld', name: '핸드헬드', group: '다이내믹', icon: '🤳', desc: '손으로 든 듯한 자연스러운 떨림',
    fn: (t, k, c) => ({
      x: 0.035 * k * wobble(c.time, 1), y: 0.03 * k * wobble(c.time, 2),
      yaw: 0.012 * k * wobble(c.time, 3, 1.3), pitch: 0.01 * k * wobble(c.time, 4, 1.3), roll: 0.006 * k * wobble(c.time, 5),
    }),
  },
  {
    id: 'shake', name: '지진 셰이크', group: '다이내믹', icon: '🫨', desc: '강한 충격의 흔들림',
    fn: (t, k, c) => ({
      x: 0.05 * k * wobble(c.time, 6, 9), y: 0.05 * k * wobble(c.time, 7, 11), roll: 0.015 * k * wobble(c.time, 8, 8),
      mblurX: 0.006 * k, mblurY: 0.006 * k,
    }),
  },
  {
    id: 'float', name: '플로트', group: '다이내믹', icon: '🎈', desc: '둥실 떠다니는 느린 움직임 (루프에 적합)',
    fn: (t, k) => ({ x: 0.16 * k * Math.sin(TAU * t), y: 0.09 * k * Math.sin(TAU * t * 2 + 0.6), z: -0.12 * k * (0.5 - 0.5 * Math.cos(TAU * t)) }),
  },
];

function orbit(angle) {
  // 원점을 중심으로 원호를 그리며, 항상 원점을 바라본다.
  return { x: CAM_DIST * Math.sin(angle), z: CAM_DIST * (Math.cos(angle) - 1), yaw: -angle };
}

export const CAMERA_BY_ID = Object.fromEntries(CAMERA_PRESETS.map((p) => [p.id, p]));
export const MAX_CAMERA_STACK = 3;

/** 속도 곡선(스피드 램프): 샷 전체 시간을 다시 매핑한다. */
export const TIMINGS = [
  { id: 'normal', name: '기본', fn: (t) => t },
  { id: 'ramp-up', name: '점점 빠르게', fn: (t) => t * t },
  { id: 'ramp-down', name: '점점 느리게', fn: (t) => 1 - (1 - t) * (1 - t) },
  { id: 'bullet', name: '스피드 램프 (중간 슬로모션)', fn: (t) => 0.5 + 4 * Math.pow(t - 0.5, 3) },
  { id: 'reverse', name: '역재생', fn: (t) => 1 - t },
];
export const TIMING_BY_ID = Object.fromEntries(TIMINGS.map((p) => [p.id, p]));

export function remapTime(t, timingId = 'normal', loop = false) {
  let u = clamp01(t);
  if (loop) u = 1 - Math.abs(2 * u - 1); // 왕복(부메랑)
  return clamp01((TIMING_BY_ID[timingId] || TIMINGS[0]).fn(u));
}

export function neutralCamera() {
  return { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, zoom: 1, dof: 0, focus: null, mblurX: 0, mblurY: 0, zblur: 0 };
}

/**
 * 여러 프리셋을 겹쳐(최대 3개) 하나의 카메라 상태로 합친다.
 * @param {string[]} ids 프리셋 id 목록
 * @param {number} t 0~1 (이미 속도 곡선이 적용된 값)
 * @param {number} k 강도 (0~2)
 * @param {{time:number,dur:number}} ctx
 */
export function evalCamera(ids, t, k, ctx) {
  const s = neutralCamera();
  for (const id of (ids || []).slice(0, MAX_CAMERA_STACK)) {
    const p = CAMERA_BY_ID[id];
    if (!p) continue;
    const d = p.fn(t, k, ctx) || {};
    s.x += d.x || 0;
    s.y += d.y || 0;
    s.z += d.z || 0;
    s.yaw += d.yaw || 0;
    s.pitch += d.pitch || 0;
    s.roll += d.roll || 0;
    s.zoom *= d.zoom || 1;
    s.dof = Math.max(s.dof, d.dof || 0);
    if (d.focus != null) s.focus = d.focus;
    s.mblurX += d.mblurX || 0;
    s.mblurY += d.mblurY || 0;
    s.zblur += d.zblur || 0;
  }
  // 카메라가 평면을 뚫고 들어가지 않도록 제한
  s.z = Math.max(s.z, -CAM_DIST * 0.7);
  return s;
}

// ───── 작은 행렬 유틸 (열 우선 4x4)
export function mat4Perspective(tanHalfY, aspect, near, far) {
  const f = 1 / tanHalfY;
  const nf = 1 / (near - far);
  // prettier-ignore
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

/** 카메라 회전 행렬 3x3 (열: right, up, back). yaw+ = 오른쪽, pitch+ = 위, roll+ = 시계 방향 */
export function cameraBasis(yaw, pitch, roll) {
  const cy = Math.cos(-yaw), sy = Math.sin(-yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(-roll), sr = Math.sin(-roll);
  // R = Ry(-yaw) * Rx(pitch) * Rz(-roll)
  const ry = [cy, 0, -sy, 0, 1, 0, sy, 0, cy]; // 열 우선
  const rx = [1, 0, 0, 0, cp, sp, 0, -sp, cp];
  const rz = [cr, sr, 0, -sr, cr, 0, 0, 0, 1];
  return mul3(mul3(ry, rx), rz);
}

function mul3(a, b) {
  const o = new Array(9);
  for (let c = 0; c < 3; c++)
    for (let r = 0; r < 3; r++) o[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2];
  return o;
}

/** 뷰 행렬 = (T(eye) * R)^-1 */
export function mat4View(eye, R) {
  const [ex, ey, ez] = eye;
  // R^T 와 -R^T * eye
  const tx = -(R[0] * ex + R[1] * ey + R[2] * ez);
  const ty = -(R[3] * ex + R[4] * ey + R[5] * ez);
  const tz = -(R[6] * ex + R[7] * ey + R[8] * ez);
  // prettier-ignore
  return new Float32Array([
    R[0], R[3], R[6], 0,
    R[1], R[4], R[7], 0,
    R[2], R[5], R[8], 0,
    tx, ty, tz, 1,
  ]);
}

export function mat4Mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}

/**
 * 화면 네 귀퉁이가 이미지 밖으로 벗어나지 않게 하는 추가 줌 배율을 구한다.
 * (벗어나는 부분은 거울 반사로 채워지지만, 가능하면 원본 안에 머물게 한다.)
 * @param {(t:number)=>object} camAt 0~1 → 카메라 상태
 * @param {number} imgAspect 이미지 가로/세로
 * @param {number} outAspect 출력 가로/세로
 */
export function computeSafeZoom(camAt, imgAspect, outAspect, maxZoom = 1.7) {
  const cover = Math.max(1, outAspect / imgAspect);
  const samples = [];
  for (let i = 0; i <= 24; i++) samples.push(camAt(i / 24));
  const fits = (Z) => {
    for (const s of samples) {
      const R = cameraBasis(s.yaw, s.pitch, s.roll);
      const eye = [s.x, s.y, CAM_DIST + s.z];
      const ty = 1 / (CAM_DIST * cover * s.zoom * Z);
      const txn = ty * outAspect;
      for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const dx = sx * txn, dy = sy * ty, dz = -1;
        const wx = R[0] * dx + R[3] * dy + R[6] * dz;
        const wy = R[1] * dx + R[4] * dy + R[7] * dz;
        const wz = R[2] * dx + R[5] * dy + R[8] * dz;
        if (wz >= -1e-4) return false;
        const k = -eye[2] / wz;
        const px = eye[0] + wx * k, py = eye[1] + wy * k;
        if (Math.abs(px) > imgAspect * 1.004 || Math.abs(py) > 1.004) return false;
      }
    }
    return true;
  };
  if (fits(1)) return 1;
  if (!fits(maxZoom)) return maxZoom;
  let lo = 1, hi = maxZoom;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}
