// 실내자전거 블루투스(Web Bluetooth) 연결 + 표준 규격 해석.
// FTMS(피트니스 머신) / CSC(속도·케이던스) / Cycling Power / 심박을 읽고,
// 모르는 제조사 전용 채널은 원본 바이트를 그대로 로그로 넘긴다.
// 연결 테스트 페이지와 나중에 게임 화면이 같이 쓴다.

export const std = (n) => `0000${n.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;
export const shortId = (uuid) => {
  const m = /^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/i.exec(uuid);
  return m ? m[1].toLowerCase() : uuid.toLowerCase();
};
const toUuid = (x) => (typeof x === 'number' ? std(x) : x);

export const NAMES = {
  '1826': 'FTMS (피트니스 머신)',
  '1816': 'CSC (속도/케이던스 센서)',
  '1818': 'Cycling Power (파워미터)',
  '180d': '심박',
  '180f': '배터리',
  'fff0': '제조사 전용 (FFF0, FitShow 계열 흔함)',
  'ffe0': '제조사 전용 (FFE0, 블루투스 모듈 기본형)',
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e': '제조사 전용 (Nordic UART)',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455': '제조사 전용 (Microchip UART)',
  '2ad2': 'Indoor Bike Data',
  '2acc': 'Fitness Machine Feature',
  '2ad9': 'Control Point (저항 제어)',
  '2ada': 'Machine Status',
  '2ad3': 'Training Status',
  '2ad6': '지원 저항 범위',
  '2ad8': '지원 파워 범위',
  '2a5b': 'CSC Measurement',
  '2a5c': 'CSC Feature',
  '2a63': 'Power Measurement',
  '2a65': 'Power Feature',
  '2a37': '심박 측정',
  '2a19': '배터리 잔량',
};
export const nameOf = (id) => NAMES[id] || '';

const STANDARD_SERVICES = [0x1826, 0x1816, 0x1818, 0x180d, 0x180f];
// 저가 실내자전거 콘솔에 자주 쓰이는 전용 서비스들. 여기 없는 건 Web Bluetooth가 아예 보여주지 않는다.
const VENDOR_SERVICES = [
  0xfff0, 0xffe0, 0xfee0, 0xfee7, 0xff00, 0xffd0, 0xfe00,
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  '0bf669f0-45f2-11e7-9598-0800200c9a66',
];
const STANDARD_IDS = new Set(STANDARD_SERVICES.map((n) => shortId(std(n))));
export const isStandardService = (id) => STANDARD_IDS.has(id);

export const toHex = (dv) => {
  const out = [];
  for (let i = 0; i < dv.byteLength; i++) out.push(dv.getUint8(i).toString(16).padStart(2, '0'));
  return out.join(' ');
};

// 패킷이 플래그보다 짧으면 RangeError 대신 지금까지 읽은 값만 돌려준다.
function reader(dv, start) {
  let o = start;
  const need = (n) => { if (o + n > dv.byteLength) throw new RangeError('short'); };
  return {
    u8() { need(1); return dv.getUint8(o++); },
    u16() { need(2); const v = dv.getUint16(o, true); o += 2; return v; },
    s16() { need(2); const v = dv.getInt16(o, true); o += 2; return v; },
    u24() { need(3); const v = dv.getUint16(o, true) | (dv.getUint8(o + 2) << 16); o += 3; return v; },
    u32() { need(4); const v = dv.getUint32(o, true); o += 4; return v; },
    skip(n) { need(n); o += n; },
  };
}

function safely(r, fn) {
  try { fn(); } catch (e) { if (e instanceof RangeError) r.truncated = true; else throw e; }
  return r;
}

export function parseIndoorBikeData(dv) {
  const f = dv.getUint16(0, true);
  const r = {};
  const b = reader(dv, 2);
  return safely(r, () => {
    if (!(f & 0x0001)) r.speed = b.u16() / 100; // 0번 비트는 반대: 0이면 속도 있음
    if (f & 0x0002) b.skip(2); // 평균 속도
    if (f & 0x0004) r.cadence = b.u16() / 2;
    if (f & 0x0008) b.skip(2); // 평균 케이던스
    if (f & 0x0010) r.distance = b.u24();
    if (f & 0x0020) r.resistance = b.s16();
    if (f & 0x0040) r.power = b.s16();
    if (f & 0x0080) b.skip(2); // 평균 파워
    if (f & 0x0100) { const kcal = b.u16(); b.skip(3); if (kcal !== 0xffff) r.kcal = kcal; }
    if (f & 0x0200) { const hr = b.u8(); if (hr) r.hr = hr; }
    if (f & 0x0400) b.skip(1); // MET
    if (f & 0x0800) r.elapsed = b.u16();
  });
}

export function parseCSC(dv) {
  const f = dv.getUint8(0);
  const r = {};
  const b = reader(dv, 1);
  return safely(r, () => {
    if (f & 1) { r.wheelRevs = b.u32(); r.wheelTime = b.u16(); }
    if (f & 2) { r.crankRevs = b.u16(); r.crankTime = b.u16(); }
  });
}

export function parseCyclingPower(dv) {
  const f = dv.getUint16(0, true);
  const r = { power: dv.getInt16(2, true) };
  const b = reader(dv, 4);
  return safely(r, () => {
    if (f & 0x01) b.skip(1); // 좌우 밸런스
    if (f & 0x04) b.skip(2); // 누적 토크
    if (f & 0x10) { r.wheelRevs = b.u32(); r.wheelTime = b.u16(); }
    if (f & 0x20) { r.crankRevs = b.u16(); r.crankTime = b.u16(); }
  });
}

export const parseHeartRate = (dv) => ({ hr: dv.getUint8(0) & 1 ? dv.getUint16(1, true) : dv.getUint8(1) });

const MACHINE_FEATURES = ['평균 속도', '케이던스', '총 거리', '경사', '고도', '페이스', '걸음 수', '저항 단계',
  '보폭', '칼로리', '심박', 'MET', '경과 시간', '남은 시간', '파워', '벨트 힘', '사용자 데이터'];
const TARGET_FEATURES = ['목표 속도', '목표 경사', '목표 저항', '목표 파워(ERG)', '목표 심박', '목표 칼로리', '목표 걸음',
  '목표 보폭', '목표 거리', '목표 시간', '2구간 심박', '3구간 심박', '5구간 심박', '언덕 시뮬레이션', '바퀴 둘레',
  '스핀다운', '목표 케이던스'];

export function parseFeatures(dv) {
  const m = dv.getUint32(0, true);
  const t = dv.byteLength >= 8 ? dv.getUint32(4, true) : 0;
  return {
    machine: MACHINE_FEATURES.filter((_, i) => m & (1 << i)),
    target: TARGET_FEATURES.filter((_, i) => t & (1 << i)),
    canResistance: !!(t & (1 << 2)),
    canPower: !!(t & (1 << 3)),
    canSimulation: !!(t & (1 << 13)),
  };
}

export const parseResistanceRange = (dv) => ({
  min: dv.getInt16(0, true) / 10, max: dv.getInt16(2, true) / 10, step: dv.getUint16(4, true) / 10,
});

const CP_OPS = { 0x00: '제어 권한 요청', 0x01: '리셋', 0x04: '목표 저항', 0x05: '목표 파워', 0x07: '시작', 0x08: '정지', 0x11: '언덕 시뮬레이션' };
const CP_RESULTS = { 1: '성공', 2: '지원 안 함', 3: '잘못된 값', 4: '실패', 5: '제어 권한 없음' };

const opName = (op) => CP_OPS[op] ?? `0x${op.toString(16)}`;

// result: 1 성공, 2 지원 안 함, 3 잘못된 값, 4 실패, 5 권한 없음, 0 응답 없음(우리 쪽 타임아웃)
export function parseControlResponse(dv) {
  if (dv.getUint8(0) !== 0x80 || dv.byteLength < 3) return { ok: false, result: -1, text: '알 수 없는 응답' };
  const op = dv.getUint8(1);
  const res = dv.getUint8(2);
  return { op, result: res, ok: res === 1, text: `${opName(op)} → ${CP_RESULTS[res] ?? `코드 ${res}`}` };
}

// CSC/파워미터는 "누적 회전수 + 마지막 회전 시각"만 주므로 두 패킷 차이로 rpm을 계산한다.
class RevCounter {
  constructor(timeRes) { this.timeRes = timeRes; this.last = null; this.rpm = 0; this.lastChange = 0; }
  update(revs, time, revMod) {
    const now = Date.now();
    if (this.last) {
      const dRev = (revs - this.last.revs + revMod) % revMod;
      const dT = ((time - this.last.time + 65536) % 65536) / this.timeRes;
      if (dRev > 0 && dT > 0) { this.rpm = (dRev / dT) * 60; this.lastChange = now; }
      else if (now - this.lastChange > 2500) this.rpm = 0;
    } else {
      this.lastChange = now;
    }
    this.last = { revs, time };
    return this.rpm;
  }
}

const SOURCE_RANK = { '2ad2': 3, '2a63': 2, '2a5b': 1, '2a37': 1 };
const FIELDS = ['speed', 'cadence', 'power', 'resistance', 'hr', 'distance', 'elapsed', 'kcal'];

export class BikeConnection {
  constructor() {
    this.state = {};
    this.fieldSource = {}; // field → { rank, at }  (FTMS가 있으면 CSC 값으로 덮어쓰지 않게)
    this.info = { services: [], features: null, resistanceRange: null };
    this.listeners = { data: [], raw: [], status: [], control: [] };
    this.cp = null;
    this.crank = new RevCounter(1024);
    this.wheel = new RevCounter(1024);
    this.wheelCircumference = 2.105; // m, 700x25c
    this.manualClose = false;
  }

  static get supported() { return typeof navigator !== 'undefined' && !!navigator.bluetooth; }

  on(evt, fn) { this.listeners[evt].push(fn); return this; }
  emit(evt, ...args) { for (const fn of this.listeners[evt]) fn(...args); }
  status(state, text) { this.emit('status', state, text); }

  // all: 모든 블루투스 기기 보기, hr: 심박계(가슴 벨트·워치 등)만 보기
  async connect({ all = false, hr = false } = {}) {
    const optionalServices = [...STANDARD_SERVICES, ...VENDOR_SERVICES].map(toUuid);
    const options = all
      ? { acceptAllDevices: true, optionalServices }
      : { filters: (hr ? [0x180d] : [0x1826, 0x1816, 0x1818]).map((s) => ({ services: [std(s)] })), optionalServices };
    this.status('searching', hr ? '기기 선택 창에서 심박계를 골라주세요' : '기기 선택 창에서 자전거를 골라주세요');
    this.device = await navigator.bluetooth.requestDevice(options);
    this.manualClose = false;
    this.device.addEventListener('gattserverdisconnected', () => this.onDisconnected());
    await this.open();
  }

  async open() {
    this.status('connecting', '선택한 기기에 연결하는 중...');
    const server = await this.device.gatt.connect();
    let services = await server.getPrimaryServices().catch(() => []);
    if (!services.length) { // 윈도우에서 첫 조회가 비어 오는 경우가 있다
      await new Promise((r) => setTimeout(r, 700));
      services = await server.getPrimaryServices().catch(() => []);
    }
    this.info.services = [];
    this.cp = null;
    const subscribe = [];
    for (const svc of services) {
      const sid = shortId(svc.uuid);
      if (sid === '180a') continue; // 기기 정보 서비스에는 일련번호 등 식별자가 포함될 수 있다.
      const entry = { id: sid, uuid: svc.uuid, chars: [] };
      this.info.services.push(entry);
      const chars = await svc.getCharacteristics().catch(() => []);
      for (const ch of chars) {
        const cid = shortId(ch.uuid);
        const p = ch.properties;
        const props = ['read', 'write', 'writeWithoutResponse', 'notify', 'indicate'].filter((k) => p[k]);
        entry.chars.push({ id: cid, uuid: ch.uuid, props });
        if (cid === '2ad9') this.cp = ch;
        if (p.read) await this.readInfo(sid, cid, ch);
        if (p.notify || p.indicate) subscribe.push({ sid, cid, ch });
      }
    }
    for (const { sid, cid, ch } of subscribe) {
      ch.addEventListener('characteristicvaluechanged', (e) => this.handle(sid, cid, e.target.value));
      try { await ch.startNotifications(); } catch (e) {
        this.emit('raw', { time: Date.now(), svc: sid, chr: cid, hex: '', note: `알림 구독 실패: ${e.message}` });
      }
    }
    this.status('connected', '블루투스 기기 연결됨');
  }

  async readInfo(sid, cid, ch) {
    try {
      const dv = await ch.readValue();
      if (cid === '2acc') this.info.features = parseFeatures(dv);
      else if (cid === '2ad6') this.info.resistanceRange = parseResistanceRange(dv);
      else if (cid === '2a19') this.info.battery = dv.getUint8(0);
      else this.emit('raw', { time: Date.now(), svc: sid, chr: cid, hex: toHex(dv), note: '읽기' });
    } catch { /* 읽기 막힌 특성은 무시 */ }
  }

  handle(sid, cid, dv) {
    let parsed = null;
    let note = '';
    try {
      switch (cid) {
        case '2ad2': parsed = parseIndoorBikeData(dv); break;
        case '2a37': parsed = parseHeartRate(dv); break;
        case '2a5b': parsed = this.fromRevs(parseCSC(dv), 1024); break;
        case '2a63': { const c = parseCyclingPower(dv); parsed = { ...this.fromRevs(c, 2048), power: c.power }; break; }
        case '2ad9': {
          const r = parseControlResponse(dv);
          note = r.text;
          if (this.pending?.op === r.op) this.pending.resolve(r);
          this.emit('control', r);
          break;
        }
      }
    } catch (e) { note = `해석 실패: ${e.message}`; }
    if (parsed?.truncated) note = '패킷이 예상보다 짧음';
    this.emit('raw', { time: Date.now(), svc: sid, chr: cid, hex: toHex(dv), parsed, note });
    if (parsed) this.merge(parsed, cid);
  }

  fromRevs(c, wheelRes) {
    const out = {};
    if ('crankRevs' in c) out.cadence = this.crank.update(c.crankRevs, c.crankTime, 65536);
    if ('wheelRevs' in c) {
      this.wheel.timeRes = wheelRes;
      out.speed = (this.wheel.update(c.wheelRevs, c.wheelTime, 2 ** 32) * this.wheelCircumference * 60) / 1000;
    }
    return out;
  }

  merge(parsed, cid) {
    const now = Date.now();
    const rank = SOURCE_RANK[cid] ?? 0;
    for (const k of FIELDS) {
      if (!(k in parsed)) continue;
      const prev = this.fieldSource[k];
      if (prev && prev.rank > rank && now - prev.at < 3000) continue;
      this.state[k] = parsed[k];
      this.fieldSource[k] = { rank, at: now };
    }
    this.state.updated = now;
    this.emit('data', this.state, cid);
  }

  onDisconnected() {
    if (this.manualClose) { this.status('idle', '연결 끊음'); return; }
    this.reconnect(1);
  }

  async reconnect(attempt) {
    if (attempt > 5) { this.status('lost', '연결이 끊겼어요. 다시 연결 버튼을 눌러주세요'); return; }
    this.status('reconnecting', `연결이 끊겨서 다시 붙는 중... (${attempt}/5)`);
    await new Promise((r) => setTimeout(r, 1000 * attempt));
    if (this.manualClose) return;
    try { await this.open(); } catch { this.reconnect(attempt + 1); }
  }

  disconnect() {
    this.manualClose = true;
    if (this.device?.gatt?.connected) this.device.gatt.disconnect();
    else this.status('idle', '연결 끊음');
  }

  // 다른 기기로 갈아탈 때: 늦게 오는 끊김 이벤트가 새 연결 화면을 건드리지 않게 리스너까지 정리
  dispose() {
    this.disconnect();
    for (const k of Object.keys(this.listeners)) this.listeners[k] = [];
  }

  // ---- FTMS 저항 제어 (자전거가 지원할 때만 의미 있음) ----
  async write(bytes) {
    if (!this.cp) throw new Error('이 자전거에는 저항 제어 채널이 없어요');
    const data = new Uint8Array(bytes);
    if (this.cp.writeValueWithResponse) await this.cp.writeValueWithResponse(data);
    else await this.cp.writeValue(data);
  }
  // 명령을 보내고 자전거의 응답(0x80 ...)을 기다린다. 응답이 안 오면 result 0으로 끝낸다.
  async command(bytes, timeout = 3000) {
    if (!this.cp) throw new Error('이 자전거에는 저항 제어 채널이 없어요');
    const op = bytes[0];
    let entry;
    const reply = new Promise((resolve) => {
      entry = { op, resolve: (r) => { clearTimeout(entry.timer); if (this.pending === entry) this.pending = null; resolve(r); } };
      entry.timer = setTimeout(() => entry.resolve({ op, ok: false, result: 0, text: `${opName(op)} → 응답 없음` }), timeout);
      this.pending = entry;
    });
    try { await this.write(bytes); } catch (e) { entry.resolve({ op, ok: false, result: -1, text: `${opName(op)} → 보내기 실패: ${e.message}` }); }
    return reply;
  }
  requestControl() { return this.command([0x00]); }
  start() { return this.command([0x07]); }
  setTargetPower(watts) { const w = Math.round(watts); return this.command([0x05, w & 0xff, (w >> 8) & 0xff]); }
  // 규격서 버전에 따라 1바이트(0~25.5)로 받는 자전거와 2바이트로 받는 자전거가 섞여 있다
  setTargetResistance(level, wide = false) {
    const v = Math.round(level * 10);
    return this.command(wide ? [0x04, v & 0xff, (v >> 8) & 0xff] : [0x04, Math.max(0, Math.min(255, v))]);
  }
  // 경사(%) → 자전거가 알아서 저항을 올린다. 즈위프트가 쓰는 방식.
  setSimulation(gradePct, { wind = 0, crr = 0.004, cw = 0.51 } = {}) {
    const g = Math.round(gradePct * 100);
    const ws = Math.round(wind * 1000);
    return this.command([0x11, ws & 0xff, (ws >> 8) & 0xff, g & 0xff, (g >> 8) & 0xff, Math.round(crr / 0.0001), Math.round(cw / 0.01)]);
  }
}

// 실제 자전거 없이 화면과 해석 코드를 확인하는 가상 FTMS 자전거.
// 진짜 자전거와 똑같이 바이트 패킷을 만들어 handle()로 흘려보낸다.
// data: 'full' | 'power0'(파워를 늘 0으로) | 'speedOnly'
// control: 'ok' | 'noSim'(경사 명령 모름) | 'fake'(성공이라 하고 무시) | 'silent'(대답 안 함)
export class SimulatedBike extends BikeConnection {
  constructor({ data = 'full', control = 'ok' } = {}) {
    super();
    this.mode = { data, control };
    this.targetCadence = 0;
    this.sim = { cadence: 0, resistance: 30, grade: 0, distance: 0, elapsed: 0 };
  }

  async connect() {
    this.manualClose = false;
    this.status('connecting', '가상 자전거 켜는 중...');
    this.info = {
      features: parseFeatures(new DataView(new Uint32Array([
        (1 << 1) | (1 << 2) | (1 << 7) | (1 << 10) | (1 << 12) | (1 << 14), // 케이던스·거리·저항·심박·시간·파워
        (1 << 2) | (1 << 3) | (1 << 13), // 목표 저항·ERG·언덕 시뮬레이션
      ]).buffer)),
      resistanceRange: { min: 1, max: 100, step: 1 },
      services: [
        { id: '1826', uuid: std(0x1826), chars: [
          { id: '2acc', props: ['read'] }, { id: '2ad2', props: ['notify'] },
          { id: '2ad6', props: ['read'] }, { id: '2ad9', props: ['write', 'indicate'] }] },
      ],
    };
    this.cp = {}; // write()를 가로채므로 존재만 하면 됨
    await new Promise((r) => setTimeout(r, 300));
    this.timer = setInterval(() => this.tick(0.25), 250);
    this.status('connected', '가상 자전거 연결됨 (↑/↓ 키로 페달 속도 조절)');
  }

  tick(dt) {
    const s = this.sim;
    s.cadence += (this.targetCadence - s.cadence) * Math.min(1, dt * 3);
    const cad = s.cadence < 1 ? 0 : s.cadence + (Math.random() - 0.5) * 2;
    const resist = s.resistance + Math.max(0, s.grade) * 4;
    const power = cad ? cad * (0.6 + resist / 40) : 0;
    const speed = power ? Math.cbrt(power / 0.3) * 3.6 : 0; // km/h
    s.distance += (speed / 3.6) * dt;
    if (cad) s.elapsed += dt;
    const hr = Math.round(70 + power / 3);
    const flags = 0x0004 | 0x0010 | 0x0020 | 0x0040 | 0x0200 | 0x0800;
    const buf = new DataView(new ArrayBuffer(16));
    buf.setUint16(0, flags, true);
    buf.setUint16(2, Math.round(speed * 100), true);
    buf.setUint16(4, Math.round(cad * 2), true);
    buf.setUint16(6, Math.round(s.distance) & 0xffff, true);
    buf.setUint8(8, (Math.round(s.distance) >> 16) & 0xff);
    buf.setInt16(9, Math.round(resist), true);
    buf.setInt16(11, Math.round(power), true);
    buf.setUint8(13, hr);
    buf.setUint16(14, Math.round(s.elapsed), true);
    if (this.mode.data === 'power0') buf.setInt16(11, 0, true);
    if (this.mode.data === 'speedOnly') {
      const only = new DataView(new ArrayBuffer(4));
      only.setUint16(2, Math.round(speed * 100), true);
      this.handle('1826', '2ad2', only);
      return;
    }
    this.handle('1826', '2ad2', buf);
  }

  async write(bytes) {
    const op = bytes[0];
    const { control } = this.mode;
    if (control === 'silent') return;
    let result = 1;
    if (op === 0x11 && control === 'noSim') result = 2;
    else if (control !== 'fake') {
      const dv = new DataView(new Uint8Array(bytes).buffer);
      if (op === 0x11) this.sim.grade = dv.getInt16(3, true) / 100;
      if (op === 0x04) this.sim.resistance = (bytes.length >= 3 ? dv.getInt16(1, true) : bytes[1]) / 10;
    }
    const resp = new DataView(new Uint8Array([0x80, op, result]).buffer);
    setTimeout(() => this.handle('1826', '2ad9', resp), 80);
  }

  disconnect() {
    clearInterval(this.timer);
    this.manualClose = true;
    this.status('idle', '가상 자전거 끔');
  }
}
