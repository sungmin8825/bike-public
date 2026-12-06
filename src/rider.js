// 로우폴리 라이더 + 자전거. 페달 회전에 맞춰 다리가 IK로 따라 움직이고 바퀴가 굴러간다.
// 모델은 +Z가 앞, X가 옆, 자전거 옆면이 Y-Z 평면.
import * as THREE from '../vendor/three.module.js';

const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);
const WHEEL_R = 0.335;
const CRANK = 0.17;
const BB = new THREE.Vector3(0, 0.3, -0.06);

// 여러 라이더가 같이 쓰는 지오메트리
const unitCyl = new THREE.CylinderGeometry(1, 1, 1, 7);
const tireGeo = new THREE.TorusGeometry(WHEEL_R, 0.028, 6, 28).rotateY(Math.PI / 2);
const rimGeo = new THREE.TorusGeometry(0.29, 0.016, 4, 24).rotateY(Math.PI / 2);
const spokeGeo = new THREE.BoxGeometry(0.012, 0.58, 0.012);
const hubGeo = new THREE.CylinderGeometry(0.035, 0.035, 0.12, 8).rotateZ(Math.PI / 2);
const shoeGeo = new THREE.BoxGeometry(0.09, 0.07, 0.26);
const saddleGeo = new THREE.BoxGeometry(0.13, 0.045, 0.27);
const barGeo = new THREE.CylinderGeometry(0.018, 0.018, 0.44, 6).rotateZ(Math.PI / 2);
const headGeo = new THREE.SphereGeometry(0.105, 10, 8);
const helmetGeo = new THREE.SphereGeometry(0.13, 10, 6, 0, TAU, 0, Math.PI / 2).scale(1, 0.85, 1.3);

const mat = (color) => new THREE.MeshLambertMaterial({ color, flatShading: true });
const SHARED = {
  tire: mat(0x1b1b1d), rim: mat(0xb9bec6), frame: mat(0x23272e), skin: mat(0xe0b08c), shorts: mat(0x16181c), shoe: mat(0xf2f2f2),
};

const a = new THREE.Vector3(), b = new THREE.Vector3(), knee = new THREE.Vector3();

function setLimb(mesh, from, to, rx, rz = rx) {
  a.subVectors(to, from);
  const len = a.length();
  mesh.position.addVectors(from, to).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(UP, a.divideScalar(len || 1));
  mesh.scale.set(rx, len, rz);
}

// 두 관절 IK(Y-Z 평면). bend +1이면 관절이 앞으로(무릎), -1이면 아래·뒤로(팔꿈치)
function ik(root, target, l1, l2, bend, out) {
  const dy = target.y - root.y, dz = target.z - root.z;
  const raw = Math.hypot(dy, dz) || 1e-6;
  const d = Math.min(raw, (l1 + l2) * 0.999);
  const ang = bend * Math.acos(Math.max(-1, Math.min(1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d))));
  const uz = dz / raw, uy = dy / raw;
  const kz = uz * Math.cos(ang) - uy * Math.sin(ang);
  const ky = uz * Math.sin(ang) + uy * Math.cos(ang);
  return out.set((root.x + target.x) / 2, root.y + ky * l1, root.z + kz * l1);
}

function makeWheel() {
  const w = new THREE.Group();
  w.add(new THREE.Mesh(tireGeo, SHARED.tire), new THREE.Mesh(rimGeo, SHARED.rim), new THREE.Mesh(hubGeo, SHARED.rim));
  for (let k = 0; k < 3; k++) {
    const sp = new THREE.Mesh(spokeGeo, SHARED.rim);
    sp.rotation.x = (k * Math.PI) / 3;
    w.add(sp);
  }
  for (const c of w.children) c.castShadow = true;
  return w;
}

function nameTag(text, color) {
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 64;
  const g = cv.getContext('2d');
  g.fillStyle = 'rgba(10,14,20,0.62)';
  g.beginPath(); g.roundRect(4, 8, 248, 48, 24); g.fill();
  g.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
  g.beginPath(); g.arc(34, 32, 10, 0, TAU); g.fill();
  g.fillStyle = '#fff';
  g.font = 'bold 30px "Malgun Gothic", "Segoe UI", sans-serif';
  g.textBaseline = 'middle';
  g.fillText(text, 56, 34);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false }));
  sp.scale.set(2.2, 0.55, 1);
  sp.position.set(0, 2.15, 0);
  return sp;
}

export class Rider {
  constructor({ jersey = 0xff7a1a, helmet = 0xffffff, name = '', tag = false } = {}) {
    this.root = new THREE.Group();
    this.crank = Math.random() * TAU;
    this.wheelAngle = 0;
    const jerseyMat = mat(jersey);
    const add = (mesh) => { mesh.castShadow = true; this.root.add(mesh); return mesh; };
    const cyl = (m) => add(new THREE.Mesh(unitCyl, m));

    this.rear = makeWheel(); this.rear.position.set(0, WHEEL_R, -0.52);
    this.front = makeWheel(); this.front.position.set(0, WHEEL_R, 0.5);
    this.root.add(this.rear, this.front);

    // 프레임
    const P = (x, y, z) => new THREE.Vector3(x, y, z);
    const rearHub = this.rear.position, frontHub = this.front.position;
    const seatCluster = P(0, 0.86, -0.22), headTop = P(0, 0.92, 0.38), headBottom = P(0, 0.74, 0.42), seatTop = P(0, 0.93, -0.27);
    const bar = P(0, 0.98, 0.45);
    const tube = (from, to, r = 0.024) => setLimb(cyl(SHARED.frame), from, to, r);
    tube(rearHub, BB); tube(rearHub, seatCluster, 0.018); tube(BB, seatCluster, 0.026); tube(seatCluster, headTop, 0.026);
    tube(BB, headBottom, 0.03); tube(headBottom, frontHub, 0.02); tube(seatCluster, seatTop, 0.015); tube(headTop, bar, 0.02);
    const saddle = add(new THREE.Mesh(saddleGeo, SHARED.shorts)); saddle.position.copy(seatTop).add(P(0, 0.02, 0));
    const handlebar = add(new THREE.Mesh(barGeo, SHARED.frame)); handlebar.position.copy(bar);

    // 몸통·머리
    this.hip = P(0, 0.97, -0.25);
    const shoulder = P(0, 1.32, 0.19);
    setLimb(cyl(jerseyMat), this.hip, shoulder, 0.17, 0.12);
    const head = add(new THREE.Mesh(headGeo, SHARED.skin)); head.position.set(0, 1.45, 0.3);
    const hel = add(new THREE.Mesh(helmetGeo, mat(helmet))); hel.position.set(0, 1.49, 0.28); hel.rotation.x = 0.25;

    // 팔 (자세 고정이라 한 번만 계산)
    for (const sx of [-1, 1]) {
      const sh = P(sx * 0.19, 1.3, 0.17), hand = P(sx * 0.21, 0.99, 0.44);
      const elbow = ik(sh, hand, 0.29, 0.29, -1, P());
      setLimb(cyl(jerseyMat), sh, elbow, 0.055);
      setLimb(cyl(SHARED.skin), elbow, hand, 0.04);
    }

    // 다리와 크랭크 (매 프레임 갱신)
    this.legs = [-1, 1].map((sx) => ({
      sx,
      thigh: cyl(SHARED.shorts), shin: cyl(SHARED.skin),
      shoe: add(new THREE.Mesh(shoeGeo, SHARED.shoe)), arm: cyl(SHARED.rim),
      hip: P(sx * 0.1, 0.97, -0.25), pedal: P(), ankle: P(),
    }));
    if (tag) this.root.add((this.tag = nameTag(name, jersey)));
    this.pose();
  }

  pose() {
    for (const leg of this.legs) {
      const ph = this.crank + (leg.sx > 0 ? 0 : Math.PI);
      leg.pedal.set(leg.sx * 0.13, BB.y - CRANK * Math.cos(ph), BB.z - CRANK * Math.sin(ph));
      b.set(leg.sx * 0.03, BB.y, BB.z);
      setLimb(leg.arm, b, leg.pedal, 0.012, 0.02);
      leg.ankle.set(leg.sx * 0.12, leg.pedal.y + 0.07, leg.pedal.z - 0.05);
      ik(leg.hip, leg.ankle, 0.44, 0.43, 1, knee);
      knee.x = leg.sx * 0.11;
      setLimb(leg.thigh, leg.hip, knee, 0.075);
      setLimb(leg.shin, knee, leg.ankle, 0.05);
      leg.shoe.position.set(leg.sx * 0.12, leg.pedal.y + 0.035, leg.pedal.z + 0.03);
    }
  }

  update(dt, speed, cadence) {
    this.wheelAngle = (this.wheelAngle + (speed / WHEEL_R) * dt) % TAU;
    this.rear.rotation.x = this.front.rotation.x = this.wheelAngle;
    if (cadence > 0) {
      this.crank = (this.crank + (cadence / 60) * TAU * dt) % TAU;
      this.pose();
    }
  }

  // p = course.sample() 결과, lat = 도로 중앙에서 오른쪽(+)으로 떨어진 거리
  place(p, lat) {
    this.root.position.set(p.x - p.tz * lat, p.y + 0.08, p.z + p.tx * lat);
    this.root.rotation.set(-Math.atan(p.grade), Math.atan2(p.tx, p.tz), 0, 'YXZ');
  }
}
