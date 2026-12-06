// 3D 월드: 하늘, 지형, 도로, 출발/오르막 아치 + 코스별 풍경.
//   산: 나무, 눈 덮인 먼 산, 구름
//   해변: 바다(반짝이는 물결), 파도 거품, 야자수, 보드워크, 파라솔·선탠하는 사람들, 조깅하는 사람들, 요트, 섬
// 전부 root 그룹 하나에 넣어서 코스를 바꿀 때 통째로 지우고 다시 만든다. 로우폴리(flatShading).
import * as THREE from '../vendor/three.module.js';
import { fbm, mulberry32, smoothstep } from './course.js';
import { makePerson, makeUmbrella, makeTowel, bake } from './people.js';

const TAU = Math.PI * 2;
const THEMES = {
  mountain: { top: 0x3f86e0, horizon: 0xdcecfb, fog: [260, 1900], hemi: [0xd8ecff, 0x56703c, 1.25], sun: [0xfff1d8, 2.3] },
  beach: { top: 0x1b7fe2, horizon: 0xd8f1ff, fog: [320, 2600], hemi: [0xe8f6ff, 0xc8b07a, 1.35], sun: [0xfff3df, 2.6] },
};

export function buildWorld(scene, course, renderer) {
  const rand = mulberry32(20261025);
  const beach = !!course.coastZ;
  const th = THEMES[beach ? 'beach' : 'mountain'];
  const root = new THREE.Group();
  scene.add(root);
  scene.background = new THREE.Color(th.horizon);
  scene.fog = new THREE.Fog(th.horizon, ...th.fog);

  const sky = buildSky(th.top, th.horizon);
  const hemi = new THREE.HemisphereLight(...th.hemi);
  const sun = new THREE.DirectionalLight(...th.sun);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -40, right: 40, top: 40, bottom: -40, near: 1, far: 400 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  root.add(sky, hemi, sun, sun.target);

  root.add(buildTerrain(course, rand, beach));
  root.add(...buildRoad(course, renderer));
  const clouds = buildClouds(course, rand);
  root.add(clouds);
  const updaters = [];
  if (beach) updaters.push(...buildBeach(root, course, rand, renderer));
  else root.add(...buildTrees(course, rand), buildMountains(course, rand));

  const seg = course.segment;
  root.add(placeOnRoad(course, makeArch('출발 · 도착', '#ff7a1a', '#1a0d00'), 0));
  root.add(placeOnRoad(course, startLine(), 0));
  root.add(placeOnRoad(course, makeArch(course.arches[0], '#2f6fd6', '#ffffff'), seg.start));
  root.add(placeOnRoad(course, makeArch(course.arches[1], '#d63a3a', '#ffffff'), seg.end));

  const center = new THREE.Vector3((course.bounds.minX + course.bounds.maxX) / 2, 0, (course.bounds.minZ + course.bounds.maxZ) / 2);
  let time = 0;
  return {
    root,
    update(focus, camera, dt) {
      time += dt;
      sun.position.set(focus.x + 70, focus.y + 140, focus.z + 45);
      sun.target.position.copy(focus);
      sky.position.copy(camera.position);
      for (const c of clouds.children) {
        c.position.x += c.userData.speed * dt;
        if (c.position.x > center.x + 2800) c.position.x -= 5600;
      }
      for (const u of updaters) u(dt, focus, time);
    },
    // 사람 모델처럼 여러 번 같이 쓰는 지오메트리·재질(userData.shared)은 남겨둔다
    dispose() {
      scene.remove(root);
      root.traverse((o) => {
        if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose();
        for (const m of [].concat(o.material ?? [])) {
          if (m.userData.shared) continue;
          m.map?.dispose();
          m.dispose();
        }
      });
    },
  };
}

function buildSky(top, horizon) {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { top: { value: new THREE.Color(top) }, horizon: { value: new THREE.Color(horizon) } },
    vertexShader: 'varying vec3 vP; void main() { vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 top; uniform vec3 horizon; varying vec3 vP;
      void main() { float t = pow(clamp(vP.y, 0.0, 1.0), 0.55); gl_FragColor = vec4(mix(horizon, top, t), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(6000, 32, 16), mat);
  sky.renderOrder = -1;
  return sky;
}

function buildTerrain(course, rand, beach) {
  const M = 700, SP = 10;
  const b = course.bounds;
  const x0 = b.minX - M, z0 = b.minZ - M;
  const nx = Math.ceil((b.maxX - b.minX + 2 * M) / SP) + 1;
  const nz = Math.ceil((b.maxZ - b.minZ + 2 * M) / SP) + 1;
  const pos = new Float32Array(nx * nz * 3);
  const col = new Float32Array(nx * nz * 3);
  const grassA = new THREE.Color(beach ? 0x86c45a : 0x78b552), grassB = new THREE.Color(beach ? 0x4f9a43 : 0x4f8f3c);
  const dry = new THREE.Color(0xa6b45a), dirt = new THREE.Color(beach ? 0xd2bf92 : 0xa3916c);
  const sand = new THREE.Color(0xeedcab), wetSand = new THREE.Color(0xcdb487), seabed = new THREE.Color(0x2f8f98);
  const c = new THREE.Color();
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const k = iz * nx + ix;
      // 격자를 살짝 흔들어서 로우폴리 면이 덜 규칙적으로 보이게
      const edge = ix === 0 || iz === 0 || ix === nx - 1 || iz === nz - 1;
      const x = x0 + ix * SP + (edge ? 0 : (rand() - 0.5) * 5);
      const z = z0 + iz * SP + (edge ? 0 : (rand() - 0.5) * 5);
      const { h, d, side } = course.terrain(x, z);
      pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
      const nv = fbm(x * 2.3 + 500, z * 2.3 - 300);
      c.lerpColors(grassA, grassB, smoothstep(0.3, 0.7, nv));
      c.lerp(dry, smoothstep(0.62, 0.8, fbm(x * 1.3 - 90, z * 1.3 + 40)) * 0.6);
      if (beach) {
        // 모래는 도로의 바다 쪽(오른쪽)과 물가에만. 도로 건너편 육지는 잔디
        const cz = course.coastZ(x) - z;
        const sandy = (side > 0 || d > 60) && cz < 170 && h < 5 ? 1 - smoothstep(120, 170, cz) : 1 - smoothstep(25, 45, cz);
        if (sandy > 0) c.lerp(sand.clone().lerp(wetSand, 1 - smoothstep(6, 22, cz)), sandy);
        if (h < -0.2) c.lerpColors(wetSand, seabed, smoothstep(-0.2, -5, h));
      }
      c.lerp(dirt, 1 - smoothstep(5, 10, d));
      col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
    }
  }
  const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
  let o = 0;
  for (let iz = 0; iz < nz - 1; iz++) {
    for (let ix = 0; ix < nx - 1; ix++) {
      const a = iz * nx + ix, b2 = a + 1, c2 = a + nx, d2 = c2 + 1;
      idx[o++] = a; idx[o++] = c2; idx[o++] = b2;
      idx[o++] = b2; idx[o++] = c2; idx[o++] = d2;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  mesh.receiveShadow = true;
  return mesh;
}

function roadTexture(renderer) {
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 512;
  const g = cv.getContext('2d');
  g.fillStyle = '#4b4e54';
  g.fillRect(0, 0, 256, 512);
  for (let i = 0; i < 5000; i++) {
    const v = 58 + Math.random() * 45;
    g.fillStyle = `rgba(${v},${v},${v + 5},0.55)`;
    g.fillRect(Math.random() * 256, Math.random() * 512, 2, 2);
  }
  g.fillStyle = '#ecece4';
  g.fillRect(12, 0, 7, 512);
  g.fillRect(237, 0, 7, 512);
  for (const y of [0, 256]) g.fillRect(125, y, 6, 150); // 10m에 3m 점선 두 개
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

// 도로 중심선을 따라 [latA, latB] 폭의 띠를 만든다 (도로, 보드워크 공용). 양옆으로 drop만큼 내려가는 옆면 포함.
function ribbon(course, { from = 0, to = course.length, latA, latB, lift, drop, uvScale }) {
  const { step } = course;
  const count = Math.round((to - from) / step);
  const top = new Float32Array((count + 1) * 2 * 3), uv = new Float32Array((count + 1) * 2 * 2);
  const side = new Float32Array((count + 1) * 4 * 3);
  const p = {};
  for (let i = 0; i <= count; i++) {
    const s = from + i * step;
    course.sample(s, p);
    const rx = -p.tz, rz = p.tx, y = p.y + lift;
    const ax = p.x + rx * latA, az = p.z + rz * latA, bx = p.x + rx * latB, bz = p.z + rz * latB;
    top.set([ax, y, az, bx, y, bz], i * 6);
    uv.set([0, (s - from) / uvScale, 1, (s - from) / uvScale], i * 4);
    const o = 0.7 * Math.sign(latB - latA);
    side.set([ax - rx * o, y - drop, az - rz * o, ax, y, az, bx, y, bz, bx + rx * o, y - drop, bz + rz * o], i * 12);
  }
  const ti = [], si = [];
  for (let i = 0; i < count; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    ti.push(a, b, c, b, d, c);
    const q0 = i * 4, q1 = q0 + 4;
    si.push(q0, q0 + 1, q1, q0 + 1, q1 + 1, q1, q0 + 2, q0 + 3, q1 + 2, q0 + 3, q1 + 3, q1 + 2);
  }
  const topGeo = new THREE.BufferGeometry();
  topGeo.setAttribute('position', new THREE.BufferAttribute(top, 3));
  topGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  topGeo.setIndex(ti);
  topGeo.computeVertexNormals();
  const sideGeo = new THREE.BufferGeometry();
  sideGeo.setAttribute('position', new THREE.BufferAttribute(side, 3));
  sideGeo.setIndex(si);
  sideGeo.computeVertexNormals();
  return { topGeo, sideGeo };
}

function buildRoad(course, renderer) {
  const { topGeo, sideGeo } = ribbon(course, { latA: -4, latB: 4, lift: 0.08, drop: 0.9, uvScale: 10 });
  const road = new THREE.Mesh(topGeo, new THREE.MeshLambertMaterial({ map: roadTexture(renderer) }));
  road.receiveShadow = true;
  const shoulder = new THREE.Mesh(sideGeo, new THREE.MeshLambertMaterial({ color: course.coastZ ? 0xc9b48a : 0x8f8268, side: THREE.DoubleSide }));
  shoulder.receiveShadow = true;
  return [road, shoulder];
}

function buildTrees(course, rand) {
  const b = course.bounds, M = 650;
  const spots = [];
  for (let tries = 0; spots.length < 2800 && tries < 30000; tries++) {
    const x = b.minX - M + rand() * (b.maxX - b.minX + 2 * M);
    const z = b.minZ - M + rand() * (b.maxZ - b.minZ + 2 * M);
    if (fbm(x * 1.6 + 100, z * 1.6) < 0.4 && rand() > 0.12) continue; // 숲 덩어리
    const { h, d } = course.terrain(x, z);
    if (d < 13) continue;
    if (d > 260 && rand() > 0.35) continue;
    spots.push({ x, z, h, s: 0.7 + rand() * 0.8, sy: 0.9 + rand() * 0.35, rot: rand() * TAU, pine: rand() < 0.55, tint: rand() });
  }
  const pineGeo = new THREE.ConeGeometry(2.4, 7, 7).translate(0, 6, 0);
  const roundGeo = new THREE.IcosahedronGeometry(3, 0).translate(0, 5.3, 0);
  const trunkGeo = new THREE.CylinderGeometry(0.25, 0.4, 3, 6).translate(0, 1.5, 0);
  const leaf = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
  const pines = spots.filter((t) => t.pine), rounds = spots.filter((t) => !t.pine);
  const pineMesh = instanced(pineGeo, leaf, pines, (t, c) => c.setHSL(0.33 + t.tint * 0.05, 0.45, 0.22 + t.tint * 0.08));
  const roundMesh = instanced(roundGeo, leaf, rounds, (t, c) => c.setHSL(0.24 + t.tint * 0.08, 0.5, 0.32 + t.tint * 0.1));
  const trunkMesh = instanced(trunkGeo, new THREE.MeshLambertMaterial({ color: 0x6b4a2f, flatShading: true }), spots);
  return [pineMesh, roundMesh, trunkMesh];
}

// spots: { x, z, h, s, sy, rot, tint } 목록을 InstancedMesh 하나로
function instanced(geo, material, spots, colorFn) {
  const mesh = new THREE.InstancedMesh(geo, material, spots.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3(), c = new THREE.Color();
  const Y = new THREE.Vector3(0, 1, 0);
  spots.forEach((t, i) => {
    p.set(t.x, t.h - 0.3, t.z); q.setFromAxisAngle(Y, t.rot); sc.set(t.s, t.s * (t.sy ?? 1), t.s);
    mesh.setMatrixAt(i, m.compose(p, q, sc));
    if (colorFn) mesh.setColorAt(i, colorFn(t, c));
  });
  mesh.castShadow = true;
  return mesh;
}

function buildMountains(course, rand) {
  const g = new THREE.Group();
  const cx = (course.bounds.minX + course.bounds.maxX) / 2, cz = (course.bounds.minZ + course.bounds.maxZ) / 2;
  const rockMat = new THREE.MeshLambertMaterial({ color: 0x8aa0b6, flatShading: true, fog: false });
  const snowMat = new THREE.MeshLambertMaterial({ color: 0xf4f8ff, flatShading: true, fog: false });
  for (let i = 0; i < 42; i++) {
    const a = (i / 42) * TAU + rand() * 0.12;
    const r = 2500 + rand() * 900;
    const hgt = 260 + rand() * 420, rad = 380 + rand() * 420;
    const seg = 6 + Math.floor(rand() * 3);
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
    const mtn = new THREE.Mesh(new THREE.ConeGeometry(rad, hgt, seg), rockMat);
    mtn.position.set(x, hgt / 2 - 60, z);
    mtn.rotation.y = rand() * TAU;
    g.add(mtn);
    if (hgt > 470) {
      const capH = hgt * 0.3;
      const cap = new THREE.Mesh(new THREE.ConeGeometry(rad * 0.3 * 1.04, capH, seg), snowMat);
      cap.position.set(x, hgt - 60 - capH / 2 + 1, z);
      cap.rotation.y = mtn.rotation.y;
      g.add(cap);
    }
  }
  return g;
}

function buildClouds(course, rand) {
  const g = new THREE.Group();
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x9aa6b8, flatShading: true, fog: false });
  const geo = new THREE.IcosahedronGeometry(1, 0);
  const cx = (course.bounds.minX + course.bounds.maxX) / 2, cz = (course.bounds.minZ + course.bounds.maxZ) / 2;
  for (let i = 0; i < 26; i++) {
    const cloud = new THREE.Group();
    const parts = 4 + Math.floor(rand() * 4);
    for (let k = 0; k < parts; k++) {
      const puff = new THREE.Mesh(geo, mat);
      const s = 30 + rand() * 35;
      puff.scale.set(s * 1.3, s * 0.6, s);
      puff.position.set((k - parts / 2) * 40 + rand() * 20, rand() * 15, rand() * 40 - 20);
      cloud.add(puff);
    }
    cloud.position.set(cx + (rand() - 0.5) * 5200, 380 + rand() * 180, cz + (rand() - 0.5) * 5200);
    cloud.userData.speed = 2 + rand() * 3;
    g.add(cloud);
  }
  return g;
}

// ---------------- 해변 ----------------

function buildBeach(root, course, rand, renderer) {
  const sea = buildSea(course);
  const foam = buildFoam(course);
  const joggers = buildJoggers(course, rand);
  const boats = buildBoats(course, rand);
  root.add(sea.mesh, sea.floor, foam.mesh, buildIslands(course, rand), ...buildBoardwalk(course, renderer),
    ...buildPalms(course, rand), bake(beachStatics(course, rand)), joggers.group, boats.group);
  return [sea.update, foam.update, joggers.update, boats.update];
}

// 바다: 퐁 재질의 법선을 시간에 따라 흔들어서 햇빛이 반짝이게 한다
function buildSea(course) {
  const b = course.bounds, cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
  const uTime = { value: 0 };
  const mat = new THREE.MeshPhongMaterial({ color: 0x1690b8, specular: 0xd8f4ff, shininess: 120, transparent: true, opacity: 0.84 });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uTime;
    sh.vertexShader = `varying vec3 vWPos;\n${sh.vertexShader}`.replace('#include <begin_vertex>',
      '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(position, 1.0)).xyz;');
    sh.fragmentShader = `uniform float uTime;\nvarying vec3 vWPos;\n${sh.fragmentShader}`.replace('#include <normal_fragment_maps>',
      `#include <normal_fragment_maps>
      { vec2 p = vWPos.xz; float t = uTime;
        float a = sin(p.x * 0.35 + t * 1.3) + sin(p.y * 0.29 - t * 1.1) + 0.6 * sin((p.x + p.y) * 0.8 + t * 2.1) + 0.4 * sin((p.x - p.y) * 1.7 - t * 2.7);
        float b = cos(p.y * 0.33 + t * 1.2) + cos(p.x * 0.27 - t * 0.9) + 0.6 * cos((p.x - p.y) * 0.75 + t * 1.9) + 0.4 * cos((p.x + p.y) * 1.5 + t * 2.4);
        normal = normalize((viewMatrix * vec4(normalize(vec3(a * 0.07, 1.0, b * 0.07)), 0.0)).xyz); }`);
  };
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(16000, 16000).rotateX(-Math.PI / 2), mat);
  mesh.position.set(cx, 0, cz);
  mesh.receiveShadow = true;
  // 지형이 끝나는 먼 바다 밑바닥 (투명한 물 너머가 비어 보이지 않게)
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(16000, 16000).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x1d6f80 }));
  floor.position.set(cx, -14.5, cz);
  return { mesh, floor, update: (dt) => { uTime.value += dt; } };
}

// 물가를 따라 흰 거품 띠. 밀려왔다 빠지면서 진해졌다 옅어진다
function buildFoam(course) {
  const b = course.bounds;
  const pts = [];
  for (let x = b.minX - 1600; x <= b.maxX + 1600; x += 6) {
    let lo = course.coastZ(x) - 90, hi = course.coastZ(x) + 40; // lo는 모래(물 위), hi는 물속
    for (let k = 0; k < 14; k++) { const mid = (lo + hi) / 2; if (course.terrain(x, mid).h > 0) lo = mid; else hi = mid; }
    pts.push([x, (lo + hi) / 2]);
  }
  const pos = new Float32Array(pts.length * 6), idx = [];
  pts.forEach(([x, z], i) => {
    pos.set([x, 0.06, z - 1.2, x, 0.06, z + 2.2], i * 6);
    if (i) idx.push(i * 2 - 2, i * 2, i * 2 - 1, i * 2 - 1, i * 2, i * 2 + 1);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  return {
    mesh,
    update: (dt, focus, t) => {
      mat.opacity = 0.3 + 0.35 * (0.5 + 0.5 * Math.sin(t * 1.4));
      mesh.position.z = 0.9 * Math.sin(t * 0.7);
    },
  };
}

function buildIslands(course, rand) {
  const g = new THREE.Group();
  const mat = new THREE.MeshLambertMaterial({ color: 0x7ea79c, flatShading: true, fog: false });
  const b = course.bounds;
  for (let i = 0; i < 7; i++) {
    const x = b.minX - 1200 + rand() * (b.maxX - b.minX + 2400);
    const rad = 300 + rand() * 450, hgt = 70 + rand() * 170;
    const isl = new THREE.Mesh(new THREE.ConeGeometry(rad, hgt, 7 + Math.floor(rand() * 3)), mat);
    isl.position.set(x, hgt / 2 - 25, course.coastZ(x) + 2100 + rand() * 1200);
    isl.scale.z = 0.6;
    isl.rotation.y = rand() * TAU;
    g.add(isl);
  }
  return g;
}

function plankTexture(renderer) {
  const cv = document.createElement('canvas');
  cv.width = 128; cv.height = 128;
  const g = cv.getContext('2d');
  for (let y = 0; y < 128; y += 16) {
    const v = 150 + Math.random() * 40;
    g.fillStyle = `rgb(${v + 30},${v - 5},${v - 50})`;
    g.fillRect(0, y, 128, 15);
    g.fillStyle = 'rgba(60,35,15,0.6)';
    g.fillRect(0, y + 15, 128, 1);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

// 도로 바다 쪽 옆의 나무 산책로 (조깅하는 사람들이 달리는 곳)
export const BOARDWALK = [6.4, 9.8];
function buildBoardwalk(course, renderer) {
  const { s0, s1 } = course.coast;
  const { topGeo, sideGeo } = ribbon(course, { from: s0 + 30, to: s1 - 30, latA: BOARDWALK[0], latB: BOARDWALK[1], lift: 0.12, drop: 1.2, uvScale: 2 });
  const top = new THREE.Mesh(topGeo, new THREE.MeshLambertMaterial({ map: plankTexture(renderer) }));
  top.receiveShadow = true;
  const side = new THREE.Mesh(sideGeo, new THREE.MeshLambertMaterial({ color: 0x7a5a3a, side: THREE.DoubleSide }));
  return [top, side];
}

// 휘어진 줄기 + 늘어진 잎 8장짜리 야자수 (InstancedMesh 두 개)
function buildPalms(course, rand) {
  const trunk = new THREE.CylinderGeometry(0.2, 0.32, 7.5, 6, 8).translate(0, 3.75, 0);
  const tp = trunk.attributes.position;
  for (let i = 0; i < tp.count; i++) tp.setX(i, tp.getX(i) + 0.9 * (tp.getY(i) / 7.5) ** 2);
  trunk.computeVertexNormals();
  const fronds = [];
  for (let k = 0; k < 8; k++) {
    fronds.push(new THREE.BoxGeometry(0.85, 0.05, 3.4).translate(0, 0, 1.7)
      .rotateX(0.35 + (k % 2) * 0.25).rotateY((k / 8) * TAU + 0.2).translate(0.9, 7.5, 0).toNonIndexed());
  }
  const crown = new THREE.BufferGeometry();
  crown.setAttribute('position', new THREE.Float32BufferAttribute(fronds.flatMap((f) => [...f.attributes.position.array]), 3));
  crown.computeVertexNormals();
  fronds.forEach((f) => f.dispose());

  const spots = [];
  const add = (x, z, scale = 0.8 + rand() * 0.45) => {
    const { h, d } = course.terrain(x, z);
    if (d < 7.5 || h < 0.6) return;
    spots.push({ x, z, h, s: scale, rot: rand() * TAU, tint: rand() });
  };
  // 해안도로 양옆 가로수
  const p = {};
  const { s0, s1 } = course.coast;
  for (let s = s0; s < s1; s += 18 + rand() * 16) {
    course.sample(s, p);
    const lat = rand() < 0.7 ? -(8.5 + rand() * 3) : 12 + rand() * 6;
    add(p.x - p.tz * lat, p.z + p.tx * lat);
  }
  // 내륙 야자수 숲
  const b = course.bounds;
  for (let tries = 0; spots.length < 1100 && tries < 20000; tries++) {
    const x = b.minX - 600 + rand() * (b.maxX - b.minX + 1200);
    const z = b.minZ - 600 + rand() * (b.maxZ - b.minZ + 1200);
    if (course.coastZ(x) - z < 120) continue;
    if (fbm(x * 1.7 + 40, z * 1.7) < 0.42 && rand() > 0.15) continue;
    add(x, z);
  }
  const leaf = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, side: THREE.DoubleSide });
  return [
    instanced(trunk, new THREE.MeshLambertMaterial({ color: 0x8a6a45, flatShading: true }), spots),
    instanced(crown, leaf, spots, (t, c) => c.setHSL(0.27 + t.tint * 0.06, 0.55, 0.3 + t.tint * 0.1)),
  ];
}

// 모래사장 위 해안 구간의 지점 (도로에서 lat만큼 떨어진 곳)
function beachSpot(course, s, lat) {
  const p = course.sample(s);
  const x = p.x - p.tz * lat, z = p.z + p.tx * lat;
  const { h, d } = course.terrain(x, z);
  return { x, z, h, d, c: course.coastZ(x) - z, heading: Math.atan2(p.tx, p.tz) };
}

// 안 움직이는 것들: 파라솔·수건·선탠하는 사람, 물가에 서 있는 사람, 배구 코트, 구조대 망루, 해변 건물 → bake
function beachStatics(course, rand) {
  const out = [];
  const { s0, s1 } = course.coast;
  const at = (obj, sp, yaw) => { obj.position.set(sp.x, sp.h, sp.z); obj.rotation.y = yaw; out.push(obj); return obj; };

  // 파라솔 + 수건 + 누워 있는 사람 (도로에서 잘 보이게 보드워크 가까이에 많이)
  for (let tries = 0, n = 0; n < 140 && tries < 1500; tries++) {
    const sp = beachSpot(course, s0 + rand() * (s1 - s0), 13 + rand() ** 1.5 * 45);
    if (sp.c < 16 || sp.c > 95 || sp.h < 0.3 || sp.d < 12) continue;
    n++;
    const yaw = sp.heading + (rand() - 0.5) * 0.8;
    at(makeUmbrella(rand), sp, yaw);
    const towels = rand() < 0.4 ? 2 : 1;
    for (let k = 0; k < towels; k++) {
      const spot = new THREE.Group();
      spot.add(makeTowel(rand));
      if (rand() < 0.8) {
        const person = makePerson(rand, rand() < 0.65, { lo: true });
        person.lie(rand() < 0.7);
        person.root.position.z = 0.85;
        spot.add(person.root);
      }
      spot.position.set(sp.x + Math.cos(yaw) * (k ? -1.4 : 1.2), sp.h, sp.z - Math.sin(yaw) * (k ? -1.4 : 1.2));
      spot.rotation.y = yaw;
      out.push(spot);
    }
  }
  // 물가·모래사장에 서 있는 사람
  for (let tries = 0, n = 0; n < 55 && tries < 900; tries++) {
    const sp = beachSpot(course, s0 + rand() * (s1 - s0), 13 + rand() * 70);
    if (sp.c < 8 || sp.c > 90 || sp.h < 0.05 || sp.d < 12) continue;
    n++;
    const person = makePerson(rand, rand() < 0.65, { lo: true });
    person.stand();
    at(person.root, sp, rand() * TAU);
  }
  // 비치발리볼 코트 2개
  for (const f of [0.35, 0.7]) {
    const sp = beachSpot(course, s0 + (s1 - s0) * f, 34);
    if (sp.h < 0.3) continue;
    const court = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.5, 6), new THREE.MeshLambertMaterial({ color: 0xdddddd }));
    for (const x of [-4, 4]) { const pl = pole.clone(); pl.position.set(x, 1.25, 0); court.add(pl); }
    const net = new THREE.Mesh(new THREE.BoxGeometry(8, 0.8, 0.03), new THREE.MeshLambertMaterial({ color: 0x333333 }));
    net.position.y = 2.0;
    court.add(net);
    for (const [x, z] of [[-2, 3], [2, 4], [-1.5, -3.5], [2.5, -3]]) {
      const pl = makePerson(rand, rand() < 0.6, { lo: true });
      pl.stand();
      pl.root.position.set(x, 0, z);
      pl.root.rotation.y = z > 0 ? Math.PI : 0;
      court.add(pl.root);
    }
    at(court, sp, sp.heading);
  }
  // 구조대 망루 3개
  for (const f of [0.15, 0.5, 0.85]) {
    const sp = beachSpot(course, s0 + (s1 - s0) * f, 48);
    if (sp.h < 0.3) continue;
    const tower = new THREE.Group();
    const wood = new THREE.MeshLambertMaterial({ color: 0xe8e2d0 });
    for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.15, 2.4, 0.15), wood);
      leg.position.set(x, 1.2, z);
      tower.add(leg);
    }
    const hut = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.6, 2.4), wood);
    hut.position.y = 3.2;
    const roof = new THREE.Mesh(new THREE.ConeGeometry(2.1, 1, 4).rotateY(Math.PI / 4), new THREE.MeshLambertMaterial({ color: 0xe03a3a }));
    roof.position.y = 4.5;
    tower.add(hut, roof);
    at(tower, sp, sp.heading);
  }
  // 도로 건너편(육지 쪽) 파스텔 톤 리조트 건물
  const pastel = [0xfdfaf2, 0xf6e7c8, 0xf9d5d3, 0xcfe8f5, 0xd5f0dc, 0xfbe3b0];
  for (let s = s0 + 60; s < s1 - 60; s += 90 + rand() * 70) {
    const lat = -(32 + rand() * 30);
    const sp = beachSpot(course, s, lat);
    if (sp.d < 22 || sp.h < 0.5) continue;
    const w = 14 + rand() * 12, dpt = 10 + rand() * 7, hgt = 7 + rand() * 22;
    const bld = new THREE.Group();
    const wall = new THREE.Mesh(new THREE.BoxGeometry(w, hgt, dpt), new THREE.MeshLambertMaterial({ color: pastel[Math.floor(rand() * pastel.length)] }));
    wall.position.y = hgt / 2 - 0.5;
    const roof = new THREE.Mesh(new THREE.BoxGeometry(w + 0.8, 0.5, dpt + 0.8), new THREE.MeshLambertMaterial({ color: 0xffffff }));
    roof.position.y = hgt;
    bld.add(wall, roof);
    // 층마다 창문 띠
    for (let y = 2.5; y < hgt - 1.5; y += 3.2) {
      const win = new THREE.Mesh(new THREE.BoxGeometry(w * 0.86, 1.3, dpt + 0.1), new THREE.MeshLambertMaterial({ color: 0x5a8fb5 }));
      win.position.y = y;
      bld.add(win);
    }
    at(bld, sp, sp.heading);
  }
  return out;
}

// 보드워크 위를 왕복하며 달리거나 걷는 사람들
function buildJoggers(course, rand) {
  const group = new THREE.Group();
  const { s0, s1 } = course.coast;
  const lo = s0 + 50, hi = s1 - 50;
  const list = [];
  for (let i = 0; i < 48; i++) {
    const person = makePerson(rand, rand() < 0.82); // 러너는 대부분 여자
    const walker = i >= 34;
    const dir = rand() < 0.5 ? 1 : -1;
    list.push({
      person, dir, s: lo + rand() * (hi - lo), speed: walker ? 1.2 + rand() * 0.4 : 2.4 + rand() * 1.3,
      amount: walker ? 0.42 : 1, phase: rand() * TAU,
    });
    group.add(person.root);
  }
  const p = {};
  return {
    group,
    update(dt, focus) {
      for (const j of list) {
        j.s += j.dir * j.speed * dt;
        if (j.s > hi || j.s < lo) { j.dir = -j.dir; j.s = Math.min(hi, Math.max(lo, j.s)); }
        course.sample(j.s, p);
        const lat = j.dir > 0 ? BOARDWALK[0] + 1 : BOARDWALK[1] - 1; // 오른쪽 통행
        const x = p.x - p.tz * lat, z = p.z + p.tx * lat;
        const root = j.person.root;
        root.visible = (x - focus.x) ** 2 + (z - focus.z) ** 2 < 300 * 300;
        if (!root.visible) continue;
        root.position.set(x, p.y + 0.12, z);
        root.rotation.y = Math.atan2(p.tx * j.dir, p.tz * j.dir);
        j.phase += dt * j.speed * (j.amount < 1 ? 3.2 : 2.6);
        j.person.run(j.phase, j.amount);
      }
    },
  };
}

// 먼바다 요트: 둥실둥실 흔들리며 천천히 흘러간다
function buildBoats(course, rand) {
  const group = new THREE.Group();
  const white = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
  const hullGeo = new THREE.BoxGeometry(1.8, 0.8, 5.6);
  const mastGeo = new THREE.CylinderGeometry(0.06, 0.06, 6.5, 5);
  const sailGeo = new THREE.BufferGeometry();
  sailGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0.8, -1.8, 0, 7, 0.1, 0, 0.8, 0.1], 3));
  sailGeo.computeVertexNormals();
  const sailMat = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  const b = course.bounds;
  const boats = [];
  for (let i = 0; i < 10; i++) {
    const boat = new THREE.Group();
    boat.add(new THREE.Mesh(hullGeo, white));
    const mast = new THREE.Mesh(mastGeo, white);
    mast.position.y = 3.6;
    const sail = new THREE.Mesh(sailGeo, sailMat);
    boat.add(mast, sail);
    const x = b.minX - 1000 + rand() * (b.maxX - b.minX + 2000);
    boat.position.set(x, 0.3, course.coastZ(x) + 140 + rand() * 900);
    boat.rotation.y = rand() * TAU;
    boat.userData = { ph: rand() * TAU, drift: 0.8 + rand() * 1.2 };
    boats.push(boat);
    group.add(boat);
  }
  return {
    group,
    update(dt, focus, t) {
      for (const bt of boats) {
        const { ph, drift } = bt.userData;
        bt.position.y = 0.25 + 0.22 * Math.sin(t * 0.8 + ph);
        bt.rotation.z = 0.07 * Math.sin(t * 0.6 + ph);
        bt.position.x += drift * dt;
      }
    },
  };
}

// ---------------- 공통: 아치·출발선 ----------------

function bannerTexture(text, bg, fg) {
  const cv = document.createElement('canvas');
  cv.width = 1024; cv.height = 128;
  const g = cv.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, 1024, 128);
  g.fillStyle = fg;
  g.font = 'bold 76px "Malgun Gothic", "Segoe UI", sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 512, 68);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function makeArch(text, bg, fg) {
  const g = new THREE.Group();
  const pillarMat = new THREE.MeshLambertMaterial({ color: 0x2b2f36 });
  const pillarGeo = new THREE.BoxGeometry(0.7, 6.6, 0.7);
  for (const sx of [-6.2, 6.2]) {
    const pl = new THREE.Mesh(pillarGeo, pillarMat);
    pl.position.set(sx, 3.3, 0);
    pl.castShadow = true;
    g.add(pl);
  }
  const side = new THREE.MeshLambertMaterial({ color: bg });
  const face = new THREE.MeshBasicMaterial({ map: bannerTexture(text, bg, fg) });
  const banner = new THREE.Mesh(new THREE.BoxGeometry(13.2, 1.65, 0.4), [side, side, side, side, face, face]);
  banner.position.y = 6.3;
  banner.castShadow = true;
  g.add(banner);
  return g;
}

function startLine() {
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 32;
  const g = cv.getContext('2d');
  for (let x = 0; x < 16; x++) for (let y = 0; y < 2; y++) {
    g.fillStyle = (x + y) % 2 ? '#111' : '#f4f4f4';
    g.fillRect(x * 16, y * 16, 16, 16);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const line = new THREE.Mesh(new THREE.PlaneGeometry(8, 1), new THREE.MeshLambertMaterial({ map: tex }));
  line.rotation.x = -Math.PI / 2;
  line.position.y = 0.1;
  line.receiveShadow = true;
  const g2 = new THREE.Group();
  g2.add(line);
  return g2;
}

function placeOnRoad(course, obj, s) {
  const p = course.sample(s);
  obj.position.set(p.x, p.y + 0.08, p.z);
  obj.rotation.y = Math.atan2(p.tx, p.tz);
  return obj;
}
