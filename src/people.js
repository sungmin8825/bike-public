// 해변 사람들: 보드워크를 달리는 러너(움직임), 누워서 선탠하는 사람·서 있는 사람(고정).
// 매끈한 몸(선반 회전체 몸통 + 캡슐 팔다리), 애니 스타일 얼굴(캔버스로 그린 큰 눈), 긴 머리·포니테일.
// 고정된 사람들은 bake()로 한 덩어리 메시로 합쳐 가볍게 그린다. 모델은 +Z가 앞, 발바닥이 y=0. 모두 성인.
import * as THREE from '../vendor/three.module.js';

const TAU = Math.PI * 2;
// 애니 미소녀 느낌으로 밝은 톤이 많고, 태닝한 톤도 조금
const SKIN = [0xfbe3d2, 0xf8dcc8, 0xf6d5bf, 0xf3cfb6, 0xeec2a2, 0xe2ad88, 0xc98f68];
const HAIR = [0x1c1412, 0x3b2418, 0x6b4127, 0xd9b26e, 0xf0d9a8, 0xe9a3b8, 0xb9a3e3, 0xd8d8e0, 0x8b2e2e];
const OUTFIT = [0xff4d7d, 0x3d8bff, 0xffd23d, 0x2fd3d3, 0xff8a3d, 0xb46bff, 0x3ccf7a, 0xffffff, 0x1b1b1b, 0xff77c8, 0x7fe0ff];
const EYES = ['#5a3420', '#2f6fd6', '#2e9a5a', '#7a4fd0', '#c0392b', '#3a3a3a'];

// 같은 지오메트리·재질은 여러 사람이 같이 쓴다 (코스를 바꿔도 지우지 않게 shared 표시)
const shared = (g) => { g.userData.shared = true; return g; };
const GEO = {};
function geo(key, make) { return GEO[key] ?? (GEO[key] = shared(make())); }
// 반지름 r, 전체 길이 len인 캡슐 (늘이면 끝이 뾰족해져서 크기별로 따로 만든다)
const capsule = (r, len, lo) => geo(`cap${r}_${len}_${lo}`, () => new THREE.CapsuleGeometry(r, Math.max(0.005, len - 2 * r), lo ? 2 : 4, lo ? 6 : 10));
const sphere = (lo) => geo(`sph${lo}`, () => new THREE.SphereGeometry(1, lo ? 8 : 16, lo ? 6 : 12));
const mats = new Map();
function mat(color, opts) {
  const key = `${color}`;
  if (!mats.has(key)) {
    const m = new THREE.MeshLambertMaterial({ color, ...opts });
    m.userData.shared = true;
    mats.set(key, m);
  }
  return mats.get(key);
}
const pick = (rand, arr) => arr[Math.floor(rand() * arr.length)];

// 몸통: 아래(골반)→위(어깨) 반지름 윤곽을 돌려 만든 매끈한 몸. 여자는 허리가 잘록하다.
const TORSO = {
  female: [[0.0, 0.8], [0.15, 0.82], [0.172, 0.88], [0.165, 0.96], [0.128, 1.07], [0.13, 1.16], [0.148, 1.25], [0.152, 1.32], [0.142, 1.38], [0.09, 1.43], [0.0, 1.45]],
  male: [[0.0, 0.8], [0.15, 0.82], [0.165, 0.9], [0.158, 0.98], [0.15, 1.08], [0.165, 1.2], [0.185, 1.3], [0.19, 1.37], [0.12, 1.45], [0.0, 1.47]],
};
const torsoGeo = (kind, lo) => geo(`torso${kind}${lo}`, () => {
  const g = new THREE.LatheGeometry(TORSO[kind].map(([r, y]) => new THREE.Vector2(r, y)), lo ? 8 : 18);
  g.scale(1, 1, kind === 'female' ? 0.72 : 0.68);
  return g;
});
// 몸통 일부만 감싸는 옷(비키니·스포츠브라·반바지): 같은 윤곽에서 y 구간만 잘라 살짝 크게
const bandGeo = (kind, y0, y1, lo) => geo(`band${kind}${y0}${y1}${lo}`, () => {
  const pts = [];
  const prof = TORSO[kind];
  const rAt = (y) => {
    for (let i = 1; i < prof.length; i++) {
      const [r0, a] = prof[i - 1], [r1, b] = prof[i];
      if (y <= b) return r0 + ((r1 - r0) * (y - a)) / (b - a);
    }
    return prof[prof.length - 1][0];
  };
  for (let k = 0; k <= 4; k++) { const y = y0 + ((y1 - y0) * k) / 4; pts.push(new THREE.Vector2(rAt(y) + 0.007, y)); }
  const g = new THREE.LatheGeometry(pts, lo ? 8 : 18);
  g.scale(1, 1, kind === 'female' ? 0.72 : 0.68);
  return g;
});

// 애니 스타일 얼굴 (투명 배경 캔버스 → 머리 앞쪽 곡면에 붙인다)
const faces = new Map();
function faceTexture(eye, female) {
  const key = `${eye}${female}`;
  if (faces.has(key)) return faces.get(key);
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 256;
  const g = cv.getContext('2d');
  const drawEye = (cx, flip) => {
    const w = female ? 30 : 24, h = female ? 36 : 22, cy = 118;
    g.save();
    g.translate(cx, cy);
    g.scale(flip, 1);
    g.fillStyle = '#fff';
    g.beginPath(); g.ellipse(0, 4, w, h * 0.8, 0, 0, TAU); g.fill();
    const grad = g.createLinearGradient(0, -h, 0, h);
    grad.addColorStop(0, '#1a1010'); grad.addColorStop(0.45, eye); grad.addColorStop(1, '#f6e7d0');
    g.fillStyle = grad;
    g.beginPath(); g.ellipse(2, 6, w * 0.72, h * 0.78, 0, 0, TAU); g.fill();
    g.fillStyle = '#120a0a';
    g.beginPath(); g.ellipse(2, 8, w * 0.32, h * 0.38, 0, 0, TAU); g.fill();
    g.fillStyle = '#fff';
    g.beginPath(); g.arc(-w * 0.22, -h * 0.18, female ? 8 : 5, 0, TAU); g.fill();
    g.beginPath(); g.arc(w * 0.28, h * 0.35, female ? 4 : 3, 0, TAU); g.fill();
    // 윗속눈썹 라인
    g.strokeStyle = '#1a0f0c'; g.lineWidth = female ? 7 : 5; g.lineCap = 'round';
    g.beginPath(); g.ellipse(0, 6, w * 1.05, h * 0.82, 0, Math.PI * 1.08, Math.PI * 1.95); g.stroke();
    if (female) { g.beginPath(); g.moveTo(w * 0.95, -h * 0.25); g.lineTo(w * 1.3, -h * 0.5); g.stroke(); }
    // 눈썹
    g.lineWidth = female ? 4 : 6;
    g.beginPath(); g.moveTo(-w * 0.8, -h - 14); g.quadraticCurveTo(0, -h - 24, w * 0.9, -h - 16); g.stroke();
    g.restore();
  };
  drawEye(84, -1);
  drawEye(172, 1);
  if (female) {
    g.fillStyle = 'rgba(255,120,140,0.28)';
    g.beginPath(); g.ellipse(64, 168, 22, 11, 0, 0, TAU); g.fill();
    g.beginPath(); g.ellipse(192, 168, 22, 11, 0, 0, TAU); g.fill();
  }
  g.strokeStyle = female ? '#d0587a' : '#8a4a3a'; g.lineWidth = 4; g.lineCap = 'round';
  g.beginPath(); g.arc(128, 186, 13, 0.25 * Math.PI, 0.75 * Math.PI); g.stroke();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  faces.set(key, tex);
  return tex;
}
const faceMats = new Map();
function faceMat(eye, female) {
  const key = `${eye}${female}`;
  if (!faceMats.has(key)) {
    const m = new THREE.MeshLambertMaterial({ map: faceTexture(eye, female), transparent: true, depthWrite: false });
    m.userData.shared = true;
    faceMats.set(key, m);
  }
  return faceMats.get(key);
}
// 머리 구의 앞(+Z)은 phi=π/2. 얼굴 곡면은 앞쪽 ±0.8rad, 머리카락은 앞 얼굴 창(±0.9rad)을 비우고 옆·뒤·정수리만 덮는다.
const faceGeo = () => geo('face', () => new THREE.SphereGeometry(1.02, 16, 12, Math.PI / 2 - 0.8, 1.6, 0.3 * Math.PI, 0.45 * Math.PI));
const crownGeo = () => geo('crown', () => new THREE.SphereGeometry(1.08, 16, 5, 0, TAU, 0, 0.3 * Math.PI));
const backHairGeo = () => geo('backhair', () => new THREE.SphereGeometry(1.08, 16, 10, Math.PI / 2 + 0.9, TAU - 1.8, 0, 0.62 * Math.PI));
const bangsGeo = () => geo('bangs', () => new THREE.SphereGeometry(1.1, 14, 6, Math.PI / 2 - 1.0, 2.0, 0.12 * Math.PI, 0.25 * Math.PI));

function add(parent, g, material, sx, sy, sz, x, y, z) {
  const m = new THREE.Mesh(g, material);
  m.scale.set(sx, sy, sz);
  m.position.set(x, y, z);
  m.castShadow = true;
  parent.add(m);
  return m;
}
// 캡슐 팔다리: 위쪽 관절에서 아래로 len만큼
const limbMesh = (parent, lo, material, r, len) => add(parent, capsule(r, len, lo), material, 1, 1, 1, 0, -len / 2, 0);

// 사람 한 명. female이면 여자(성인). lo=true면 멀리 있거나 고정(bake)용으로 면 수를 줄인다.
export function makePerson(rand, female = rand() < 0.55, { lo = false } = {}) {
  const kind = female ? 'female' : 'male';
  const skin = mat(pick(rand, SKIN)), hairC = pick(rand, female ? HAIR : HAIR.slice(0, 5));
  const hair = mat(hairC), top = mat(pick(rand, OUTFIT)), bottom = mat(rand() < 0.6 ? top.color.getHex() : pick(rand, OUTFIT));
  const style = female ? (rand() < 0.5 ? 'sport' : 'bikini') : 'trunks';
  const root = new THREE.Group();
  root.userData.female = female;
  const body = new THREE.Group();
  root.add(body);
  body.scale.setScalar(female ? 0.98 + rand() * 0.06 : 1.02 + rand() * 0.06);

  add(body, torsoGeo(kind, lo), skin, 1, 1, 1, 0, 0, 0);
  if (style === 'sport') {
    add(body, bandGeo(kind, 1.17, 1.34, lo), top, 1, 1, 1, 0, 0, 0); // 스포츠 브라
    add(body, bandGeo(kind, 0.8, 0.99, lo), bottom, 1, 1, 1, 0, 0, 0); // 러닝 쇼츠
  } else if (style === 'bikini') {
    add(body, bandGeo(kind, 1.22, 1.31, lo), top, 1, 1, 1, 0, 0, 0);
    add(body, bandGeo(kind, 0.82, 0.92, lo), bottom, 1, 1, 1, 0, 0, 0);
  } else {
    add(body, bandGeo(kind, 0.8, 1.0, lo), top, 1, 1, 1, 0, 0, 0); // 수영 반바지
  }
  // 목·머리·얼굴
  add(body, capsule(0.045, 0.15, lo), skin, 1, 1, 1, 0, 1.49, 0);
  const head = new THREE.Group();
  head.position.set(0, 1.59, 0.005);
  body.add(head);
  const R = female ? 0.112 : 0.11; // 애니 스타일이라 머리를 살짝 크게
  add(head, sphere(lo), skin, R, R * 1.08, R, 0, 0, 0);
  if (!lo) {
    const face = add(head, faceGeo(), faceMat(pick(rand, EYES), female), R, R * 1.08, R, 0, 0, 0);
    face.castShadow = false;
    face.userData.noBake = true;
  }
  add(head, crownGeo(), hair, R, R * 1.08, R, 0, 0.004, -0.004);
  add(head, backHairGeo(), hair, R, R * 1.08, R, 0, 0.004, -0.004);
  if (female || rand() < 0.4) add(head, bangsGeo(), hair, R, R * 1.08, R, 0, 0.002, 0);
  // 여자: 포니테일(달릴 때 흔들림) 또는 등까지 오는 긴 머리
  let tail = null;
  if (female) {
    if (rand() < 0.6) {
      tail = new THREE.Group();
      tail.position.set(0, 0.07, -0.09);
      head.add(tail);
      [[0.045, -0.03], [0.04, -0.09], [0.033, -0.15], [0.024, -0.2]].forEach(([r, y]) => add(tail, sphere(lo), hair, r, r * 1.5, r, 0, y, -0.03));
    } else {
      add(head, capsule(0.05, 0.36, lo), hair, 1.8, 1, 0.9, 0, -0.14, -0.075); // 등까지 오는 긴 머리
    }
  }
  // 소품: 바이저
  if (rand() < 0.2) {
    add(head, geo('visor', () => new THREE.CylinderGeometry(1, 1, 1, 14, 1, true, -0.9, 1.8)), mat(0xffffff), R * 1.12, 0.03, R * 1.12, 0, 0.055, 0);
    add(head, geo('brim', () => new THREE.CylinderGeometry(1, 1, 1, 10, 1, false, -0.8, 1.6)), mat(0xffffff), R * 1.05, 0.008, R * 1.5, 0, 0.04, 0.03);
  }

  // 팔다리 (관절 그룹: top=어깨/엉덩이, mid=팔꿈치/무릎)
  const joint = (parent, x, y) => { const j = new THREE.Group(); j.position.set(x, y, 0); parent.add(j); return j; };
  const legs = [-1, 1].map((sx) => {
    const t = joint(body, sx * (female ? 0.088 : 0.09), 0.88);
    limbMesh(t, lo, skin, female ? 0.066 : 0.07, 0.44);
    if (style === 'sport') limbMesh(t, lo, bottom, (female ? 0.066 : 0.07) + 0.006, 0.12);
    if (style === 'trunks') limbMesh(t, lo, top, 0.077, 0.2);
    const m = joint(t, 0, -0.43);
    limbMesh(m, lo, skin, 0.047, 0.42);
    add(m, capsule(0.045, 0.24, lo), mat(rand() < 0.5 ? 0xf5f5f5 : pick(rand, OUTFIT)), 1, 1, 1, 0, -0.41, 0.05).rotation.x = Math.PI / 2; // 운동화
    return { top: t, mid: m };
  });
  const arms = [-1, 1].map((sx) => {
    const t = joint(body, sx * (female ? 0.175 : 0.205), 1.38);
    limbMesh(t, lo, skin, female ? 0.036 : 0.042, 0.27);
    const m = joint(t, 0, -0.27);
    limbMesh(m, lo, skin, female ? 0.031 : 0.036, 0.25);
    return { top: t, mid: m };
  });

  return {
    root, body, legs, arms, female,
    // 달리기 자세. phase는 계속 커지는 값, amount<1이면 걷기
    run(phase, amount = 1) {
      const sw = Math.sin(phase);
      legs.forEach((l, i) => {
        const p = i ? -sw : sw;
        l.top.rotation.x = -0.75 * p * amount;
        l.mid.rotation.x = (0.25 + 1.0 * Math.max(0, Math.sin(phase + (i ? Math.PI : 0) - 1.3))) * amount;
      });
      arms.forEach((a, i) => {
        a.top.rotation.set(0.6 * (i ? sw : -sw) * amount, 0, (i ? -1 : 1) * 0.08);
        a.mid.rotation.x = -1.5 * amount;
      });
      body.position.y = Math.abs(sw) * 0.05 * amount;
      body.rotation.set(0.08 * amount, 0.1 * sw * amount, 0);
      if (tail) tail.rotation.set(0.35 + 0.25 * Math.sin(phase * 2) * amount, 0, 0.25 * sw * amount);
    },
    // 서서 팔을 살짝 벌린 자세
    stand() {
      for (const l of legs) { l.top.rotation.x = 0; l.mid.rotation.x = 0; }
      arms.forEach((a, i) => { a.top.rotation.set(0, 0, (i ? -1 : 1) * 0.12); a.mid.rotation.x = -0.2; });
      if (tail) tail.rotation.set(0.15, 0, 0);
    },
    // 수건 위에 누운 자세 (위를 보거나 엎드림). 몸 길이 방향은 -Z
    lie(faceUp = true) {
      this.stand();
      arms.forEach((a, i) => { a.top.rotation.z = (i ? -1 : 1) * (faceUp ? 0.35 : 2.6); });
      root.rotation.x = faceUp ? -Math.PI / 2 : Math.PI / 2;
      root.position.y = 0.13;
    },
  };
}

// 여러 고정 물체를 정점 색이 있는 메시 하나로 합친다 (그리기 호출을 확 줄인다)
export function bake(objects) {
  const pos = [], col = [];
  const v = new THREE.Vector3();
  for (const obj of objects) {
    obj.updateMatrixWorld(true);
    obj.traverse((m) => {
      if (!m.isMesh || m.userData.noBake) return;
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
      const p = g.attributes.position;
      const c = (Array.isArray(m.material) ? m.material[0] : m.material).color;
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
        pos.push(v.x, v.y, v.z);
        col.push(c.r, c.g, c.b);
      }
      if (g !== m.geometry) g.dispose();
    });
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// 비치 파라솔 + 수건 (bake용)
const umbrellaTop = shared(new THREE.ConeGeometry(1.5, 0.55, 8));
const pole = shared(new THREE.CylinderGeometry(0.03, 0.03, 2.3, 6));
const towelGeo = shared(new THREE.BoxGeometry(0.85, 0.03, 1.9));
export function makeUmbrella(rand) {
  const g = new THREE.Group();
  add(g, pole, mat(0xe8e8e8), 1, 1, 1, 0, 1.15, 0);
  add(g, umbrellaTop, mat(pick(rand, OUTFIT)), 1, 1, 1, 0, 2.25, 0);
  add(g, sphere(true), mat(0xffffff), 0.07, 0.07, 0.07, 0, 2.55, 0);
  return g;
}
export function makeTowel(rand) {
  const g = new THREE.Group();
  add(g, towelGeo, mat(pick(rand, OUTFIT)), 1, 1, 1, 0, 0.03, 0);
  return g;
}
