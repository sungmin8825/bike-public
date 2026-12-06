// 방구석 라이드: 메뉴 → 라이딩 → 기록. 자전거(FTMS 등) 파워로 물리 속도를 계산하고,
// 오르막에서는 자전거에 경사를 보내 페달을 무겁게 한다(지원할 때만).
import * as THREE from '../vendor/three.module.js';
import { BikeConnection, SimulatedBike } from './ble.js';
import { buildCourse, clamp } from './course.js';
import { buildWorld } from './world.js';
import { Rider } from './rider.js';
import { Hud, fmtTime } from './hud.js';
import { Sound } from './sound.js';
import { sessionFor, stepsFor, weekSummary, loadCoach, saveRecord, dayKey } from './coach.js';

const $ = (s) => document.querySelector(s);

// ---- 설정·기록 (브라우저 저장소. 막혀 있어도 게임은 돌아간다) ----
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 못 해도 진행 */ } },
};
const settings = {
  weight: 70, ftp: 150, bots: 4, autoRes: true, difficulty: 50, speedBoost: 1.6, hrBoost: true, maxHr: 185, sound: true,
  course: 'beach', followPlan: true, videoUrl: '', videoKmh: 25, videoSound: false, view: 0,
  ...store.get('ride.settings', {}),
};
// '실제 영상' 코스: 3D 대신 라이딩 영상을 페달 속도에 맞춰 튼다 (물리는 평지 해변 코스로 계산)
const videoMode = () => settings.course === 'video';
// 기록은 코스·속도 배율별로 따로 둔다 (다르면 랩 타임을 비교할 수 없어서). 예전 'x1.6' 기록은 산 코스 것.
const allRecords = store.get('ride.records2', {});
for (const k of Object.keys(allRecords)) if (k.startsWith('x')) { allRecords[`mountain@${k}`] ??= allRecords[k]; delete allRecords[k]; }
const rec = () => (allRecords[`${settings.course}@x${settings.speedBoost}`] ??= { bestLap: null, bestSeg: null });
const saveRecords = () => store.set('ride.records2', allRecords);
const sound = new Sound();
let history = store.get('ride.history', []);

// ---- 렌더러 ----
const renderer = new THREE.WebGLRenderer({ canvas: $('#view'), antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 9000);
function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

let course, world, hud, L;
let state = 'loading'; // loading | menu | riding | paused | summary
let mode = null; // 'bike' | 'keyboard'
let conn = null;
let hrConn = null; // 따로 연결한 심박계 (선택)
// 화면 속도: 물리 속도 × 속도 배율. 봇도 똑같이 배율을 받아서 순위·드래프트는 그대로다.
// 영상 모드에선 배율 없이 실제 속도로 (영상 재생 속도를 진짜 페달 속도에 맞추려고)
const boost = () => (videoMode() ? 1 : settings.speedBoost);
const kmh = (r) => r.v * 3.6 * boost();

// ---- 라이더 ----
const ROSTER = [
  { name: '꾸준이', color: 0x3d8bff, factor: 0.75 },
  { name: '번개', color: 0xffd23d, factor: 1.05 },
  { name: '느긋이', color: 0x3ccf7a, factor: 0.58 },
  { name: '언덕왕', color: 0xb46bff, factor: 0.88, climber: true },
  { name: '질주', color: 0xff4d6d, factor: 1.2 },
  { name: '산책러', color: 0x2fd3d3, factor: 0.66 },
];
const LANES = [-1.3, 1.3, -2.4, 2.4, -0.6, 0.7];
const START_S = [-4, 3, -8, 6, -12, 9];
const BIKE_KG = 9;
let riders = [];
let player = null;

function makeRider(def, s) {
  const model = new Rider({ jersey: def.color, helmet: def.me ? 0x15181d : 0xffffff, name: def.name, tag: !def.me });
  scene.add(model.root);
  const r = { ...def, s, lat: def.home, v: 0, power: 0, cadence: 0, draft: 0, hr: null, model, phase: Math.random() * 100,
    mass: (def.me ? settings.weight : 68 + Math.random() * 10) + BIKE_KG };
  riders.push(r);
  return r;
}

function setupRiders() {
  for (const r of riders) scene.remove(r.model.root);
  riders = [];
  player = makeRider({ name: '나', color: 0xff7a1a, me: true, home: 0 }, 0);
  ROSTER.slice(0, videoMode() ? 0 : settings.bots).forEach((b, i) => makeRider({ ...b, home: LANES[i] }, START_S[i]));
  placeRiders();
}

const tmp = {}, tmp2 = {};
function placeRiders() {
  for (const r of riders) r.model.place(course.sample(r.s, tmp), r.lat);
}

// 루프 위 두 지점의 앞(+)/뒤(-) 간격
const wrapGap = (d) => ((((d + L / 2) % L) + L) % L) - L / 2;

// 앞사람 바로 뒤에 붙으면 공기저항이 최대 30%쯤 준다
function draftFor(r) {
  let best = 0;
  for (const o of riders) {
    if (o === r) continue;
    const gap = wrapGap(o.s - r.s), side = Math.abs(o.lat - r.lat);
    if (gap <= 0.3 || gap > 8 || side > 1.3) continue;
    best = Math.max(best, 0.3 * clamp(1 - (gap - 1) / 7, 0, 1) * (1 - (side / 1.3) * 0.5));
  }
  return best;
}

// 앞 15m 안에 누가 있으면 그 뒤로 붙고, 내가 더 빠르면 옆으로 비켜 추월
function steer(r, dt) {
  let target = r.home, ahead = null, best = Infinity;
  for (const o of riders) {
    if (o === r) continue;
    const gap = wrapGap(o.s - r.s);
    if (gap > 0 && gap < 15 && gap < best && Math.abs(o.lat - r.lat) < 2.5) { best = gap; ahead = o; }
  }
  if (ahead) target = best < 2.2 && r.v > ahead.v + 0.2 ? ahead.lat + (ahead.lat > -1 ? -1.2 : 1.2) : ahead.lat;
  r.lat = clamp(r.lat + clamp(target - r.lat, -1, 1) * Math.min(1, dt * 0.9), -3, 3);
}

// 파워 → 속도 (중력·구름저항·공기저항, 드래프트 반영)
const G = 9.81, RHO = 1.2, CDA = 0.33, CRR = 0.0045;
function physics(r, grade, dt) {
  const th = Math.atan(grade), v = r.v, m = r.mass;
  const f = (r.power * (r.boost ?? 1) * 0.976) / Math.max(v, 1.5) - m * G * Math.sin(th) - CRR * m * G * Math.cos(th)
    - 0.5 * RHO * CDA * (1 - r.draft) * v * v;
  r.v = Math.max(0, v + (f / (m + 1.5)) * dt);
  r.s += r.v * dt * boost();
}

function botPower(r, grade, t) {
  const climb = clamp(grade / 0.06, -1, 1);
  let p = settings.ftp * r.factor;
  p *= climb > 0 ? 1 + climb * (r.climber ? 0.35 : 0.15) : 1 + climb * 0.55;
  p *= 1 + 0.06 * Math.sin(t * 0.21 + r.phase) + 0.04 * Math.sin(t * 0.73 + r.phase * 2);
  return Math.max(0, p) * Math.min(1, t / 5);
}

// ---- 내 파워 읽기 ----
// 저가 콘솔은 파워를 늘 0으로 보내거나 속도만 보내기도 해서, 파워 → 케이던스 → 속도 순서로 쓴다.
let kbPower = 0;
let powerFrom = 'power'; // power | cadence | speed | none
const bikeNow = { power: null, cadence: null, speed: null };

function readPlayer(now) {
  if (mode === 'keyboard') {
    powerFrom = 'power';
    player.power = kbPower;
    player.cadence = kbPower > 0 ? clamp(68 + kbPower / 10, 68, 105) : 0;
    player.hr = hrNow(now);
    return true;
  }
  const st = conn?.state ?? {}, fs = conn?.fieldSource ?? {};
  const fresh = (k) => st[k] != null && now - (fs[k]?.at ?? 0) < 3000;
  bikeNow.power = fresh('power') ? Math.max(0, st.power) : null;
  bikeNow.cadence = fresh('cadence') ? st.cadence : null;
  bikeNow.speed = fresh('speed') ? st.speed : null;
  player.hr = hrNow(now) ?? (fresh('hr') ? st.hr : null);
  if (bikeNow.power > 0) {
    powerFrom = 'power';
    player.power = bikeNow.power;
  } else if (bikeNow.cadence > 5) {
    powerFrom = 'cadence';
    player.power = bikeNow.cadence * 1.5 * (fresh('resistance') ? resistanceFactor(st.resistance) : 1);
  } else if (bikeNow.speed > 1) {
    // 콘솔 속도를 평지에서 그 속도를 내는 데 드는 파워로 바꾼다
    powerFrom = 'speed';
    const v = bikeNow.speed / 3.6;
    player.power = ((CRR * player.mass * G + 0.5 * RHO * CDA * v * v) * v) / 0.976;
  } else {
    powerFrom = bikeNow.power != null || bikeNow.cadence != null || bikeNow.speed != null ? 'power' : 'none';
    player.power = 0;
  }
  player.cadence = bikeNow.cadence ?? (player.power > 0 ? clamp(60 + player.power / 8, 60, 100) : 0);
  return now - (st.updated ?? 0) < 3000;
}

// 따로 연결한 심박계가 있으면 그걸 먼저 쓴다 (손잡이 센서보다 정확해서)
const hrNow = (now) => (hrConn?.state.hr != null && now - (hrConn.fieldSource.hr?.at ?? 0) < 5000 ? hrConn.state.hr : null);
// 심박 부스트: 심박이 높을수록(열심히 할수록) 파워를 최대 80%까지 더 쳐준다
const hrBoostFactor = (hr) => (settings.hrBoost && hr ? 1 + 0.8 * clamp((hr - 95) / (settings.maxHr - 95), 0, 1) : 1);

// 저항값을 자전거가 알려준 범위 안에서 0~1로 보고 0.6~2.2배로 바꾼다. 범위를 모르면 흔한 32단/100단으로 짐작.
function resistanceFactor(v) {
  const r = conn.info.resistanceRange;
  const range = r && r.max > r.min && v <= r.max * 1.2 ? r : { min: 0, max: v <= 32 ? 32 : 100 };
  return 0.6 + clamp((v - range.min) / (range.max - range.min), 0, 1) * 1.6;
}

const bikeLine = () => ['power', 'cadence', 'speed']
  .map((k) => (bikeNow[k] == null ? `${{ power: '파워', cadence: '케이던스', speed: '속도' }[k]} 없음`
    : k === 'power' ? `${Math.round(bikeNow.power)}W` : k === 'cadence' ? `${Math.round(bikeNow.cadence)}rpm` : `${bikeNow.speed.toFixed(1)}km/h`))
  .join(' · ');

// ---- 언덕 저항 자동 ----
// 1순위는 경사 시뮬레이션(0x11). 자전거가 그 명령을 모르면 저항 단계(0x04)로 바꿔 시도한다.
// 자전거 응답은 전부 기록해서 일시정지 화면에서 볼 수 있다.
const WAYS = { sim: '경사 방식', res8: '저항 단계 방식', res16: '저항 단계 방식(2바이트)' };
const trainer = { on: false, busy: false, known: false, way: 'sim', sent: null, sentAt: 0, noReply: 0, status: '', cls: '', log: [] };

function tlog(text) {
  trainer.log.push(`${state === 'riding' || state === 'paused' ? fmtTime(ride.t) : '메뉴'}  ${text}`);
  if (trainer.log.length > 60) trainer.log.shift();
}
function tstatus(text, cls = '') { trainer.status = text; trainer.cls = cls; }

// 경사(%) → 저항 단계: 평지는 범위의 30%, 8% 언덕이면 최대
function gradeToLevel(g) {
  const r = conn.info.resistanceRange ?? { min: 0, max: 20, step: 1 };
  const step = r.step > 0 ? r.step : 1;
  return Math.round((r.min + (r.max - r.min) * clamp(0.3 + g * 0.09, 0.05, 1)) / step) * step;
}
const sendGrade = (g, way = trainer.way) => (way === 'sim' ? conn.setSimulation(g) : conn.setTargetResistance(gradeToLevel(g), way === 'res16'));
const gradeLabel = (g, way = trainer.way) => (way === 'sim' ? `경사 ${g}%` : `저항 ${gradeToLevel(g)}단`);

// 지금 방식이 거절당했을 때 다음에 시도할 방식 (없으면 null).
// 1바이트 저항 명령은 25.5까지만 표현돼서, 범위가 그보다 큰 자전거는 2바이트부터 시도한다.
function nextWay(way, result) {
  const [first, second] = (conn.info.resistanceRange?.max ?? 0) > 25.5 ? ['res16', 'res8'] : ['res8', 'res16'];
  if (way === 'sim') return result === 2 || result === 3 ? first : null;
  return way === first && result === 3 ? second : null;
}

async function takeControl() {
  const r = await conn.requestControl().catch((e) => ({ ok: false, result: -1, text: `제어 권한 요청 → ${e.message}` }));
  tlog(r.text);
  if (!r.ok && r.result !== 0) return r; // 0(응답 없음)이면 일단 진행해본다
  const s = await conn.start().catch((e) => ({ text: `시작 → ${e.message}` }));
  tlog(s.text);
  return { ok: true, text: r.text };
}

async function trainerStart() {
  if (!conn?.cp) { tstatus('언덕 저항: 이 자전거엔 제어 채널이 없어요', 'bad'); return; }
  if (!settings.autoRes) { tstatus('언덕 저항: 꺼짐 (메뉴에서 켤 수 있어요)'); return; }
  if (trainer.known && !trainer.way) { tstatus('언덕 저항: 저항 테스트에서 지원 안 됨으로 나왔어요', 'bad'); return; }
  Object.assign(trainer, { on: false, busy: true, way: trainer.known ? trainer.way : 'sim', sent: null, sentAt: 0, noReply: 0 });
  tstatus('언덕 저항: 자전거에 제어 요청 중', 'warn');
  const r = await takeControl();
  trainer.busy = false;
  if (!r.ok) {
    tstatus(`언덕 저항: 자전거가 거부 (${r.text})`, 'bad');
    hud.toast('자전거가 저항 제어를 거부했어요. Esc를 누르면 자세한 기록이 보여요', 'bad');
    return;
  }
  trainer.on = true;
  tstatus('언덕 저항: 켜짐', 'ok');
  hud.toast('언덕 저항 자동 켜짐: 오르막에서 페달이 무거워져야 해요');
}

function trainerUpdate(grade, now) {
  if (!trainer.on || trainer.busy || now - trainer.sentAt < 1000) return;
  const g = Math.round(grade * settings.difficulty * 10) / 10; // 경사 % × 강도
  if (trainer.sent !== null && Math.abs(g - trainer.sent) < 0.3 && now - trainer.sentAt < 5000) return;
  trainer.busy = true;
  trainer.sentAt = now;
  const label = gradeLabel(g);
  sendGrade(g).then(async (r) => {
    if (r.ok) {
      if (trainer.sent === null || Math.abs(g - trainer.sent) >= 1) tlog(`${label} 보냄 → 성공`);
      Object.assign(trainer, { sent: g, noReply: 0 });
      tstatus(`언덕 저항: ${label} 적용`, 'ok');
      return;
    }
    tlog(`${label} 보냄 → ${r.text}`);
    const next = nextWay(trainer.way, r.result);
    if (r.result === 0) {
      if (++trainer.noReply >= 3) tstatus('언덕 저항: 자전거가 명령에 대답을 안 해요', 'bad');
    } else if (r.result === 5) {
      await takeControl(); // 제어 권한이 풀렸으면 다시 받는다
    } else if (next) {
      Object.assign(trainer, { way: next, sent: null, sentAt: 0 });
      tlog(`→ ${WAYS[next]}으로 바꿔서 다시 시도`);
    } else {
      trainer.on = false;
      tstatus('언덕 저항: 이 자전거는 앱에서 저항을 못 바꿔요', 'bad');
      hud.toast('이 자전거는 앱에서 저항을 못 바꿔요. 손잡이나 버튼으로 직접 조절해주세요', 'bad');
    }
  }).finally(() => { trainer.busy = false; });
}

function trainerStop() {
  if (trainer.on) sendGrade(0).catch(() => {});
  trainer.on = false;
}
addEventListener('beforeunload', trainerStop);

// 메뉴의 10초 저항 테스트: 평지 → 12% 오르막 → 평지. 자전거 응답과 자전거가 알려주는 저항값을 같이 보여준다.
async function resistanceTest() {
  const btn = $('#m-restest'), out = $('#m-res-out');
  const lines = [];
  const say = (text, cls = '') => {
    lines.push([text, cls]);
    out.replaceChildren(...lines.map(([t, c]) => { const d = document.createElement('div'); d.textContent = t; d.className = c; return d; }));
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const resNow = () => (Date.now() - (conn.fieldSource.resistance?.at ?? 0) < 3000 ? conn.state.resistance : null);
  btn.disabled = true;
  say('페달을 일정하게 계속 밟아주세요. 10초쯤 걸려요 (자전거가 대답을 안 하면 25초).');
  const c = await takeControl();
  say(c.text, c.ok ? '' : 'bad');
  if (!c.ok) {
    say('→ 자전거가 제어 권한을 안 줘요. 앱에서 저항을 바꿀 수 없는 모델이에요.', 'bad');
    Object.assign(trainer, { known: true, way: null });
    btn.disabled = false;
    return;
  }
  let way = 'sim', low;
  while (way) {
    low = await sendGrade(0, way);
    say(`${gradeLabel(0, way)} 보냄 → ${low.text.split(' → ')[1]}`, low.ok ? '' : 'warn');
    if (low.ok || low.result === 0) break;
    way = nextWay(way, low.result);
  }
  if (!way) {
    say('→ 경사 방식도 저항 단계 방식도 지원 안 해요. 저항은 손잡이나 콘솔 버튼으로 직접 바꿔야 해요.', 'bad');
    Object.assign(trainer, { known: true, way: null });
    btn.disabled = false;
    return;
  }
  await wait(3000);
  const r0 = resNow();
  const high = await sendGrade(12, way);
  say(`${gradeLabel(12, way)} 보냄 → ${high.text.split(' → ')[1]}. 지금 페달이 무거워지는지 느껴보세요 (6초)`, high.ok ? 'hot' : 'warn');
  await wait(6000);
  const r1 = resNow();
  await sendGrade(0, way);
  Object.assign(trainer, { known: true, way });
  const fmt = (v) => (v == null ? '?' : Math.round(v));
  if (low.result === 0 && high.result === 0) say('→ 자전거가 명령에 아무 대답도 안 했어요. 명령을 무시하는 모델일 가능성이 커요.', 'bad');
  else if (r0 == null || r1 == null) say('→ 자전거가 저항값을 안 알려줘서 숫자로는 확인이 안 돼요. 방금 페달이 무거워졌는지가 답이에요.', 'warn');
  else if (r1 > r0) say(`→ 자전거가 저항값을 ${fmt(r0)} → ${fmt(r1)}로 올렸어요. 페달이 무거워졌으면 정상이에요!`, 'ok');
  else say(`→ 자전거는 "성공"이라고 답했는데 저항값은 ${fmt(r0)} 그대로예요. 명령을 받기만 하고 실제 저항은 안 바꾸는 콘솔 같아요.`, 'bad');
  say('테스트 끝. 저항은 평지로 되돌렸어요.');
  btn.disabled = false;
}

// ---- 라이드 ----
let ride = null;
let dispPower = 0;
let hudTimer = 0;
let lastSignal = true;

function startRide() {
  readSettings();
  setupRiders();
  ride = {
    t: 0, elev: 0, lastY: course.sample(0).y, energy: 0, maxP: 0, lap: 0, lapStart: 0, laps: [], segStart: null, segs: [], best: {},
    ahead: null, swishAt: 0, hrSum: 0, hrN: 0, hrMax: 0, zoneSec: 0,
  };
  const session = coach.plan ? sessionFor(coach.plan) : null;
  workout = settings.followPlan && session && session.type !== 'rest'
    ? { session, steps: stepsFor(session, settings.maxHr), idx: -1, done: false } : null;
  if (workout) workout.total = workout.steps.reduce((n, s) => n + s.sec, 0);
  sound.start(); // 출발 버튼 클릭 직후라 브라우저가 소리를 허락한다
  sound.muted = !settings.sound;
  kbPower = 0;
  dispPower = 0;
  show('riding');
  hud.root.classList.remove('clean'); // 새로 출발하면 화면 정보는 다시 보이게
  if (videoMode()) videoStart();
  if (mode === 'bike') trainerStart();
  hud.toast(mode === 'keyboard' ? '↑ 키로 파워를 올려서 출발!' : '페달을 밟아서 출발!');
}

// ---- 오늘의 운동 (단계별 안내) ----
let coach = { plan: null, rides: [], body: [], offline: true };
let workout = null;

function workoutStep() {
  let t = ride.t;
  for (let i = 0; i < workout.steps.length; i++) {
    const st = workout.steps[i];
    if (t < st.sec) return { idx: i, step: st, left: st.sec - t };
    t -= st.sec;
  }
  return { idx: workout.steps.length, step: null, left: 0 };
}

function updateWorkout(dt) {
  const cur = workoutStep();
  if (cur.step && player.hr >= cur.step.hr[0] && player.hr <= cur.step.hr[1]) ride.zoneSec += dt;
  if (cur.idx === workout.idx) return;
  workout.idx = cur.idx;
  if (cur.step) {
    const hard = cur.step.hr[0] >= settings.maxHr * 0.75;
    sound.beep(hard);
    hud.toast(`${cur.step.label} ${fmtTime(cur.step.sec)} · 목표 심박 ${cur.step.hr[0]}~${cur.step.hr[1]}`, hard ? 'bad' : '');
  } else if (!workout.done) {
    workout.done = true;
    sound.chime();
    hud.toast('오늘 운동 완료! 더 타도 되고 Esc로 끝내도 돼요', 'good');
  }
}

function workoutInfo() {
  if (!workout) return null;
  const cur = workoutStep();
  const progress = Math.min(1, ride.t / workout.total);
  if (!cur.step) return { done: true, title: workout.session.title, progress };
  const next = workout.steps[cur.idx + 1];
  const hr = player.hr && Math.round(player.hr);
  const [lo, hi] = cur.step.hr;
  return {
    title: `${workout.session.title} · ${cur.idx + 1}/${workout.steps.length}`,
    label: cur.step.label, left: cur.left, target: `목표 심박 ${lo}~${hi}`,
    hrState: !hr ? '심박이 없어서 느낌으로 맞춰요' : hr < lo ? `지금 ${hr} · 조금 더 세게 ↑` : hr > hi ? `지금 ${hr} · 조금 살살 ↓` : `지금 ${hr} · 딱 좋아요 ✓`,
    hrOk: hr && hr >= lo && hr <= hi, cue: cur.step.cue,
    next: next ? `다음: ${next.label} ${fmtTime(next.sec)}` : '다음: 끝!', progress,
  };
}

const crossed = (from, to, mark) => Math.floor((to - mark) / L) > Math.floor((from - mark) / L);

function simulate(dt, now) {
  const signal = readPlayer(now);
  if (mode === 'bike' && signal !== lastSignal && ride.t > 3) {
    hud.toast(signal ? '자전거 신호 다시 들어옴' : '자전거 신호가 안 들어와요. 페달을 밟아보세요', signal ? 'good' : 'bad');
  }
  lastSignal = signal;
  player.boost = hrBoostFactor(player.hr);
  ride.t += dt;
  if (player.hr) { ride.hrSum += player.hr * dt; ride.hrN += dt; ride.hrMax = Math.max(ride.hrMax, player.hr); }
  if (workout) updateWorkout(dt);
  const prevS = player.s;
  for (const r of riders) {
    const p = course.sample(r.s, tmp);
    if (!r.me) {
      r.power += (botPower(r, p.grade, ride.t) - r.power) * Math.min(1, dt * 1.5);
      r.cadence = r.power > 15 ? clamp(90 + (r.factor - 0.8) * 15 - Math.max(0, p.grade) * 250, 62, 100) : 0;
    }
    r.draft = draftFor(r);
    steer(r, dt);
    physics(r, videoMode() ? 0 : p.grade, dt);
  }

  // 봇을 추월하거나 추월당하면 '휙' (너무 자주 울리지 않게 0.6초 간격)
  const ahead = riders.reduce((n, r) => n + (!r.me && r.s > player.s ? 1 : 0), 0);
  if (ride.ahead != null && ahead !== ride.ahead && ride.t - ride.swishAt > 0.6) {
    sound.swish(ahead < ride.ahead ? 0.55 : 0.3);
    ride.swishAt = ride.t;
  }
  ride.ahead = ahead;

  ride.energy += player.power * dt;
  ride.maxP = Math.max(ride.maxP, player.power);
  const here = course.sample(player.s, tmp2);
  if (here.y > ride.lastY) ride.elev += here.y - ride.lastY;
  ride.lastY = here.y;

  if (videoMode()) { trainerUpdate(0, now); return; } // 영상 모드엔 바퀴·오르막 기록이 없다
  const lap = Math.floor(player.s / L);
  if (lap > ride.lap) {
    const lt = ride.t - ride.lapStart;
    ride.laps.push(lt);
    ride.lap = lap;
    ride.lapStart = ride.t;
    const best = rec().bestLap == null || lt < rec().bestLap;
    if (best) { rec().bestLap = lt; ride.best.lap = true; saveRecords(); sound.chime(); }
    hud.toast(`${lap}바퀴 완주! ${fmtTime(lt)}${best ? ' · 최고 기록!' : ''}`, best ? 'good' : '');
  }
  const seg = course.segment;
  if (crossed(prevS, player.s, seg.start)) { ride.segStart = ride.t; hud.toast(`${course.arches[0]}! ${(seg.length / 1000).toFixed(1)}km`); }
  if (crossed(prevS, player.s, seg.end) && ride.segStart != null) {
    const st = ride.t - ride.segStart;
    ride.segStart = null;
    ride.segs.push(st);
    const best = rec().bestSeg == null || st < rec().bestSeg;
    if (best) { rec().bestSeg = st; ride.best.seg = true; saveRecords(); sound.chime(); }
    hud.toast(`${course.arches[1]} 도착! 오르막 ${fmtTime(st)}${best ? ' · 최고 기록!' : ''}`, best ? 'good' : '');
  }
  trainerUpdate(here.grade, now);
}

function hudData() {
  const here = course.sample(player.s, tmp2);
  const sorted = [...riders].sort((a, b) => b.s - a.s);
  const mi = sorted.indexOf(player);
  const from = clamp(mi - 3, 0, Math.max(0, sorted.length - 7));
  const seg = course.segment;
  const pos = ((player.s % L) + L) % L;
  let segInfo = null;
  if (ride.segStart != null) {
    const done = clamp((pos - seg.start) / seg.length, 0, 1);
    const best = rec().bestSeg != null ? ` · 최고 ${fmtTime(rec().bestSeg)}` : '';
    segInfo = { text: `오르막 · 남은 ${((seg.length * (1 - done)) / 1000).toFixed(2)}km · ${fmtTime(ride.t - ride.segStart)}${best}`, progress: done };
  } else {
    const until = ((seg.start - pos) % L + L) % L;
    if (until < 400) segInfo = { text: `오르막까지 ${Math.round(until)}m · ${(seg.length / 1000).toFixed(1)}km, 평균 ${((seg.rise / seg.length) * 100).toFixed(1)}%` };
  }
  const chips = [];
  if (mode === 'keyboard') chips.push([`키보드 모드 · ↑↓ 파워 (${kbPower}W)`, 'hot']);
  else chips.push(lastSignal ? [`자전거 신호: ${bikeLine()}`, 'ok'] : ['자전거 신호 없음 (3초 넘게 안 들어옴)', 'bad']);
  if (powerFrom === 'cadence') chips.push(['파워는 케이던스로 추정', 'warn']);
  if (powerFrom === 'speed') chips.push(['파워는 콘솔 속도로 추정', 'warn']);
  if (player.draft > 0.05) chips.push([`드래프팅 · 공기저항 −${Math.round(player.draft * 100)}%`, 'hot']);
  if (settings.hrBoost) {
    chips.push(player.hr
      ? [`심박 부스트 +${Math.round((player.boost - 1) * 100)}%`, player.boost > 1.05 ? 'hot' : '']
      : ['심박 없음 · 부스트 꺼짐', 'warn']);
  }
  if (sound.muted) chips.push(['소리 꺼짐 (M)']);
  if (videoMode()) chips.push(videoChip());
  if (mode === 'bike' && trainer.status) chips.push([trainer.status, trainer.cls]);
  if (mode === 'bike' && Date.now() - (conn.fieldSource.resistance?.at ?? 0) < 3000) chips.push([`자전거가 알려준 저항값 ${Math.round(conn.state.resistance)}`]);
  chips.push([`C 시점: ${VIEWS[view].name} · H 화면정보 · F 전체화면 · M 소리 · Esc`]);
  return {
    time: ride.t, dist: player.s, elev: ride.elev, lap: ride.lap + 1, lapTime: ride.t - ride.lapStart,
    power: dispPower, ftp: settings.ftp, speed: kmh(player), cadence: player.cadence, hr: player.hr, grade: here.grade,
    riders: sorted.slice(from, from + 7).map((r) => ({ name: r.name, color: r.color, power: r.power, gap: r.s - player.s, me: r.me })),
    seg: segInfo, chips, markers: riders.map((r) => ({ s: r.s, color: r.color, me: r.me })), work: workoutInfo(),
  };
}

function endRide() {
  trainerStop();
  const t = ride.t, dist = player.s;
  const sum = {
    date: new Date().toISOString(), mode, time: t, dist, avgSpeed: t ? (dist / t) * 3.6 : 0, avgPower: t ? ride.energy / t : 0,
    maxPower: ride.maxP, kcal: ride.energy / 1000, elev: ride.elev, laps: ride.laps.length,
    bestLap: ride.laps.length ? Math.min(...ride.laps) : null, bestSeg: ride.segs.length ? Math.min(...ride.segs) : null,
  };
  if (t > 30) { history = [sum, ...history].slice(0, 50); store.set('ride.history', history); }
  const cells = [
    ['시간', fmtTime(t)], ['거리', `${(dist / 1000).toFixed(2)} km`], ['평균 속도', `${sum.avgSpeed.toFixed(1)} km/h`],
    ['평균 파워', `${Math.round(sum.avgPower)} W`], ['최대 파워', `${Math.round(sum.maxPower)} W`], ['칼로리', `${Math.round(sum.kcal)} kcal`],
    ['상승 고도', `${Math.round(sum.elev)} m`], ['바퀴', `${sum.laps}`], ['오르막', sum.bestSeg ? fmtTime(sum.bestSeg) : '–'],
  ];
  $('#sum-grid').replaceChildren(...cells.map(([k, v]) => {
    const d = document.createElement('div');
    d.innerHTML = '<span class="k"></span><b></b>';
    d.children[0].textContent = k;
    d.children[1].textContent = v;
    return d;
  }));
  const notes = [];
  if (ride.best.lap) notes.push(`한 바퀴 최고 기록 ${fmtTime(rec().bestLap)}`);
  if (ride.best.seg) notes.push(`오르막 최고 기록 ${fmtTime(rec().bestSeg)}`);
  $('#sum-best').className = notes.length ? 'small best' : 'small muted';
  $('#sum-best').textContent = notes.length ? `새 기록! ${notes.join(' · ')}` : t <= 30 ? '30초 미만 라이드는 기록에 남기지 않아요.' : '';

  // 다이어트 기록 (Claude가 보는 data/rides.json). 실제 거리는 속도 배율을 뺀 값.
  const pct = workout ? Math.round(Math.min(1, t / workout.total) * 100) : null;
  $('#sum-plan').className = workout?.done ? 'small best' : 'small';
  $('#sum-plan').textContent = workout ? (workout.done ? `오늘의 운동 완료! (${workout.session.title})` : `오늘의 운동 ${pct}% 했어요 (${workout.session.title})`) : '';
  const record = {
    date: new Date().toISOString(), day: dayKey(), course: course.id, mode, minutes: +(t / 60).toFixed(1),
    realKm: +(dist / boost() / 1000).toFixed(2), gameKm: +(dist / 1000).toFixed(2), speedBoost: boost(),
    video: videoMode() ? settings.videoUrl || 'file' : undefined,
    avgPower: Math.round(sum.avgPower), maxPower: Math.round(sum.maxPower), powerFrom, kcal: Math.round(sum.kcal),
    avgHr: ride.hrN ? Math.round(ride.hrSum / ride.hrN) : null, maxHr: ride.hrMax ? Math.round(ride.hrMax) : null,
    zoneMin: +(ride.zoneSec / 60).toFixed(1), completedPct: pct,
    session: workout ? { week: workout.session.week, type: workout.session.type, title: workout.session.title, minutes: workout.session.minutes } : null,
    laps: ride.laps.length, bestLap: sum.bestLap && Math.round(sum.bestLap), climb: sum.bestSeg && Math.round(sum.bestSeg),
  };
  if (t >= 60) {
    coach.rides.push(record);
    $('#sum-save').textContent = '기록 저장 중...';
    saveRecord('ride', record).then((r) => {
      $('#sum-save').textContent = r === 'saved'
        ? '기록 저장됨 → bike/data/rides.json (Claude한테 "기록 봐줘" 하면 확인해요)'
        : '브라우저에 임시 저장했어요. 서버를 새로 켜면 자동으로 파일로 옮겨져요.';
      renderCoach();
    });
  } else $('#sum-save').textContent = '1분 미만은 운동 기록에 안 남겨요.';
  show('summary');
}

// ---- 카메라 ----
const VIEWS = [
  { name: '뒤에서', back: 5.5, up: 2.1, side: 0, look: 6, lookUp: 1.1 },
  // 1인칭: 내 자전거는 안 보이고 눈높이에서 도로만 (따라오는 지연이 없게 바로 붙는다)
  { name: '1인칭', back: -0.3, up: 1.55, side: 0, look: 16, lookUp: 1.25, first: true },
  { name: '멀리서', back: 15, up: 6.5, side: 0, look: 10, lookUp: 0.4 },
  { name: '옆에서', back: 1, up: 1.4, side: 4.8, look: 0, lookUp: 0.9 },
  { name: '앞에서', back: -6, up: 1.7, side: 0.6, look: 0, lookUp: 1.1 },
];
let view = Math.min(settings.view ?? 0, VIEWS.length - 1);
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), want = new THREE.Vector3(), wantLook = new THREE.Vector3();
const focus = new THREE.Vector3();
let orbit = 0;
let camReady = false;
let debugCam = null; // 개발용 고정 카메라 (ride.html#debug 의 peek)

function updateCamera(dt) {
  let k = 1 - Math.exp(-dt * 6);
  let fov = 60;
  if (state === 'menu' || state === 'loading') {
    orbit += dt * 0.07;
    const c = course.sample(0, tmp);
    want.set(c.x + Math.cos(orbit) * 16, c.y + 4.5, c.z + Math.sin(orbit) * 16);
    wantLook.set(c.x, c.y + 1.4, c.z);
    focus.set(c.x, c.y, c.z);
  } else {
    const v = VIEWS[view];
    const c = course.sample(player.s - v.back, tmp);
    want.set(c.x - c.tz * (player.lat + v.side), c.y + v.up, c.z + c.tx * (player.lat + v.side));
    const t = course.sample(player.s + v.look, tmp2);
    wantLook.set(t.x - t.tz * player.lat, t.y + v.lookUp, t.z + t.tx * player.lat);
    focus.copy(player.model.root.position);
    if (state === 'riding') fov += clamp(kmh(player) * 0.25, 0, 20); // 빠를수록 화각을 넓혀 속도감
    if (v.first) {
      want.y += Math.sin(player.model.crank * 2) * 0.012; // 페달 밟을 때 살짝 흔들리는 머리
      k = 1;
    }
  }
  if (player) player.model.root.visible = !(VIEWS[view].first && (state === 'riding' || state === 'paused'));
  if (Math.abs(camera.fov - fov) > 0.05) { camera.fov += (fov - camera.fov) * Math.min(1, k); camera.updateProjectionMatrix(); }
  if (debugCam?.target) {
    const t = debugCam.target, h = t.rotation.y, [f, s, u] = debugCam.off;
    want.set(t.position.x + Math.sin(h) * f + Math.cos(h) * s, t.position.y + u, t.position.z + Math.cos(h) * f - Math.sin(h) * s);
    wantLook.set(t.position.x, t.position.y + (debugCam.lookY ?? 0.9), t.position.z);
    k = 1;
  } else if (debugCam) { want.copy(debugCam.pos); wantLook.copy(debugCam.look); k = 1; }
  if (!camReady) { k = 1; camReady = true; }
  camPos.lerp(want, k);
  camLook.lerp(wantLook, k);
  camera.position.copy(camPos);
  // 35km/h 넘으면 카메라가 살짝 떨린다
  if (state === 'riding') {
    const amp = clamp((kmh(player) - 35) / 50, 0, 1) * 0.05, t = performance.now() / 1000;
    camera.position.y += Math.sin(t * 31) * amp + Math.sin(t * 17.3) * amp * 0.6;
    camera.position.x += Math.sin(t * 23.7) * amp * 0.5;
  }
  camera.lookAt(camLook);
}

// ---- 속도선: 빠를수록 화면 가장자리에서 바깥으로 흰 줄이 흐른다 ----
const fx = $('#fx'), fxc = fx.getContext('2d');
const streaks = Array.from({ length: 80 }, () => ({ a: Math.random() * Math.PI * 2, r: 0.3 + Math.random() * 0.8, len: 0.04 + Math.random() * 0.1, sp: 0.5 + Math.random() * 0.9 }));
let fxOn = false;
function drawSpeedLines(speed, dt) {
  const k = state === 'riding' ? clamp((speed - 28) / 40, 0, 1) : 0;
  if (!k) { if (fxOn) { fxc.clearRect(0, 0, fx.width, fx.height); fxOn = false; } return; }
  fxOn = true;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
  if (fx.width !== w || fx.height !== h) { fx.width = w; fx.height = h; }
  fxc.clearRect(0, 0, w, h);
  const cx = w / 2, cy = h * 0.45, R = Math.hypot(w, h) / 2;
  fxc.lineWidth = 1.6 * dpr;
  fxc.strokeStyle = `rgba(255,255,255,${0.32 * k})`;
  fxc.beginPath();
  for (const s of streaks) {
    s.r += s.sp * dt * (0.6 + speed / 30);
    if (s.r > 1.15) { s.r = 0.32 + Math.random() * 0.15; s.a = Math.random() * Math.PI * 2; }
    const r1 = s.r * R, r2 = (s.r + s.len * (0.5 + k)) * R;
    fxc.moveTo(cx + Math.cos(s.a) * r1, cy + Math.sin(s.a) * r1);
    fxc.lineTo(cx + Math.cos(s.a) * r2, cy + Math.sin(s.a) * r2);
  }
  fxc.stroke();
}

// ---- 실제 영상 모드 (유튜브 또는 내 영상 파일) ----
const video = {
  kind: null, yt: null, ytId: null, el: $('#v-el'), fileUrl: null, ready: false, rate: 1, acc: 0,
  error: null, loadAt: 0, stuckSince: 0, started: false, soundTried: false, soundBlocked: false,
};
const YT_ERRORS = { 2: '유튜브 주소가 잘못됐어요', 5: '이 영상은 재생할 수 없어요', 100: '없거나 비공개인 영상이에요', 101: '이 영상은 다른 사이트에서 재생이 막혀 있어요. 다른 영상을 골라주세요', 150: '이 영상은 다른 사이트에서 재생이 막혀 있어요. 다른 영상을 골라주세요' };

function parseYouTube(url) {
  const m = /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/.exec(url ?? '');
  const t = /[?&](?:t|start)=(\d+)/.exec(url ?? '');
  return m ? { id: m[1], start: t ? +t[1] : 0 } : null;
}

function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve();
  return new Promise((resolve, reject) => {
    window.onYouTubeIframeAPIReady = resolve;
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => reject(new Error('유튜브에 연결 못 했어요. 인터넷을 확인해주세요'));
    document.head.append(s);
  });
}

// 영상 위에 상태 글자(불러오는 중·막힘·오류)와, 자동 재생이 막혔을 때 누르는 재생 버튼
function videoMsg(text) {
  const m = $('#v-msg');
  m.hidden = !text;
  if (text) m.textContent = text;
}
function videoPlayButton(on) { $('#v-play').hidden = !on; }

async function videoStart() {
  $('#video-layer').hidden = false;
  $('#view').style.visibility = 'hidden';
  Object.assign(video, { acc: 1, error: null, loadAt: performance.now(), stuckSince: 0, started: false, soundTried: false, soundBlocked: false });
  videoMsg('영상 불러오는 중...');
  if (video.fileUrl) {
    video.kind = 'file';
    $('#yt').hidden = true;
    video.el.hidden = false;
    if (video.el.src !== video.fileUrl) video.el.src = video.fileUrl;
    video.ready = true;
    return;
  }
  const yt = parseYouTube(settings.videoUrl);
  if (!yt) { video.error = '유튜브 주소가 없어요. 메뉴에서 영상을 골라주세요'; return; }
  video.kind = 'yt';
  video.el.hidden = true;
  $('#yt').hidden = false;
  if (video.yt && video.ytId === yt.id) { video.ready = true; video.started = true; return; } // 같은 영상이면 보던 곳부터
  try { await loadYouTubeApi(); } catch (e) { video.error = e.message; return; }
  video.yt?.destroy();
  video.ready = false;
  video.ytId = yt.id;
  video.rate = 1;
  // 처음엔 꼭 음소거로 시작한다: 크롬은 소리 있는 자동 재생을 막지만 음소거 자동 재생은 허락한다
  video.yt = new window.YT.Player('yt', {
    videoId: yt.id,
    playerVars: { autoplay: 1, mute: 1, controls: 0, rel: 0, playsinline: 1, start: yt.start, modestbranding: 1, iv_load_policy: 3, disablekb: 1, fs: 0, origin: location.origin },
    events: {
      onReady: (e) => { video.ready = true; e.target.mute(); },
      onError: (e) => { video.error = `${YT_ERRORS[e.data] ?? '유튜브에서 재생을 못 해요'} (오류 ${e.data})`; },
      onStateChange: (e) => { if (e.data === 0) e.target.seekTo(0); }, // 끝나면 처음부터
    },
  });
}

// 재생이 실제로 시작된 다음에 소리를 켠다. 소리를 켜자 멈춰버리면(크롬 정책) 다시 음소거로 돌리고 클릭하면 켜지게.
function videoTrySound() {
  if (!settings.videoSound || sound.muted || video.soundTried) return;
  video.soundTried = true;
  if (video.kind === 'file') {
    video.el.muted = false;
    setTimeout(() => { if (video.el.paused && kmh(player) > 3) { video.el.muted = true; video.el.play().catch(() => {}); video.soundBlocked = true; } }, 1200);
    return;
  }
  const p = video.yt;
  p.unMute();
  p.setVolume(70);
  setTimeout(() => {
    if (p.getPlayerState?.() !== 1 && kmh(player) > 3) {
      p.mute();
      p.playVideo();
      video.soundBlocked = true;
      hud.toast('소리 없이 재생해요. 화면을 한 번 클릭하면 소리가 켜져요');
    }
  }, 1200);
}
function videoUnblock() {
  if (video.kind === 'file') {
    if (settings.videoSound && !sound.muted) video.el.muted = false;
    video.el.play().catch(() => {});
  } else if (video.yt?.playVideo) {
    if (settings.videoSound && !sound.muted) { video.yt.unMute(); video.yt.setVolume(70); }
    video.yt.playVideo();
  }
  video.soundBlocked = false;
  video.stuckSince = 0;
  videoPlayButton(false);
}
$('#v-play').onclick = videoUnblock;
// 화면 아무 데나 클릭: 막혀 있던 소리를 켠다 (클릭은 브라우저가 소리를 허락하는 신호)
addEventListener('pointerdown', () => {
  if (state !== 'riding' || !videoMode()) return;
  const wantSound = settings.videoSound && !sound.muted && (video.kind === 'file' ? video.el.muted : video.yt?.isMuted?.());
  if (video.soundBlocked || wantSound) videoUnblock();
});

// 0.4초마다 내 속도 ÷ 영상 속 속도로 재생 속도를 맞춘다. 거의 멈추면 영상도 멈춤.
function videoUpdate(dt) {
  video.acc += dt;
  if (video.acc < 0.4) return;
  video.acc = 0;
  if (video.error) { videoMsg(video.error); return; }
  if (!video.ready) {
    videoMsg(performance.now() - video.loadAt > 10000
      ? '영상이 안 불러와져요. 인터넷 연결이나 광고 차단 확장 프로그램을 확인해주세요'
      : '영상 불러오는 중...');
    return;
  }
  const speed = kmh(player);
  const moving = speed > 3;
  const file = video.kind === 'file', el = video.el, p = video.yt;
  if (!file && !p?.getPlayerState) return;
  const st = file ? null : p.getPlayerState();
  const playing = file ? !el.paused : st === 1 || st === 3;
  if (!moving) {
    if (file && !el.paused) el.pause();
    if (!file && st === 1) p.pauseVideo();
    video.stuckSince = 0;
    videoPlayButton(false);
    videoMsg(video.started ? '' : '페달을 밟으면 영상이 움직여요');
    return;
  }
  if (file) el.playbackRate = clamp(speed / settings.videoKmh, 0.1, 4);
  else {
    const rate = Math.round(clamp(speed / settings.videoKmh, 0.25, 2) * 4) / 4; // 유튜브는 0.25 단위만
    if (rate !== video.rate) { p.setPlaybackRate(rate); video.rate = rate; }
  }
  if (playing) {
    video.started = true;
    video.stuckSince = 0;
    videoPlayButton(false);
    videoMsg('');
    videoTrySound();
    return;
  }
  // 밟고 있는데 3초 넘게 안 움직이면 자동 재생이 막힌 것: 음소거로 다시 시도 + 클릭 버튼
  if (file) { el.muted = true; el.play().catch(() => {}); } else { p.mute(); p.playVideo(); }
  if (!video.stuckSince) video.stuckSince = performance.now();
  else if (performance.now() - video.stuckSince > 3000) {
    videoPlayButton(true);
    videoMsg('브라우저가 자동 재생을 막았어요. 가운데 버튼을 눌러주세요');
  }
}

// 화면 아래 칩: 영상이 지금 어떤 상태인지 (안 나올 때 원인을 바로 알 수 있게)
const YT_STATES = { '-1': '시작 전', 0: '끝', 1: '재생 중', 2: '멈춤', 3: '불러오는 중', 5: '준비됨' };
function videoChip() {
  if (video.error) return [`영상: 오류 · ${video.error}`, 'bad'];
  if (!video.ready) return ['영상: 불러오는 중', 'warn'];
  if (video.kind === 'file') return [`영상 파일: ${video.el.paused ? '멈춤' : `재생 중 ${video.el.playbackRate.toFixed(2)}배`}${video.el.muted ? ' · 소리 꺼짐' : ''}`, video.el.paused ? 'warn' : 'ok'];
  const st = video.yt?.getPlayerState?.();
  const muted = video.yt?.isMuted?.();
  const mutedText = !muted ? '' : settings.videoSound && !sound.muted ? ' · 소리 꺼짐(화면 클릭하면 켜짐)' : ' · 소리 꺼짐';
  return [`영상: ${YT_STATES[st] ?? `상태 ${st}`}${st === 1 ? ` ${video.rate}배` : ''}${mutedText}`, st === 1 ? 'ok' : 'warn'];
}

function videoPause() {
  if (video.kind === 'file') video.el.pause();
  else if (video.yt?.getPlayerState?.() === 1) video.yt.pauseVideo();
}
function videoStop() {
  videoPause();
  $('#video-layer').hidden = true;
  $('#view').style.visibility = '';
  videoMsg('');
  videoPlayButton(false);
}

// ---- 루프 ----
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.25, (now - last) / 1000); // 느린 PC에서도 실제 시간대로, 탭 전환 뒤엔 크게 안 튀게
  last = now;
  if (!course) return;
  if (state === 'riding') {
    const steps = Math.ceil(dt / 0.034);
    for (let i = 0; i < steps; i++) simulate(dt / steps, Date.now());
    dispPower += (player.power - dispPower) * Math.min(1, dt * 2.5);
    hudTimer += dt;
    if (hudTimer > 0.1) { hudTimer = 0; hud.update(hudData()); }
  }
  const speed = state === 'riding' ? kmh(player) : 0;
  sound.update(speed, dt);
  drawSpeedLines(speed, dt);
  for (const r of riders) {
    r.model.update(dt, state === 'riding' ? kmh(r) / 3.6 : 0, state === 'riding' ? r.cadence : 0);
    // 카메라 바로 앞을 가리는 봇과 너무 가까운 이름표는 숨긴다
    const d2 = r.model.root.position.distanceToSquared(camera.position);
    if (r.model.tag) r.model.tag.visible = d2 > 8 * 8 && d2 < 140 * 140;
    if (!r.me) r.model.root.visible = d2 > 2.5 * 2.5;
  }
  placeRiders();
  updateCamera(dt);
  if (state === 'riding' && videoMode()) videoUpdate(dt);
  if (!(videoMode() && (state === 'riding' || state === 'paused'))) { // 영상이 보일 땐 3D를 안 그린다
    world.update(focus, camera, dt);
    renderer.render(scene, camera);
  }
}
requestAnimationFrame(frame);

// ---- 화면 전환 ----
function show(next) {
  state = next;
  $('#menu').hidden = next !== 'menu';
  $('#pause').hidden = next !== 'paused';
  $('#summary').hidden = next !== 'summary';
  hud?.show(next === 'riding' || next === 'paused');
  hud?.root.classList.toggle('video', videoMode());
  if (next !== 'riding') videoPause();
  if (next === 'menu' || next === 'summary') videoStop();
  if (next === 'menu') { renderRecords(); setupRiders(); }
  if (next === 'paused') {
    $('#p-trainer').hidden = mode !== 'bike';
    $('#p-log').textContent = [`지금 상태: ${trainer.status || '-'}`, `자전거 신호: ${bikeLine()}`, '', ...trainer.log].join('\n');
  }
}

// ---- 메뉴 ----
const inputs = {
  weight: $('#s-weight'), ftp: $('#s-ftp'), bots: $('#s-bots'), autoRes: $('#s-autores'), difficulty: $('#s-diff'),
  speed: $('#s-speed'), hrBoost: $('#s-hrboost'), maxHr: $('#s-maxhr'), sound: $('#s-sound'), course: $('#s-course'), plan: $('#s-plan'),
};
inputs.course.value = settings.course;
inputs.plan.checked = settings.followPlan;
// 시작 시점 (라이딩 중엔 C로 바꾸고, 바꾼 게 다음에도 유지된다)
const viewSel = $('#s-view');
viewSel.replaceChildren(...VIEWS.map((v, i) => new Option(v.first ? `${v.name} (자전거 안 보이고 도로만)` : v.name, i)));
viewSel.value = view;
viewSel.onchange = () => { view = +viewSel.value; settings.view = view; store.set('ride.settings', settings); };
inputs.weight.value = settings.weight;
inputs.ftp.value = settings.ftp;
inputs.bots.value = settings.bots;
inputs.difficulty.value = settings.difficulty;
inputs.autoRes.checked = settings.autoRes;
inputs.speed.value = String(settings.speedBoost);
inputs.hrBoost.checked = settings.hrBoost;
inputs.maxHr.value = settings.maxHr;
inputs.sound.checked = settings.sound;
const syncLabels = () => { $('#s-bots-v').textContent = inputs.bots.value; $('#s-diff-v').textContent = inputs.difficulty.value; };
syncLabels();

function readSettings() {
  settings.weight = clamp(+inputs.weight.value || 70, 30, 160);
  settings.ftp = clamp(+inputs.ftp.value || 150, 50, 500);
  settings.bots = +inputs.bots.value;
  settings.difficulty = +inputs.difficulty.value;
  settings.autoRes = inputs.autoRes.checked;
  settings.speedBoost = +inputs.speed.value || 1.6;
  settings.hrBoost = inputs.hrBoost.checked;
  settings.maxHr = clamp(+inputs.maxHr.value || 185, 120, 220);
  settings.sound = inputs.sound.checked;
  settings.course = inputs.course.value;
  settings.followPlan = inputs.plan.checked;
  store.set('ride.settings', settings);
}
inputs.plan.onchange = readSettings;
inputs.maxHr.addEventListener('change', () => { readSettings(); renderCoach(); }); // 목표 심박 숫자가 최대 심박 기준이라
inputs.course.onchange = () => {
  readSettings();
  $('#m-start').disabled = true;
  $('#m-start').textContent = '코스 만드는 중...';
  setTimeout(() => { loadCourse(settings.course); updateStartButton(); }, 30); // 글자가 먼저 보이게 한 박자 쉬고
};
inputs.bots.oninput = () => { syncLabels(); readSettings(); setupRiders(); };
inputs.difficulty.oninput = syncLabels;
for (const el of [inputs.weight, inputs.ftp, inputs.autoRes, inputs.difficulty, inputs.hrBoost, inputs.maxHr, inputs.sound]) el.onchange = readSettings;
inputs.speed.onchange = () => { readSettings(); renderRecords(); };

$('#m-hr').onclick = async () => {
  const out = $('#m-hr-status');
  if (!BikeConnection.supported) { out.textContent = '이 브라우저는 블루투스를 지원하지 않아요.'; return; }
  hrConn?.dispose();
  hrConn = new BikeConnection();
  hrConn.on('status', (st, text) => { out.textContent = `심박계: ${text}`; });
  try {
    await hrConn.connect({ hr: true });
  } catch (e) {
    hrConn = null;
    out.textContent = e.name === 'NotFoundError'
      ? '심박계 선택을 취소했어요. 가슴 벨트나 "심박 방송"을 켠 워치만 목록에 나와요.'
      : `심박계 연결 실패: ${e.message}`;
  }
};

function updateStartButton() {
  const b = $('#m-start');
  const needVideo = videoMode() && !video.fileUrl && !parseYouTube(settings.videoUrl);
  b.disabled = !course || !mode || needVideo;
  b.textContent = !course ? '코스 만드는 중...' : !mode ? '자전거를 연결하거나 키보드 모드를 고르세요'
    : needVideo ? '유튜브 주소를 넣거나 영상 파일을 열어주세요' : '출발';
  $('#m-keyboard').classList.toggle('selected', mode === 'keyboard');
}

// 실제 영상 설정
$('#v-url').value = settings.videoUrl;
$('#v-kmh').value = settings.videoKmh;
$('#v-sound').checked = settings.videoSound;
$('#v-sound').onchange = () => { settings.videoSound = $('#v-sound').checked; store.set('ride.settings', settings); };
// 하와이 영상 바로 고르기: 주소와 영상 속 속도를 같이 채운다
$('#v-preset').onchange = () => {
  const opt = $('#v-preset').selectedOptions[0];
  if (!opt?.value) return;
  $('#v-url').value = `https://youtu.be/${opt.value}`;
  $('#v-kmh').value = opt.dataset.kmh;
  $('#v-kmh').onchange();
  $('#v-url').oninput();
};
$('#v-url').oninput = () => {
  settings.videoUrl = $('#v-url').value.trim();
  const ok = parseYouTube(settings.videoUrl);
  if (ok) video.fileUrl = null;
  $('#v-status').textContent = !settings.videoUrl ? '' : ok ? '✓ 유튜브 영상 주소 확인' : '유튜브 영상 주소가 아닌 것 같아요';
  store.set('ride.settings', settings);
  updateStartButton();
};
$('#v-file').onchange = () => {
  const f = $('#v-file').files[0];
  if (!f) return;
  if (video.fileUrl) URL.revokeObjectURL(video.fileUrl);
  video.fileUrl = URL.createObjectURL(f);
  $('#v-status').textContent = `✓ 영상 파일: ${f.name} (파일은 매번 다시 열어야 해요)`;
  updateStartButton();
};
$('#v-kmh').onchange = () => {
  settings.videoKmh = clamp(+$('#v-kmh').value || 25, 5, 60);
  store.set('ride.settings', settings);
};

function setStatus(text) { $('#m-status').textContent = text; }

function showCaps() {
  const info = conn.info, f = info.features;
  const ids = new Set(info.services.map((s) => s.id));
  const kind = ids.has('1826') ? 'FTMS' : ids.has('1818') ? '파워미터' : ids.has('1816') ? '케이던스 센서' : '알 수 없는 규격';
  const has = (name) => f?.machine.includes(name);
  const caps = [[kind, 'ok']];
  caps.push(has('파워') || ids.has('1818') ? ['파워 ✓', 'ok'] : ['파워는 추정', 'warn']);
  caps.push(has('케이던스') || ids.has('1816') || ids.has('1818') ? ['케이던스 ✓', 'ok'] : ['케이던스 ?', 'warn']);
  if (has('심박')) caps.push(['심박 ✓', 'ok']);
  const res = !conn.cp ? ['언덕 저항 자동 미지원', 'warn'] : f?.canSimulation ? ['언덕 저항 자동 지원', 'ok'] : ['언덕 저항 자동: 타보면서 확인', 'warn'];
  caps.push(res);
  $('#m-caps').replaceChildren(...caps.map(([t, c]) => {
    const s = document.createElement('span');
    s.className = `chip ${c}`;
    s.textContent = t;
    return s;
  }));
  inputs.autoRes.disabled = !conn.cp;
  $('#m-res').hidden = !conn.cp;
  $('#m-res-out').replaceChildren();
  $('#s-autores-label').textContent = conn.cp ? '오르막에서 페달 자동으로 무겁게' : '이 자전거는 지원 안 함. 손잡이로 조절';
}

$('#m-connect').onclick = async () => {
  if (!BikeConnection.supported) { setStatus('이 브라우저는 블루투스를 지원하지 않아요. 크롬이나 엣지로 열어주세요.'); return; }
  conn?.dispose();
  conn = new BikeConnection();
  conn.on('status', (st, text) => {
    if (state === 'menu') setStatus(text);
    else if (st === 'reconnecting' || st === 'lost') hud?.toast(text, 'bad');
    else if (st === 'connected' && state !== 'menu') hud?.toast('자전거 다시 연결됨', 'good');
  });
  try {
    await conn.connect();
    mode = 'bike';
    Object.assign(trainer, { known: false, way: 'sim', log: [] });
    showCaps();
    // 앱이 '시작' 명령을 보내야 데이터를 내보내는 콘솔도 있다
    const c = conn;
    setTimeout(async () => {
      if (c !== conn || !c.cp || Date.now() - (c.state.updated ?? 0) < 4000) return;
      const r = await takeControl();
      setStatus(`자전거가 4초 동안 신호를 안 보내서 시작 명령을 보냈어요 (${r.ok ? '응답 받음' : r.text})`);
    }, 4000);
  } catch (e) {
    setStatus(e.name === 'NotFoundError'
      ? '선택을 취소했어요. 목록에 자전거가 없으면 페달을 돌려 콘솔을 깨우고 다시 눌러보세요.'
      : `연결 실패: ${e.message}`);
  }
  updateStartButton();
};
$('#m-keyboard').onclick = () => {
  mode = 'keyboard';
  setStatus('키보드 모드: ↑/↓ 키로 파워를 20W씩 조절해요.');
  updateStartButton();
};
$('#m-start').onclick = startRide;
$('#m-restest').onclick = resistanceTest;
$('#p-copy').onclick = () => navigator.clipboard?.writeText($('#p-log').textContent).then(() => { $('#p-copy').textContent = '복사됨!'; setTimeout(() => ($('#p-copy').textContent = '기록 복사'), 1200); });
$('#p-resume').onclick = () => show('riding');
$('#p-end').onclick = endRide;
$('#sum-again').onclick = startRide;
$('#sum-menu').onclick = () => show('menu');

// 메뉴에서 페달 밟으면 숫자가 바로 보이게
setInterval(() => {
  if (state !== 'menu' || !player || !mode) { $('#m-live').textContent = ''; return; }
  const signal = readPlayer(Date.now());
  const hr = player.hr ? ` · 심박 ${Math.round(player.hr)} (부스트 +${Math.round((hrBoostFactor(player.hr) - 1) * 100)}%)` : '';
  if (mode === 'keyboard') { $('#m-live').textContent = hr ? `키보드 모드${hr}` : ''; return; }
  $('#m-live').textContent = !signal
    ? '자전거 신호가 아직 없어요. 페달을 밟아보세요. 콘솔에 START 버튼이 있으면 눌러보세요.'
    : player.power > 0
      ? `자전거 신호: ${bikeLine()} → 게임 파워 ${Math.round(player.power)}W ✓${hr}`
      : `자전거 신호: ${bikeLine()} → 페달을 밟으면 움직여요${hr}`;
}, 300);

// 오른쪽 '오늘의 운동' 패널
function renderCoach() {
  const plan = coach.plan;
  $('#c-save').textContent = coach.offline
    ? '지금 켜진 서버가 예전 버전이라 기록이 브라우저에만 쌓여요. 검은 서버 창을 닫고 "자전거 타기.bat"을 다시 켜면 bike/data 폴더에 저장돼요.'
    : '기록은 bike/data 폴더에 저장돼요. Claude한테 "기록 봐줘"라고 하면 확인하고 계획을 고쳐줘요.';
  if (!plan) {
    $('#c-week').textContent = '계획 파일(bike/data/plan.json)을 못 읽었어요.';
    $('#c-today').replaceChildren();
    return;
  }
  const s = sessionFor(plan);
  const ws = weekSummary(plan, coach.rides);
  $('#c-week').textContent = `${s.theme} · ${s.dayName}요일`;
  const rest = s.type === 'rest';
  const lines = [];
  if (rest) {
    lines.push(['t1', '오늘은 쉬는 날'], ['t2', s.tip ?? '푹 쉬어요. 타고 싶으면 가볍게 20분만']);
  } else {
    const steps = stepsFor(s, settings.maxHr);
    const lo = Math.min(...steps.map((x) => x.hr[0])), hi = Math.max(...steps.map((x) => x.hr[1]));
    const rep = s.steps?.find((x) => x.repeat);
    const detail = rep ? `${rep.steps[0].label} ${fmtTime(rep.steps[0].sec ?? rep.steps[0].min * 60)} × ${rep.repeat}` : '';
    lines.push(['t1', `${s.title} ${s.minutes}분`], ['t2', [`심박 ${lo}~${hi}`, detail, s.tip].filter(Boolean).join(' · ')]);
  }
  if (ws.todayMin >= (rest ? 10 : s.minutes * 0.6)) lines.push(['done', `✓ 오늘 완료 (${Math.round(ws.todayMin)}분)`]);
  else if (ws.todayMin > 0) lines.push(['t2', `오늘 ${Math.round(ws.todayMin)}분 탔어요`]);
  const today = $('#c-today');
  today.className = `today${rest ? ' rest' : ''}`;
  today.replaceChildren(...lines.map(([c, t]) => { const d = document.createElement('div'); d.className = c; d.textContent = t; return d; }));
  const stat = (k, v) => { const d = document.createElement('div'); d.innerHTML = '<span class="k"></span><b></b>'; d.children[0].textContent = k; d.children[1].textContent = v; return d; };
  $('#c-stats').replaceChildren(stat('운동', `${ws.done}/${ws.planned}회`), stat('시간', `${ws.minutes}/${ws.plannedMin}분`), stat('칼로리', `${ws.kcal}`), stat('연속', `${ws.streak}일`));
  const body = [...coach.body].sort((a, b) => (a.date < b.date ? -1 : 1));
  if (body.length) {
    const first = body[0].weight, last = body[body.length - 1].weight, diff = last - first;
    $('#c-body').textContent = body.length > 1
      ? `처음 ${first}kg → 지금 ${last}kg (${diff > 0 ? '+' : ''}${diff.toFixed(1)}kg) · ${body.length}번 기록`
      : `처음 기록 ${first}kg. 아침에 일주일 3번 재주세요.`;
    if (!$('#c-weight').value) $('#c-weight').value = last;
  } else {
    $('#c-body').textContent = '아침에 화장실 다녀와서 재고 기록해주세요.';
  }
  // 목표까지 남은 무게 + 식단 목표 (plan.json의 profile·goal·diet)
  const prof = plan.profile, now = body.length ? body[body.length - 1].weight : prof?.startWeight;
  const goal = [];
  if (prof?.goalWeight && now) {
    const left = now - prof.goalWeight;
    goal.push(left > 0 ? `목표 ${prof.goalWeight}kg까지 ${left.toFixed(1)}kg 남음${plan.goal?.eta ? ` · 예상 ${plan.goal.eta}` : ''}` : `목표 ${prof.goalWeight}kg 달성!`);
  }
  if (plan.diet) goal.push(`식단 목표: 하루 ${plan.diet.kcal.map((n) => n.toLocaleString()).join('~')}kcal · 단백질 ${plan.diet.proteinG}g`);
  $('#c-goal').textContent = goal.join('\n');
  $('#c-note').textContent = plan.coachNote ?? '';
}

// 계획 파일의 내 정보(최대 심박·몸무게)를 게임 설정에 반영한다. 계획 버전이 바뀔 때마다 한 번씩.
function applyProfile() {
  const p = coach.plan?.profile;
  if (!p || settings.profileVersion === coach.plan.version) return;
  if (p.maxHr) settings.maxHr = p.maxHr;
  const latest = [...coach.body].sort((a, b) => (a.date < b.date ? -1 : 1)).pop()?.weight ?? p.startWeight;
  if (latest) settings.weight = latest;
  settings.profileVersion = coach.plan.version;
  inputs.maxHr.value = settings.maxHr;
  inputs.weight.value = settings.weight;
  store.set('ride.settings', settings);
  setupRiders(); // 몸무게가 바뀌면 물리 계산 무게도 다시
}

$('#c-weight-save').onclick = async () => {
  const w = Math.round(+$('#c-weight').value * 10) / 10;
  if (!(w >= 30 && w <= 250)) { $('#c-body').textContent = '몸무게를 숫자로 넣어주세요 (예: 72.5)'; return; }
  const item = { date: new Date().toISOString(), day: dayKey(), weight: w };
  coach.body.push(item);
  settings.weight = w; // 물리 계산 몸무게도 같이 맞춘다
  inputs.weight.value = w;
  store.set('ride.settings', settings);
  await saveRecord('body', item);
  renderCoach();
};

function renderRecords() {
  const total = history.reduce((n, h) => n + h.dist, 0);
  const parts = [];
  const r = rec();
  if (r.bestLap != null) parts.push(`한 바퀴 최고 ${fmtTime(r.bestLap)}`);
  if (r.bestSeg != null) parts.push(`오르막 최고 ${fmtTime(r.bestSeg)}`);
  if (parts.length) parts.unshift(`${videoMode() ? '실제 영상' : course.name} 코스 · 속도 ×${settings.speedBoost} 기록:`);
  if (history.length) parts.push(`지금까지 ${history.length}번 · ${(total / 1000).toFixed(1)}km`);
  $('#m-records').textContent = parts.join(' · ');
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.documentElement.requestFullscreen().catch(() => {});
}
$('#m-full').onclick = toggleFullscreen;

addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.key === 'Escape') {
    if (state === 'riding') show('paused');
    else if (state === 'paused') show('riding');
  }
  if (e.key === 'f' || e.key === 'F' || e.key === 'ㄹ') toggleFullscreen();
  if (state !== 'riding') return;
  if (e.key === 'c' || e.key === 'C' || e.key === 'ㅊ') {
    view = (view + 1) % VIEWS.length;
    settings.view = view;
    store.set('ride.settings', settings);
    hud.toast(`시점: ${VIEWS[view].name}`);
  }
  if (e.key === 'h' || e.key === 'H' || e.key === 'ㅗ') {
    hud.root.classList.toggle('clean'); // 화면 정보 숨기기: 경치만 보기
  }
  if (e.key === 'm' || e.key === 'M' || e.key === 'ㅡ') {
    sound.muted = !sound.muted;
    if (video.kind === 'yt' && video.yt?.mute) {
      if (sound.muted) video.yt.mute(); else if (settings.videoSound) video.yt.unMute();
    }
    hud.toast(sound.muted ? '소리 끔' : '소리 켬');
  }
  if (mode === 'keyboard' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    kbPower = clamp(kbPower + (e.key === 'ArrowUp' ? 20 : -20), 0, 800);
    e.preventDefault();
  }
});

// ---- 개발용: ride.html#debug 로 열면 시뮬레이션을 빨리 감아볼 수 있다 ----
if (location.hash === '#debug') {
  window.ride = {
    renderer, scene, camera,
    fast(seconds, power) {
      kbPower = power;
      for (let i = 0; i < Math.round(seconds / 0.05); i++) simulate(0.05, Date.now());
      dispPower = player.power;
      for (const r of riders) r.model.update(0.05, kmh(r) / 3.6, r.cadence);
      placeRiders();
      camReady = false;
      hud.update(hudData());
    },
    view(i) { view = i; camReady = false; },
    cam(px, py, pz, lx, ly, lz) { debugCam = { pos: new THREE.Vector3(px, py, pz), look: new THREE.Vector3(lx, ly, lz) }; },
    // 움직이는 물체를 앞(f)·옆(s)·위(u)에서 따라가며 본다
    follow(target, f = 3.5, s = 2, u = 1.5, lookY = 0.9) { debugCam = target ? { target, off: [f, s, u], lookY } : null; },
    // 코스 s 지점에서 도로 옆 lat만큼, 높이 up에서 lookLat 쪽을 바라본다. 인자 없으면 해제
    peek(s, lat = 0, up = 3, lookLat = 30, ahead = 0) {
      if (s == null) { debugCam = null; return; }
      const p = course.sample(s), q = course.sample(s + ahead);
      debugCam = {
        pos: new THREE.Vector3(p.x - p.tz * lat, p.y + up, p.z + p.tx * lat),
        look: new THREE.Vector3(q.x - q.tz * lookLat, q.y, q.z + q.tx * lookLat),
      };
    },
    async fakeBike(opts) {
      conn?.dispose();
      conn = new SimulatedBike(opts);
      conn.on('status', (st, text) => { if (state === 'menu') setStatus(text); });
      await conn.connect();
      conn.targetCadence = 80;
      mode = 'bike';
      Object.assign(trainer, { known: false, way: 'sim', log: [] });
      showCaps();
      updateStartButton();
    },
    trainer: () => ({ ...trainer, log: trainer.log.slice(-8) }),
    video: () => ({ kind: video.kind, ready: video.ready, want: video.rate, rate: video.yt?.getPlaybackRate?.() ?? video.el.playbackRate,
      state: video.yt?.getPlayerState?.(), rates: video.yt?.getAvailablePlaybackRates?.(), acc: video.acc }),
    yt: () => video.yt,
    info: () => ({
      t: Math.round(ride.t), s: Math.round(player.s), kmh: +kmh(player).toFixed(1), lap: ride.lap, laps: ride.laps.map(Math.round),
      segs: ride.segs.map(Math.round), elev: Math.round(ride.elev), records: rec(), hr: player.hr, boost: player.boost,
      riders: riders.map((r) => `${r.name} s=${Math.round(r.s)} lat=${r.lat.toFixed(1)} ${(r.v * 3.6).toFixed(1)}km/h ${Math.round(r.power)}W draft=${r.draft.toFixed(2)}`),
    }),
  };
}

// ---- 코스 불러오기 (메뉴에서 바꾸면 월드를 통째로 다시 만든다) ----
function loadCourse(id) {
  world?.dispose();
  course = buildCourse(id === 'video' ? 'beach' : id);
  L = course.length;
  world = buildWorld(scene, course, renderer);
  hud = new Hud(course);
  camReady = false;
  $('#m-course').textContent = id === 'video'
    ? '실제 영상 · 평지로 계산 · 영상이 페달 속도에 맞춰 재생'
    : `${course.name} · 한 바퀴 ${(L / 1000).toFixed(1)}km · 오르막 ${(course.segment.length / 1000).toFixed(1)}km`;
  $('#v-box').hidden = id !== 'video';
  setupRiders();
  renderRecords();
}

// ---- 시작: 첫 화면을 먼저 그리고 코스를 만든다 ----
setTimeout(() => {
  loadCourse(settings.course);
  show('menu');
  updateStartButton();
  loadCoach().then((d) => { coach = d; applyProfile(); renderCoach(); });
}, 30);
