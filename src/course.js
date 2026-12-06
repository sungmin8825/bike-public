// 코스: 닫힌 루프 도로(평면 경로 + 고도)와 그 주변 지형 높이.
// 도로는 2m 간격 샘플 배열로 들고 있고, 게임/월드/HUD가 전부 이걸 본다.
// 코스마다 경로 모양, 고도, 지형 규칙만 다르다 (COURSES).
import * as THREE from '../vendor/three.module.js';

const TAU = Math.PI * 2;
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix, iz) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
// 0~1 근처 값의 부드러운 굴곡
export function fbm(x, z) {
  return (noise(x / 420, z / 420) + 0.5 * noise(x / 170 + 31, z / 170 - 17) + 0.25 * noise(x / 70 - 5, z / 70 + 9)) / 1.75;
}

// u(0~1)에서 start부터 rise 동안 오르고 fall 동안 내려가는 언덕 (양 끝 기울기 0)
function hill(u, start, rise, fall, height) {
  const w = (u - start + 1) % 1;
  if (w < rise) return height * (0.5 - 0.5 * Math.cos((Math.PI * w) / rise));
  if (w < rise + fall) return height * (0.5 + 0.5 * Math.cos((Math.PI * (w - rise)) / fall));
  return 0;
}

// 해안선: 이 z보다 남쪽(+z)이 바다
const coastZ = (x) => 525 + 28 * Math.sin(x / 240 + 0.5) + 12 * Math.sin(x / 91 + 2);

export const COURSES = {
  beach: {
    name: '해변',
    desc: '바닷가 해안도로 + 짧은 언덕',
    climb: [0.48, 0.13],
    arches: ['언덕 구간 시작', '언덕 정상'],
    ctrl: () => [[-1100, 380], [-700, 428], [-300, 442], [100, 420], [500, 448], [900, 414], [1230, 260], [1320, -40],
      [1150, -300], [750, -390], [350, -310], [-50, -420], [-450, -350], [-850, -410], [-1230, -220], [-1330, 90]],
    // 앞쪽 40%(해안)는 해수면 근처 평지, 내륙에서 16m짜리 언덕 하나
    elevation: (u) => 2.6 + hill(u, 0.48, 0.13, 0.22, 16)
      + 1.4 * Math.sin(TAU * 9 * u + 0.4) * smoothstep(0.4, 0.46, u) * (1 - smoothstep(0.9, 0.97, u)),
    terrain(x, z, r) {
      const c = coastZ(x) - z; // 해안선까지 거리: +면 육지, -면 바다
      const hills = (fbm(x, z) - 0.45) * 2;
      let far = r.base + 1 + hills * (2 + 14 * smoothstep(40, 500, r.d));
      // 해안 140m 안쪽은 모래사장: 바다 쪽으로 완만하게 내려가서 물속으로
      const beach = c > 0 ? -0.6 + c * 0.045 : Math.max(-14, -0.6 + c * 0.08);
      far += (Math.min(far, beach) - far) * (1 - smoothstep(70, 170, c));
      return far;
    },
    coastZ,
  },
  mountain: {
    name: '산',
    desc: '1.6km 업힐이 있는 산길',
    climb: [0.06, 0.26],
    arches: ['업힐 구간 시작', '정상 KOM'],
    ctrl: () => Array.from({ length: 18 }, (_, i) => {
      const a = (i / 18) * TAU;
      const r = 1 + 0.2 * Math.sin(3 * a + 0.6) + 0.08 * Math.cos(5 * a + 1.1);
      return [Math.cos(a) * 880 * r, Math.sin(a) * 600 * r];
    }),
    elevation: (u) => hill(u, 0.06, 0.26, 0.74, 48) + 5 * Math.sin(TAU * 3 * u + 0.8) + 1.8 * Math.sin(TAU * 7 * u + 2.2),
    terrain(x, z, r) {
      const hills = (fbm(x, z) - 0.45) * 2;
      return r.base + 1.5 + hills * (3 + 30 * smoothstep(30, 450, r.d));
    },
  },
};

export function buildCourse(id = 'beach') {
  const def = COURSES[id] ?? COURSES.beach;
  const curve = new THREE.CatmullRomCurve3(def.ctrl().map(([x, z]) => new THREE.Vector3(x, 0, z)), true, 'centripetal');
  curve.arcLengthDivisions = 5000;
  const length = curve.getLength();
  const n = Math.round(length / 2);
  const step = length / n;

  const xs = new Float32Array(n), zs = new Float32Array(n), ys = new Float32Array(n);
  const txs = new Float32Array(n), tzs = new Float32Array(n), grades = new Float32Array(n);
  const p = new THREE.Vector3(), t = new THREE.Vector3();
  const bounds = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let i = 0; i < n; i++) {
    const u = i / n;
    curve.getPointAt(u, p);
    curve.getTangentAt(u, t);
    const tl = Math.hypot(t.x, t.z);
    xs[i] = p.x; zs[i] = p.z; ys[i] = def.elevation(u);
    txs[i] = t.x / tl; tzs[i] = t.z / tl;
    bounds.minX = Math.min(bounds.minX, p.x); bounds.maxX = Math.max(bounds.maxX, p.x);
    bounds.minZ = Math.min(bounds.minZ, p.z); bounds.maxZ = Math.max(bounds.maxZ, p.z);
  }
  const K = 5; // 경사는 앞뒤 10m 고도 차로 부드럽게
  for (let i = 0; i < n; i++) grades[i] = (ys[(i + K) % n] - ys[(i - K + n) % n]) / (2 * K * step);

  // s(m) 위치의 도로 중심 / 진행 방향 / 경사. out 객체를 재사용해서 매 프레임 할당을 피한다.
  function sample(s, out = {}) {
    const f = ((((s % length) + length) % length) / step);
    const fi = Math.floor(f);
    const i = fi % n, j = (i + 1) % n, k = f - fi;
    out.x = xs[i] + (xs[j] - xs[i]) * k;
    out.y = ys[i] + (ys[j] - ys[i]) * k;
    out.z = zs[i] + (zs[j] - zs[i]) * k;
    out.grade = grades[i] + (grades[j] - grades[i]) * k;
    const tx = txs[i] + (txs[j] - txs[i]) * k, tz = tzs[i] + (tzs[j] - tzs[i]) * k;
    const l = Math.hypot(tx, tz);
    out.tx = tx / l; out.tz = tz / l;
    return out;
  }

  // 가장 가까운 도로 지점(20m 간격으로 훑고 그 근처 2m 간격으로 다듬기) + 도로 고도의 부드러운 평균
  const CO = 10;
  const cn = Math.floor(n / CO);
  function nearestRoad(x, z) {
    let best = Infinity, bi = 0, wsum = 0, ysum = 0;
    for (let c = 0; c < cn; c++) {
      const i = c * CO;
      const dx = xs[i] - x, dz = zs[i] - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < best) { best = d2; bi = i; }
      const w = 1 / ((d2 + 400) * Math.sqrt(d2 + 400));
      wsum += w; ysum += w * ys[i];
    }
    let fi = bi;
    for (let k = -CO - 2; k <= CO + 2; k++) {
      const i = (bi + k + n) % n;
      const dx = xs[i] - x, dz = zs[i] - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < best) { best = d2; fi = i; }
    }
    return { d: Math.sqrt(best), i: fi, y: ys[fi], base: ysum / wsum };
  }

  // 지형 높이: 도로 바로 옆은 도로보다 살짝 낮게, 멀어질수록 코스별 지형 규칙을 따른다
  function terrain(x, z) {
    const r = nearestRoad(x, z);
    const t = smoothstep(5, 80, r.d);
    // side: 진행 방향 기준 오른쪽(+)/왼쪽(-) — 해변 코스에서 오른쪽이 바다 쪽
    const side = (x - xs[r.i]) * -tzs[r.i] + (z - zs[r.i]) * txs[r.i];
    return { h: (r.y - 0.6) * (1 - t) + def.terrain(x, z, r) * t, d: r.d, side };
  }

  // 오르막 구간: 설계한 오르막 시작/끝 근처(±250m)에서 실제 최저점·최고점을 찾는다
  const [climbStart, climbLen] = def.climb;
  const near = (center, fn) => {
    let best = Math.round(center * n);
    for (let k = -125; k <= 125; k++) {
      const i = (Math.round(center * n) + k + n) % n;
      if (fn(ys[i], ys[best])) best = i;
    }
    return best;
  };
  const low = near(climbStart, (a, b) => a < b);
  const peak = near(climbStart + climbLen, (a, b) => a > b);
  const segment = { start: low * step, end: peak * step, length: ((peak - low + n) % n) * step, rise: ys[peak] - ys[low] };

  // 해안 구간(도로가 바다에서 170m 안): 조깅하는 사람·파라솔을 여기에 둔다
  let coast = null;
  if (def.coastZ) {
    const near2 = (i) => def.coastZ(xs[i]) - zs[i] < 170;
    let s0 = -1;
    for (let i = 0; i < n && s0 < 0; i++) if (near2(i) && !near2((i - 1 + n) % n)) s0 = i;
    let len = 0;
    while (len < n && near2((s0 + len) % n)) len++;
    coast = { s0: s0 * step, s1: (s0 + len) * step };
  }

  const profile = new Float32Array(400);
  for (let i = 0; i < profile.length; i++) profile[i] = ys[Math.floor((i / profile.length) * n)];

  let minY = Infinity, maxY = -Infinity, maxGrade = 0;
  for (let i = 0; i < n; i++) { minY = Math.min(minY, ys[i]); maxY = Math.max(maxY, ys[i]); maxGrade = Math.max(maxGrade, grades[i]); }

  return {
    id: COURSES[id] ? id : 'beach', name: def.name, arches: def.arches, coastZ: def.coastZ ?? null, coast,
    length, n, step, xs, ys, zs, txs, tzs, grades, bounds, sample, nearestRoad, terrain, segment, profile, minY, maxY, maxGrade,
  };
}
