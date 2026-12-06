// 코치: 로컬 계획 또는 예시 계획으로 오늘의 운동과 이번 주 진행을 계산하고,
// 라이드·몸무게 기록을 로컬 서버(serve.py)로 보내 data/ 폴더에 남긴다. 서버가 안 되면 브라우저에 모아뒀다가 나중에 보낸다.
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_KO = '일월화수목금토';
const DAY_MS = 86400000;

export const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

// 그날의 운동 (계획이 끝났으면 마지막 주를 반복)
export function sessionFor(plan, date = new Date()) {
  if (!plan?.weeks?.length) return null;
  const days = Math.floor((startOfDay(date) - new Date(`${plan.start}T00:00:00`)) / DAY_MS);
  const wi = Math.min(plan.weeks.length - 1, Math.max(0, Math.floor(days / 7)));
  const week = plan.weeks[wi];
  const s = week.days[DAYS[date.getDay()]] ?? { type: 'rest', title: '쉬는 날' };
  return { ...s, minutes: s.minutes ?? 0, week: wi + 1, theme: week.theme, dayName: DAY_KO[date.getDay()] };
}

// 운동 단계 목록으로 펼친다. 심박 목표는 최대 심박 비율 → bpm
export function stepsFor(session, maxHr) {
  const out = [];
  const add = (st, label) => out.push({
    label: label ?? st.label ?? session.title,
    sec: st.sec ?? (st.min ?? session.minutes) * 60,
    hr: (st.hr ?? session.hr ?? [0.6, 0.7]).map((f) => Math.round(f * maxHr)),
    cue: st.cue ?? session.tip ?? '',
  });
  if (session.steps) {
    for (const st of session.steps) {
      if (st.repeat) for (let i = 0; i < st.repeat; i++) st.steps.forEach((x) => add(x, `${x.label} ${i + 1}/${st.repeat}`));
      else add(st);
    }
  } else add({});
  return out;
}

// 이번 주(월~일) 기록 요약 + 계획 지킨 날 연속 기록
export function weekSummary(plan, rides, date = new Date()) {
  const today = startOfDay(date);
  const monday = new Date(today - ((today.getDay() + 6) % 7) * DAY_MS);
  const byDay = new Map();
  for (const r of rides) byDay.set(r.day, (byDay.get(r.day) ?? 0) + (r.minutes ?? 0));
  let planned = 0, plannedMin = 0, done = 0, minutes = 0, kcal = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday.getTime() + i * DAY_MS);
    const s = sessionFor(plan, d);
    if (s && s.type !== 'rest') { planned++; plannedMin += s.minutes; }
    const m = byDay.get(dayKey(d)) ?? 0;
    if (m >= 10) done++;
    minutes += m;
  }
  for (const r of rides) if (new Date(r.date) >= monday) kcal += r.kcal ?? 0;
  // 쉬는 날은 건너뛰고, 운동하는 날 계획의 60% 이상 탔으면 이어진다 (오늘은 아직 안 탔어도 끊지 않음)
  let streak = 0;
  for (let i = 0; i < 90; i++) {
    const d = new Date(today - i * DAY_MS);
    const s = sessionFor(plan, d);
    if (!s || d < new Date(`${plan?.start ?? '2000-01-01'}T00:00:00`)) break;
    const m = byDay.get(dayKey(d)) ?? 0;
    if (s.type === 'rest') { if (m >= 10) streak++; continue; }
    if (m >= s.minutes * 0.6) streak++;
    else if (i > 0) break;
  }
  const todayMin = byDay.get(dayKey(today)) ?? 0;
  return { planned, plannedMin, done, minutes: Math.round(minutes), kcal: Math.round(kcal), streak, todayMin };
}

// ---- 서버 저장 ----
const PENDING = 'ride.pending';
const loadPending = () => { try { return JSON.parse(localStorage.getItem(PENDING) || '[]'); } catch { return []; } };
const savePending = (list) => { try { localStorage.setItem(PENDING, JSON.stringify(list)); } catch { /* 저장 못 해도 진행 */ } };

async function post(path, item) {
  try {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(item) });
    return r.ok;
  } catch { return false; }
}

// 서버에서 계획·기록을 읽는다. 저장 기능이 없는 예전 서버면 계획 파일만 읽고 기록은 브라우저에 모아둔 것을 쓴다(offline).
export async function loadCoach() {
  const offline = async () => {
    const plan = await fetch('/data/plan.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const pending = loadPending();
    return { plan, rides: pending.filter((p) => p.path === '/api/ride').map((p) => p.item), body: pending.filter((p) => p.path === '/api/body').map((p) => p.item), offline: true };
  };
  try {
    const r = await fetch('/api/coach', { cache: 'no-store' });
    if (!r.ok) return offline();
    const data = await r.json();
    // 지난번에 못 보낸 기록이 있으면 지금 보낸다
    const pending = loadPending();
    const left = [];
    for (const p of pending) {
      if (await post(p.path, p.item)) (p.path === '/api/ride' ? data.rides : data.body).push(p.item);
      else left.push(p);
    }
    savePending(left);
    return data;
  } catch { return offline(); }
}

// 기록 저장. 서버가 안 되면 브라우저에 모아둔다. 반환: 'saved' | 'queued'
export async function saveRecord(kind, item) {
  const path = kind === 'ride' ? '/api/ride' : '/api/body';
  if (await post(path, item)) return 'saved';
  savePending([...loadPending(), { path, item }]);
  return 'queued';
}
