// 라이딩 중 화면 위 정보(파워·속도·경사·순위·고도 그래프·알림).
const $ = (s) => document.querySelector(s);

export const fmtTime = (sec) => {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
const hex = (c) => `#${c.toString(16).padStart(6, '0')}`;
const fmtGap = (m) => {
  if (Math.abs(m) < 0.5) return '';
  const sign = m > 0 ? '+' : '−';
  const a = Math.abs(m);
  return a >= 1000 ? `${sign}${(a / 1000).toFixed(1)}km` : `${sign}${Math.round(a)}m`;
};

// FTP 대비 파워 구간 색 (즈위프트 존 색과 비슷하게)
const ZONES = [[0.55, '#9aa5b1'], [0.75, '#3d8bff'], [0.9, '#3ccf7a'], [1.05, '#ffd23d'], [1.2, '#ff8a3d'], [Infinity, '#ff4d4d']];
export const zoneColor = (ratio) => ZONES.find(([lim]) => ratio < lim)[1];

const gradeColor = (g) => (g < 2 ? '#f1f5f9' : g < 5 ? '#ffd23d' : g < 8 ? '#ff8a3d' : '#ff4d4d');

export class Hud {
  constructor(course) {
    this.course = course;
    this.root = $('#hud');
    this.el = {
      time: $('#h-time'), dist: $('#h-dist'), elev: $('#h-elev'), lap: $('#h-lap'), laptime: $('#h-laptime'),
      power: $('#h-power'), zone: $('#h-zone'), speed: $('#h-speed'), cad: $('#h-cad'), hr: $('#h-hr'),
      grade: $('#h-grade'), riders: $('#h-riders'), seg: $('#h-seg'), chips: $('#h-chips'), toasts: $('#h-toasts'), work: $('#h-work'),
    };
    this.profile = $('#h-profile');
    this.ctx = this.profile.getContext('2d');
    this.base = null;
  }

  show(on) { this.root.hidden = !on; if (on) this.base = null; }

  update(d) {
    const e = this.el;
    e.time.textContent = fmtTime(d.time);
    e.dist.textContent = (d.dist / 1000).toFixed(2);
    e.elev.textContent = Math.round(d.elev);
    e.lap.textContent = d.lap;
    e.laptime.textContent = fmtTime(d.lapTime);
    e.power.textContent = Math.round(d.power);
    e.zone.style.width = `${Math.min(100, (d.power / (d.ftp * 1.5)) * 100)}%`;
    e.zone.style.background = zoneColor(d.power / d.ftp);
    e.power.style.color = d.power > 5 ? zoneColor(d.power / d.ftp) : '';
    e.speed.textContent = d.speed.toFixed(1);
    e.cad.textContent = Math.round(d.cadence);
    e.hr.textContent = d.hr ? Math.round(d.hr) : '–';
    const g = d.grade * 100;
    e.grade.textContent = `${g >= 0 ? '+' : ''}${g.toFixed(1)}%`;
    e.grade.style.color = gradeColor(g);

    e.riders.hidden = d.riders.length < 2;
    e.riders.replaceChildren(...d.riders.map((r) => {
      const row = document.createElement('div');
      row.className = `rider-row${r.me ? ' me' : ''}`;
      row.innerHTML = '<span class="dot"></span><span class="nm"></span><span class="w"></span><span class="gap"></span>';
      row.children[0].style.background = hex(r.color);
      row.children[1].textContent = r.name;
      row.children[2].textContent = `${Math.round(r.power)}W`;
      row.children[3].textContent = r.me ? '' : fmtGap(r.gap);
      return row;
    }));

    e.seg.hidden = !d.seg;
    if (d.seg) {
      e.seg.innerHTML = '';
      const line = document.createElement('div');
      line.textContent = d.seg.text;
      e.seg.append(line);
      if (d.seg.progress != null) {
        const bar = document.createElement('div');
        bar.className = 'bar';
        bar.innerHTML = '<div></div>';
        bar.firstChild.style.width = `${d.seg.progress * 100}%`;
        e.seg.append(bar);
      }
    }

    // 오늘의 운동 카드: 지금 단계, 남은 시간, 목표 심박과 지금 심박, 다음 단계
    const w = d.work;
    e.work.hidden = !w;
    if (w) {
      const div = (cls, text, color) => { const x = document.createElement('div'); x.className = cls; x.textContent = text; if (color) x.style.color = color; return x; };
      const bar = document.createElement('div');
      bar.className = 'bar';
      bar.innerHTML = '<div></div>';
      bar.firstChild.style.width = `${w.progress * 100}%`;
      e.work.replaceChildren(...(w.done
        ? [div('w1', `오늘의 운동 · ${w.title}`), div('w2', '완료! 수고했어요', '#3ccf7a'), bar]
        : [div('w1', w.title), div('w2', w.label), div('w3', fmtTime(w.left)),
          div('w4', `${w.target} · ${w.hrState}`, w.hrOk ? '#3ccf7a' : ''), ...(w.cue ? [div('w5', w.cue)] : []), div('w5', w.next), bar]));
    }

    e.chips.replaceChildren(...d.chips.map(([text, cls]) => {
      const c = document.createElement('span');
      c.className = `chip ${cls || ''}`;
      c.textContent = text;
      return c;
    }));
    this.drawProfile(d.markers);
  }

  toast(text, kind = '') {
    const t = document.createElement('div');
    t.className = `toast ${kind}`;
    t.textContent = text;
    this.el.toasts.append(t);
    while (this.el.toasts.children.length > 3) this.el.toasts.firstChild.remove();
    setTimeout(() => { t.style.opacity = '0'; }, 3800);
    setTimeout(() => t.remove(), 4400);
  }

  // 한 바퀴 고도 그래프. 바탕은 크기가 바뀔 때만 다시 그린다.
  drawProfile(markers) {
    const cv = this.profile, dpr = Math.min(2, devicePixelRatio || 1);
    const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
    if (!w || !h) return;
    const c = this.course, L = c.length;
    const pad = 6 * dpr;
    const X = (s) => (((s % L) + L) % L) / L * w;
    const Y = (y) => h - pad - ((y - c.minY) / (c.maxY - c.minY || 1)) * (h - pad * 2 - 14 * dpr);
    if (!this.base || cv.width !== w || cv.height !== h) {
      cv.width = w; cv.height = h;
      const b = this.base = document.createElement('canvas');
      b.width = w; b.height = h;
      const g = b.getContext('2d');
      g.fillStyle = 'rgba(14,19,26,0.6)';
      g.beginPath(); g.roundRect(0, 0, w, h, 10 * dpr); g.fill();
      g.fillStyle = 'rgba(255,77,77,0.18)';
      g.fillRect(X(c.segment.start), 0, X(c.segment.end) - X(c.segment.start), h);
      g.beginPath();
      g.moveTo(0, h);
      c.profile.forEach((y, i) => g.lineTo((i / c.profile.length) * w, Y(y)));
      g.lineTo(w, Y(c.profile[0])); g.lineTo(w, h); g.closePath();
      const grad = g.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, 'rgba(255,255,255,0.45)'); grad.addColorStop(1, 'rgba(255,255,255,0.08)');
      g.fillStyle = grad; g.fill();
      g.fillStyle = 'rgba(241,245,249,0.8)';
      g.font = `${11 * dpr}px "Segoe UI", sans-serif`;
      g.fillText('오르막', X(c.segment.start) + 4 * dpr, 13 * dpr);
      g.fillText(`${Math.round(c.maxY - c.minY)}m`, w - 34 * dpr, 13 * dpr);
    }
    const g = this.ctx;
    g.clearRect(0, 0, w, h);
    g.drawImage(this.base, 0, 0);
    for (const m of markers) {
      const x = X(m.s), y = Y(c.sample(m.s).y);
      if (m.me) {
        g.strokeStyle = '#ff7a1a'; g.lineWidth = 2 * dpr;
        g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
        g.fillStyle = '#ff7a1a';
        g.beginPath(); g.arc(x, y, 6 * dpr, 0, Math.PI * 2); g.fill();
      } else {
        g.fillStyle = hex(m.color);
        g.beginPath(); g.arc(x, y, 4 * dpr, 0, Math.PI * 2); g.fill();
      }
    }
  }
}
