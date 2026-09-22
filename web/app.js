'use strict';

/* ==================================================================
   個案管理工具 前端
   資料全部來自本機 server.py，讀寫的對象是 data/ 底下的 CSV 與 Markdown。
   ================================================================== */

const API = {
  async load() { return (await fetch('/api/data', { cache: 'no-store' })).json(); },
  async saveRow(table, row) {
    const r = await fetch(`/api/rows/${table}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(row),
    });
    if (!r.ok) throw new Error(`儲存失敗（${table}）`);
    return r.json();
  },
  async deleteRow(table, id) {
    const r = await fetch(`/api/rows/${table}/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!r.ok) throw new Error('刪除失敗');
    return r.json();
  },
  async saveNote(pid, text) {
    const r = await fetch(`/api/notes/${encodeURIComponent(pid)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!r.ok) throw new Error('病史儲存失敗');
    return r.json();
  },
};

const TABS = [
  { id: 'history',  label: '病史資料' },
  { id: 'activity', label: '活動表現' },
  { id: 'cotes',    label: 'COTES 與治療目標' },
  { id: 'meeting',  label: '跨團隊會議' },
];

const state = {
  data: null,
  patientId: null,
  tab: 'history',
  showAdmin: false,
  search: '',
  editingHistory: false,
};

/* ---------------- 小工具 ---------------- */

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of [].concat(children)) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const splitList = (s) => String(s || '').split('|').map((x) => x.trim()).filter(Boolean);
const charCount = (s) => [...String(s || '')].filter((c) => !/\s/.test(c)).length;
const byDateDesc = (a, b) => String(b.date || b.assess_date || '').localeCompare(String(a.date || a.assess_date || ''));
const today = () => new Date().toISOString().slice(0, 10);

function daysBetween(from, to) {
  const a = new Date(from), b = new Date(to);
  return Math.round((b - a) / 86400000);
}

let hintTimer;
function hint(msg, isError = false) {
  const n = document.getElementById('saveHint');
  n.textContent = msg;
  n.style.color = isError ? 'var(--danger)' : 'var(--good)';
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => { n.textContent = ''; }, isError ? 6000 : 2200);
}

const rowsFor = (table, pid) => (state.data[table] || []).filter((r) => r.patient_id === pid);
const currentPatient = () => (state.data.patients || []).find((p) => p.patient_id === state.patientId);

/* 只支援病史需要的少量 Markdown：標題、粗體、引言、水平線、段落 */
function renderMarkdown(src) {
  const out = [];
  for (const block of String(src || '').split(/\n{2,}/)) {
    const t = block.trim();
    if (!t) continue;
    if (t === '---') { out.push('<hr>'); continue; }
    const h = t.match(/^(#{1,4})\s+(.*)$/s);
    if (h) { const lv = h[1].length; out.push(`<h${lv}>${inline(h[2])}</h${lv}>`); continue; }
    if (t.startsWith('>')) {
      out.push(`<blockquote>${inline(t.replace(/^>\s?/gm, ''))}</blockquote>`);
      continue;
    }
    out.push(`<p>${inline(t)}</p>`);
  }
  return out.join('\n');
  function inline(s) {
    return esc(s)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      .replace(/\n/g, '<br>');
  }
}

/* ---------------- 名單 ---------------- */

function renderSidebar() {
  const list = document.getElementById('patientList');
  const q = state.search.trim();
  const all = state.data.patients || [];
  const shown = q ? all.filter((p) => p.name.includes(q)) : all;

  document.getElementById('patientCount').textContent = String(all.length);
  list.replaceChildren(...shown.map((p) => {
    // 名單本身只露出姓名；床號等行政欄位要手動開啟才顯示
    const sub = state.showAdmin
      ? el('span', { class: 'psub', text: `${p.bed_no}　住院 ${daysBetween(p.admission_date, today())} 天` })
      : null;
    const btn = el('button', {
      type: 'button',
      'aria-current': String(p.patient_id === state.patientId),
      onclick: () => { state.patientId = p.patient_id; state.editingHistory = false; render(); },
    }, [el('span', { class: 'pname', text: p.name }), sub]);
    return el('li', {}, [btn]);
  }));

  if (!shown.length) list.replaceChildren(el('li', { class: 'muted', text: '沒有符合的個案。' }));
}

/* ---------------- 個案標頭 ---------------- */

function renderPatientHead(p) {
  const admin = el('dl', { class: 'admin-grid' }, [
    ...[
      ['批序', p.batch_no],
      ['床號', p.bed_no],
      ['住院日期', `${p.admission_date}（第 ${daysBetween(p.admission_date, today())} 天）`],
      ['主治醫師', p.attending],
      ['職能治療師', p.ot_therapist],
    ].flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v || '—' })]),
  ]);

  return el('div', { class: 'card' }, [
    el('div', { class: 'patient-head' }, [
      el('div', {}, [
        el('div', { class: 'name', text: p.name }),
        el('div', { class: 'dx', text: p.diagnosis || '' }),
      ]),
      el('span', { class: 'spacer' }),
      el('span', { class: 'tag', text: p.status || '在院' }),
      el('button', {
        class: 'btn ghost small',
        text: '編輯基本資料',
        onclick: () => openPatientModal(p),
      }),
    ]),
    state.showAdmin
      ? admin
      : el('p', { class: 'admin-hidden-note', text: '批序、床號、住院日期、主治醫師已存檔，預設不顯示。需要時請開啟右上角的「顯示行政欄位」。' }),
  ]);
}

/* ---------------- 分頁列 ---------------- */

function renderTabs(p) {
  const counts = {
    history: null,
    activity: rowsFor('activities', p.patient_id).length,
    cotes: rowsFor('cotes', p.patient_id).length + rowsFor('goals', p.patient_id).length,
    meeting: rowsFor('meetings', p.patient_id).length,
  };
  return el('div', { class: 'tabs', role: 'tablist' }, TABS.map((t) =>
    el('button', {
      type: 'button', role: 'tab',
      'aria-selected': String(t.id === state.tab),
      onclick: () => { state.tab = t.id; state.editingHistory = false; render(); },
    }, [t.label, counts[t.id] ? el('span', { class: 'badge', text: counts[t.id] }) : null])));
}

/* ---------------- 分頁一：病史 ---------------- */

function renderHistory(p) {
  const text = (state.data.notes || {})[p.patient_id] || '';
  const card = el('div', { class: 'card' });

  if (!state.editingHistory) {
    card.append(
      el('div', { class: 'history-toolbar' }, [
        el('span', { class: 'muted', text: `約 ${charCount(text)} 字` }),
        el('span', { class: 'spacer' }),
        el('button', {
          class: 'btn ghost small', text: '編輯',
          onclick: () => { state.editingHistory = true; render(); },
        }),
      ]),
      el('div', { class: 'history-view', html: renderMarkdown(text) || '<p class="muted">尚未填寫病史。</p>' }),
    );
    return card;
  }

  const ta = el('textarea', { class: 'editor' });
  ta.value = text;
  const counter = el('span', { class: 'muted', text: `約 ${charCount(text)} 字` });
  ta.addEventListener('input', () => { counter.textContent = `約 ${charCount(ta.value)} 字`; });

  card.append(
    el('div', { class: 'history-toolbar' }, [
      counter,
      el('span', { class: 'muted', text: '支援 # 標題、**粗體**、> 引言' }),
      el('span', { class: 'spacer' }),
      el('button', { class: 'btn ghost small', text: '取消', onclick: () => { state.editingHistory = false; render(); } }),
      el('button', {
        class: 'btn primary small', text: '儲存',
        onclick: async () => {
          try {
            await API.saveNote(p.patient_id, ta.value);
            state.data.notes[p.patient_id] = ta.value;
            state.editingHistory = false;
            hint('已儲存');
            render();
          } catch (e) { hint(e.message, true); }
        },
      }),
    ]),
    ta,
  );
  return card;
}

/* ---------------- 分頁二：活動表現 ---------------- */

function renderActivity(p) {
  const rows = rowsFor('activities', p.patient_id).sort(byDateDesc);
  const wrap = el('div', {});

  wrap.append(el('div', { class: 'section-head' }, [
    el('h3', { text: `活動參與紀錄（${rows.length} 筆）` }),
    el('button', {
      class: 'btn primary small', text: '＋ 新增一筆',
      onclick: () => openActivityModal({ patient_id: p.patient_id, date: today() }),
    }),
  ]));

  if (!rows.length) {
    wrap.append(el('p', { class: 'muted', text: '尚無活動紀錄。' }));
    return wrap;
  }

  wrap.append(el('div', { class: 'record-grid' }, rows.map((r) =>
    el('div', { class: 'record' }, [
      el('div', { class: 'record-head' }, [
        el('span', { class: 'title', text: r.activity_name }),
        el('span', { class: 'date', text: r.date }),
        el('span', { class: 'spacer' }),
        r.participation ? el('span', { class: 'chip neutral', text: r.participation }) : null,
      ]),
      el('p', { text: r.description }),
      splitList(r.tags).length
        ? el('div', { class: 'chips' }, splitList(r.tags).map((t) => el('span', { class: 'chip', text: t })))
        : null,
      el('div', { class: 'record-actions' }, [
        el('span', { class: 'spacer' }),
        el('button', { class: 'btn ghost small', text: '編輯', onclick: () => openActivityModal(r) }),
      ]),
    ]))));
  return wrap;
}

/* ---------------- 分頁三：COTES 與治療目標 ---------------- */

const DOMAINS = ['一般行為', '人際行為', '任務行為'];
const DOMAIN_COLOR = { '一般行為': 'var(--series-1)', '人際行為': 'var(--series-2)', '任務行為': 'var(--series-3)' };

function domainAverages(record, items) {
  const out = {};
  for (const d of DOMAINS) {
    const vals = items.filter((i) => i.domain === d)
      .map((i) => Number(record[i.item_code]))
      .filter((v) => Number.isFinite(v));
    out[d] = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  }
  return out;
}

function renderCotes(p) {
  const items = state.data.cotes_items || [];
  const recs = rowsFor('cotes', p.patient_id)
    .sort((a, b) => a.assess_date.localeCompare(b.assess_date));
  const wrap = el('div', {});

  wrap.append(el('div', { class: 'section-head' }, [
    el('h3', { text: `COTES 評估（${recs.length} 次）` }),
    el('button', {
      class: 'btn primary small', text: '＋ 新增評估',
      onclick: () => openCotesModal({ patient_id: p.patient_id, assess_date: today(), rater: p.ot_therapist }),
    }),
  ]));

  if (recs.length >= 2) wrap.append(buildCotesChart(recs, items));
  else if (recs.length === 1) wrap.append(el('p', { class: 'muted', text: '累積兩次以上評估後才會顯示趨勢圖。' }));

  if (recs.length) {
    wrap.append(el('div', { class: 'card', style: 'margin-top:14px' }, [
      el('h4', { style: 'font-size:14px;margin-bottom:8px', text: '各次評估明細（0 = 正常，4 = 極重度）' }),
      buildCotesTable(recs, items),
    ]));
  } else {
    wrap.append(el('p', { class: 'muted', text: '尚無 COTES 評估紀錄。' }));
  }

  wrap.append(renderGoals(p));
  return wrap;
}

function buildCotesTable(recs, items) {
  const head = el('tr', {}, [
    el('th', { text: '項目' }),
    ...recs.map((r) => el('th', { class: 'num', text: r.assess_date.slice(5) })),
  ]);
  const body = [];
  for (const d of DOMAINS) {
    body.push(el('tr', {}, [
      el('td', { style: `font-weight:600;color:${DOMAIN_COLOR[d]}`, text: `${d}（平均）` }),
      ...recs.map((r) => {
        const v = domainAverages(r, items)[d];
        return el('td', { class: 'num', style: 'font-weight:600',
          text: v === null ? '—' : v.toFixed(2) });
      }),
    ]));
    for (const it of items.filter((i) => i.domain === d)) {
      body.push(el('tr', {}, [
        el('td', { text: `　${it.item_code}　${it.label_zh}` }),
        ...recs.map((r) => {
          const v = r[it.item_code];
          return el('td', { class: 'num' }, [
            v === '' || v === undefined
              ? '—'
              : el('span', { class: `score s${v}`, text: v }),
          ]);
        }),
      ]));
    }
  }
  body.push(el('tr', {}, [
    el('td', { style: 'color:var(--text-muted)', text: '評分者／備註' }),
    ...recs.map((r) => el('td', { class: 'num', style: 'font-size:12px;color:var(--text-muted)',
      text: r.note || r.rater || '' })),
  ]));

  const table = el('table', { class: 'data' }, [
    el('thead', {}, [head]), el('tbody', {}, body),
  ]);
  const wrap = el('div', { class: 'table-wrap' }, [table]);
  wrap.append(el('p', { class: 'muted', style: 'margin-top:8px' },
    ['分數越低越好。需要修改題目內容時，請編輯 data/config/cotes_items.csv。']));
  return wrap;
}

/* 三個面向的平均分隨時間變化：折線圖 + 十字準星提示 */
function buildCotesChart(recs, items) {
  const W = 760, H = 250, M = { t: 14, r: 104, b: 32, l: 38 };
  const iw = W - M.l - M.r, ih = H - M.t - M.b;
  const x = (i) => M.l + (recs.length === 1 ? iw / 2 : (iw * i) / (recs.length - 1));
  const y = (v) => M.t + ih - (v / 4) * ih;

  const series = DOMAINS.map((d) => ({
    name: d,
    color: DOMAIN_COLOR[d],
    points: recs.map((r, i) => ({ i, v: domainAverages(r, items)[d], date: r.assess_date })),
  }));

  const svg = (tag, attrs = {}, kids = []) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== null) n.setAttribute(k, v);
    for (const c of [].concat(kids)) if (c) n.append(c);
    return n;
  };

  const g = [];
  // 淡格線與 y 軸刻度
  for (let v = 0; v <= 4; v++) {
    g.push(svg('line', { x1: M.l, x2: M.l + iw, y1: y(v), y2: y(v),
      stroke: 'var(--border)', 'stroke-width': 1 }));
    g.push(svg('text', { x: M.l - 8, y: y(v) + 4, 'text-anchor': 'end',
      fill: 'var(--text-muted)', 'font-size': 11 }, [document.createTextNode(String(v))]));
  }
  // x 軸日期
  recs.forEach((r, i) => {
    g.push(svg('text', { x: x(i), y: M.t + ih + 20, 'text-anchor': 'middle',
      fill: 'var(--text-muted)', 'font-size': 11 }, [document.createTextNode(r.assess_date.slice(5))]));
  });

  const crosshair = svg('line', { x1: 0, x2: 0, y1: M.t, y2: M.t + ih,
    stroke: 'var(--border-strong)', 'stroke-width': 1, opacity: 0 });
  g.push(crosshair);

  const labels = [];
  for (const s of series) {
    const pts = s.points.filter((p) => p.v !== null);
    if (pts.length > 1) {
      g.push(svg('path', {
        d: pts.map((p, k) => `${k ? 'L' : 'M'}${x(p.i)},${y(p.v)}`).join(' '),
        fill: 'none', stroke: s.color, 'stroke-width': 2,
        'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      }));
    }
    for (const p of pts) {
      g.push(svg('circle', { cx: x(p.i), cy: y(p.v), r: 4.5, fill: s.color,
        stroke: 'var(--surface-1)', 'stroke-width': 2 }));
    }
    const last = pts[pts.length - 1];
    if (last) labels.push({ y: y(last.v), x: x(last.i), text: `${s.name} ${last.v.toFixed(1)}` });
  }
  // 直接標示最後一點，讓辨識不只靠顏色。分數接近時標籤會疊在一起，先撐開再畫。
  labels.sort((a, b) => a.y - b.y);
  const GAP = 16;
  for (let k = 1; k < labels.length; k++) {
    if (labels[k].y - labels[k - 1].y < GAP) labels[k].y = labels[k - 1].y + GAP;
  }
  const overflow = labels.length && labels[labels.length - 1].y - (M.t + ih);
  if (overflow > 0) for (const l of labels) l.y -= overflow;
  for (const l of labels) {
    g.push(svg('text', { x: l.x + 10, y: l.y + 4, fill: 'var(--text-secondary)',
      'font-size': 12 }, [document.createTextNode(l.text)]));
  }

  const chart = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`,
    role: 'img', 'aria-label': 'COTES 三面向平均分數趨勢' }, g);

  const tip = el('div', { class: 'tooltip' });
  const wrap = el('div', { class: 'chart-wrap' }, [chart, tip]);

  chart.addEventListener('mousemove', (ev) => {
    const box = chart.getBoundingClientRect();
    const px = ((ev.clientX - box.left) / box.width) * W;
    let idx = 0, best = Infinity;
    recs.forEach((_, i) => { const d = Math.abs(x(i) - px); if (d < best) { best = d; idx = i; } });
    crosshair.setAttribute('opacity', 1);
    crosshair.setAttribute('x1', x(idx));
    crosshair.setAttribute('x2', x(idx));
    tip.innerHTML =
      `<div class="tt-date">${esc(recs[idx].assess_date)}${recs[idx].note ? '　' + esc(recs[idx].note) : ''}</div>` +
      series.map((s) => {
        const v = s.points[idx].v;
        return `<div class="tt-row"><i style="background:${s.color}"></i>${esc(s.name)}` +
               `<span class="tt-val">${v === null ? '—' : v.toFixed(2)}</span></div>`;
      }).join('');
    tip.style.opacity = 1;
    const left = (x(idx) / W) * box.width;
    tip.style.left = `${Math.min(Math.max(left + 12, 0), box.width - 170)}px`;
    tip.style.top = `${Math.max(ev.clientY - box.top - 60, 0)}px`;
  });
  chart.addEventListener('mouseleave', () => {
    tip.style.opacity = 0;
    crosshair.setAttribute('opacity', 0);
  });

  return el('div', { class: 'chart-card' }, [
    el('div', { class: 'chart-title', text: 'COTES 三面向平均分數趨勢' }),
    el('div', { class: 'chart-sub', text: '分數越低越好（0 = 正常，4 = 極重度）。曲線往下代表功能改善。' }),
    el('div', { class: 'legend' }, DOMAINS.map((d) =>
      el('span', {}, [el('i', { style: `background:${DOMAIN_COLOR[d]}` }), d]))),
    wrap,
  ]);
}

function renderGoals(p) {
  const rows = rowsFor('goals', p.patient_id);
  const order = { '短期': 0, '長期': 1 };
  rows.sort((a, b) => (order[a.term] ?? 9) - (order[b.term] ?? 9) || a.set_date.localeCompare(b.set_date));

  const statusChip = (s) => {
    const color = s === '已達成' ? 'var(--good)' : s === '部分達成' ? 'var(--warn)'
      : s === '終止' || s === '暫停' ? 'var(--text-muted)' : 'var(--accent)';
    return el('span', { class: 'chip neutral', style: `color:${color}`, text: s || '進行中' });
  };

  return el('div', { style: 'margin-top:22px' }, [
    el('div', { class: 'section-head' }, [
      el('h3', { text: `治療目標（${rows.length} 項）` }),
      el('button', {
        class: 'btn primary small', text: '＋ 新增目標',
        onclick: () => openGoalModal({ patient_id: p.patient_id, term: '短期', set_date: today(), status: '進行中' }),
      }),
    ]),
    rows.length
      ? el('div', { class: 'record-grid' }, rows.map((r) =>
          el('div', { class: 'record' }, [
            el('div', { class: 'record-head' }, [
              el('span', { class: 'chip', text: r.term }),
              statusChip(r.status),
              el('span', { class: 'spacer' }),
              el('span', { class: 'date', text: `${r.set_date} → ${r.target_date}` }),
            ]),
            el('p', { style: 'color:var(--text-primary)', text: r.content }),
            r.review_note ? el('p', { class: 'muted', text: r.review_note }) : null,
            el('div', { class: 'record-actions' }, [
              el('span', { class: 'spacer' }),
              el('button', { class: 'btn ghost small', text: '編輯', onclick: () => openGoalModal(r) }),
            ]),
          ])))
      : el('p', { class: 'muted', text: '尚未設定治療目標。' }),
  ]);
}

/* ---------------- 分頁四：跨團隊會議 ---------------- */

function renderMeeting(p) {
  const rows = rowsFor('meetings', p.patient_id).sort(byDateDesc);
  const opt = (state.data.options || {}).meeting || {};
  const wrap = el('div', {});

  wrap.append(el('div', { class: 'section-head' }, [
    el('h3', { text: `跨團隊會議紀錄（${rows.length} 次）` }),
    el('button', {
      class: 'btn primary small', text: '＋ 新增會議紀錄',
      onclick: () => openMeetingModal({ patient_id: p.patient_id, date: today() }),
    }),
  ]));

  if (!rows.length) {
    wrap.append(el('p', { class: 'muted', text: '尚無會議紀錄。' }));
    return wrap;
  }

  for (const r of rows) {
    wrap.append(el('div', { class: 'card', style: 'margin-bottom:12px' }, [
      el('div', { class: 'record-head' }, [
        el('span', { class: 'title', text: `會議紀錄　${r.date}` }),
        el('span', { class: 'spacer' }),
        el('button', { class: 'btn ghost small', text: '編輯', onclick: () => openMeetingModal(r) }),
      ]),
      el('dl', { class: 'admin-grid', style: 'border-top:0;padding-top:6px;margin-top:6px' }, [
        el('dt', { text: opt.motivation?.label || '參與動機程度' }), el('dd', { text: r.motivation || '—' }),
        el('dt', { text: opt.attention?.label || '注意力程度' }), el('dd', { text: r.attention || '—' }),
        el('dt', { text: opt.potential_level?.label || '復健潛能程度' }), el('dd', { text: r.potential_level || '—' }),
      ]),
      el('div', { style: 'margin-top:12px' }, [
        el('div', { class: 'muted', style: 'margin-bottom:5px',
          text: opt.potential_items?.label || '復健潛能項目' }),
        el('div', { class: 'chips' }, splitList(r.potential_items).map((t) => el('span', { class: 'chip', text: t }))),
      ]),
      el('div', { style: 'margin-top:12px' }, [
        el('div', { class: 'muted', style: 'margin-bottom:5px', text: `會議摘要（${charCount(r.summary)} 字）` }),
        el('p', { style: 'margin:0;font-size:14.5px;line-height:1.85', text: r.summary }),
      ]),
    ]));
  }
  return wrap;
}

/* ---------------- 對話框表單 ---------------- */

const modal = document.getElementById('modal');
const modalBody = document.getElementById('modalBody');
const modalTitle = document.getElementById('modalTitle');
const modalSave = document.getElementById('modalSave');
const modalDelete = document.getElementById('modalDelete');

function field(label, control, hintText) {
  return el('div', { class: 'field' }, [
    el('label', { class: 'flabel', text: label }),
    control,
    hintText ? el('div', { class: 'hint', text: hintText }) : null,
  ]);
}

function textInput(value, type = 'text') {
  const i = el('input', { type });
  i.value = value || '';
  return i;
}

function textArea(value, minChars, maxChars) {
  const t = el('textarea');
  t.value = value || '';
  const h = el('div', { class: 'hint' });
  const update = () => {
    const n = charCount(t.value);
    h.textContent = `${n} 字（建議 ${minChars} 至 ${maxChars} 字）`;
    h.classList.toggle('over', n > 0 && (n < minChars || n > maxChars));
  };
  t.addEventListener('input', update);
  update();
  return { node: el('div', {}, [t, h]), input: t };
}

/* 單選：現在用按鈕式選項，未來要改成別的呈現只要動這裡 */
function choiceGroup(name, choices, value, multi = false) {
  const wrap = el('div', { class: 'choice-row' });
  const selected = multi ? new Set(splitList(value)) : new Set([value]);
  for (const c of choices) {
    const input = el('input', { type: multi ? 'checkbox' : 'radio', name, value: c });
    input.checked = selected.has(c);
    wrap.append(el('label', { class: 'choice' }, [input, c]));
  }
  wrap.read = () => {
    const picked = [...wrap.querySelectorAll('input:checked')].map((i) => i.value);
    return multi ? picked.join('|') : (picked[0] || '');
  };
  return wrap;
}

function selectBox(choices, value) {
  const s = el('select', {});
  for (const c of choices) {
    const o = el('option', { value: c, text: c });
    if (c === value) o.selected = true;
    s.append(o);
  }
  return s;
}

function openModal({ title, body, onSave, onDelete }) {
  modalTitle.textContent = title;
  modalBody.replaceChildren(body);
  modalSave.onclick = async () => {
    try {
      await onSave();
      modal.close();
      hint('已儲存');
      await reload();
    } catch (e) { hint(e.message, true); }
  };
  modalDelete.hidden = !onDelete;
  modalDelete.onclick = async () => {
    if (!confirm('確定要刪除這筆紀錄嗎？此動作無法復原。')) return;
    try {
      await onDelete();
      modal.close();
      hint('已刪除');
      await reload();
    } catch (e) { hint(e.message, true); }
  };
  modal.showModal();
}

function openPatientModal(row) {
  const o = state.data.options || {};
  const f = {
    name: textInput(row.name),
    batch_no: textInput(row.batch_no),
    bed_no: textInput(row.bed_no),
    admission_date: textInput(row.admission_date, 'date'),
    attending: textInput(row.attending),
    ot_therapist: textInput(row.ot_therapist),
    diagnosis: textInput(row.diagnosis),
    status: selectBox(o.patient_status || ['在院', '出院'], row.status || '在院'),
  };
  const body = el('div', {}, [
    field('姓名', f.name),
    field('診斷', f.diagnosis),
    el('div', { class: 'two-col' }, [
      field('批序', f.batch_no, '格式為 I 加 7 碼數字，例如 I2500137'),
      field('床號', f.bed_no),
      field('住院日期', f.admission_date),
      field('狀態', f.status),
      field('主治醫師', f.attending),
      field('職能治療師', f.ot_therapist),
    ]),
  ]);
  openModal({
    title: row.patient_id ? `編輯：${row.name}` : '新增個案',
    body,
    onSave: () => API.saveRow('patients', {
      patient_id: row.patient_id || '',
      name: f.name.value.trim(),
      batch_no: f.batch_no.value.trim(),
      bed_no: f.bed_no.value.trim(),
      admission_date: f.admission_date.value,
      attending: f.attending.value.trim(),
      ot_therapist: f.ot_therapist.value.trim(),
      diagnosis: f.diagnosis.value.trim(),
      status: f.status.value,
      note: row.note || '',
    }),
    onDelete: row.patient_id ? () => API.deleteRow('patients', row.patient_id) : null,
  });
}

function openActivityModal(row) {
  const o = state.data.options || {};
  const date = textInput(row.date || today(), 'date');
  const name = textInput(row.activity_name);
  const part = choiceGroup('act-part', o.participation_levels || [], row.participation);
  const tags = choiceGroup('act-tags', o.activity_tags || [], row.tags, true);
  const desc = textArea(row.description, 30, 70);

  const body = el('div', {}, [
    el('div', { class: 'two-col' }, [field('日期', date), field('活動名稱', name)]),
    field('參與程度', part),
    field('表現描述', desc.node),
    field('表現標籤（勾選）', tags,
      '標籤選項可在 data/config/options.json 的 activity_tags 調整。未來若改為全勾選式紀錄，描述欄可留白。'),
  ]);

  openModal({
    title: row.activity_id ? '編輯活動紀錄' : '新增活動紀錄',
    body,
    onSave: () => API.saveRow('activities', {
      activity_id: row.activity_id || '',
      patient_id: row.patient_id,
      date: date.value,
      activity_name: name.value.trim(),
      description: desc.input.value.trim(),
      tags: tags.read(),
      participation: part.read(),
    }),
    onDelete: row.activity_id ? () => API.deleteRow('activities', row.activity_id) : null,
  });
}

function openCotesModal(row) {
  const items = state.data.cotes_items || [];
  const scale = (state.data.options || {}).cotes_scale || {};
  const levels = (scale.levels || []).map((l) => l.value);
  const date = textInput(row.assess_date || today(), 'date');
  const rater = textInput(row.rater);
  const note = textInput(row.note);
  const selects = {};

  const domainBlocks = DOMAINS.map((d) => {
    const list = items.filter((i) => i.domain === d);
    return el('div', { class: 'cotes-domain' }, [
      el('h4', { style: `color:${DOMAIN_COLOR[d]}`, text: `${d}（${list.length} 題）` }),
      el('div', { class: 'cotes-items' }, list.map((i) => {
        const s = selectBox(levels.length ? levels : ['0', '1', '2', '3', '4'], row[i.item_code] ?? '0');
        selects[i.item_code] = s;
        return el('label', { class: 'cotes-item' }, [
          el('span', { text: `${i.item_code}　${i.label_zh}` }), s,
        ]);
      })),
    ]);
  });

  const body = el('div', {}, [
    el('div', { class: 'two-col' }, [field('評估日期', date), field('評分者', rater)]),
    field('備註', note, '例如：初評、第 2 次複評'),
    el('p', { class: 'hint', style: 'margin-bottom:12px',
      text: scale.hint || '0 = 表現正常，4 = 障礙最嚴重。' }),
    ...domainBlocks,
  ]);

  openModal({
    title: row.cotes_id ? '編輯 COTES 評估' : '新增 COTES 評估',
    body,
    onSave: () => {
      const payload = {
        cotes_id: row.cotes_id || '', patient_id: row.patient_id,
        assess_date: date.value, rater: rater.value.trim(), note: note.value.trim(),
      };
      for (const [code, s] of Object.entries(selects)) payload[code] = s.value;
      return API.saveRow('cotes', payload);
    },
    onDelete: row.cotes_id ? () => API.deleteRow('cotes', row.cotes_id) : null,
  });
}

function openGoalModal(row) {
  const o = state.data.options || {};
  const term = choiceGroup('goal-term', o.goal_terms || ['短期', '長期'], row.term || '短期');
  const status = choiceGroup('goal-status', o.goal_status || ['進行中'], row.status || '進行中');
  const content = el('textarea');
  content.value = row.content || '';
  const setD = textInput(row.set_date || today(), 'date');
  const target = textInput(row.target_date, 'date');
  const review = el('textarea');
  review.value = row.review_note || '';

  const body = el('div', {}, [
    field('目標類型', term),
    field('目標內容', content, '建議寫成可觀察、可計次的行為，例如「每週出席三次治療活動」。'),
    el('div', { class: 'two-col' }, [field('設定日期', setD), field('預定檢核日期', target)]),
    field('目前狀態', status),
    field('檢核備註', review),
  ]);

  openModal({
    title: row.goal_id ? '編輯治療目標' : '新增治療目標',
    body,
    onSave: () => API.saveRow('goals', {
      goal_id: row.goal_id || '', patient_id: row.patient_id,
      term: term.read(), content: content.value.trim(),
      set_date: setD.value, target_date: target.value,
      status: status.read(), review_note: review.value.trim(),
    }),
    onDelete: row.goal_id ? () => API.deleteRow('goals', row.goal_id) : null,
  });
}

function openMeetingModal(row) {
  const m = (state.data.options || {}).meeting || {};
  const date = textInput(row.date || today(), 'date');
  const mo = choiceGroup('mt-mo', m.motivation?.choices || [], row.motivation);
  const at = choiceGroup('mt-at', m.attention?.choices || [], row.attention);
  const pl = choiceGroup('mt-pl', m.potential_level?.choices || [], row.potential_level);
  const pi = choiceGroup('mt-pi', m.potential_items?.choices || [], row.potential_items, true);
  const summary = textArea(row.summary, 100, 200);

  const body = el('div', {}, [
    field('會議日期', date),
    field(m.motivation?.label || '參與動機程度', mo),
    field(m.attention?.label || '注意力程度', at),
    field(m.potential_level?.label || '復健潛能程度', pl),
    field(m.potential_items?.label || '復健潛能項目（可複選）', pi),
    field('會議摘要', summary.node),
  ]);

  openModal({
    title: row.meeting_id ? '編輯會議紀錄' : '新增會議紀錄',
    body,
    onSave: () => API.saveRow('meetings', {
      meeting_id: row.meeting_id || '', patient_id: row.patient_id,
      date: date.value, motivation: mo.read(), attention: at.read(),
      potential_level: pl.read(), potential_items: pi.read(),
      summary: summary.input.value.trim(),
    }),
    onDelete: row.meeting_id ? () => API.deleteRow('meetings', row.meeting_id) : null,
  });
}

/* ---------------- 主繪製 ---------------- */

function render() {
  renderSidebar();
  const detail = document.getElementById('detail');
  const p = currentPatient();
  if (!p) {
    detail.replaceChildren(el('p', { class: 'empty', text: '請從左側選擇個案。' }));
    return;
  }
  const bodyByTab = {
    history: renderHistory, activity: renderActivity,
    cotes: renderCotes, meeting: renderMeeting,
  };
  detail.replaceChildren(
    renderPatientHead(p),
    renderTabs(p),
    bodyByTab[state.tab](p),
  );
}

async function reload() {
  state.data = await API.load();
  if (!currentPatient()) state.patientId = state.data.patients?.[0]?.patient_id || null;
  render();
}

/* ---------------- 啟動 ---------------- */

document.getElementById('searchBox').addEventListener('input', (e) => {
  state.search = e.target.value; renderSidebar();
});
document.getElementById('toggleAdmin').addEventListener('change', (e) => {
  state.showAdmin = e.target.checked;
  localStorage.setItem('cm.showAdmin', String(state.showAdmin));
  render();
});
document.getElementById('addPatientBtn').addEventListener('click', () => {
  openPatientModal({ status: '在院', admission_date: today() });
});
document.getElementById('themeBtn').addEventListener('click', () => {
  const now = document.documentElement.getAttribute('data-theme');
  const next = now === 'dark' ? 'light' : now === 'light' ? '' : 'dark';
  if (next) document.documentElement.setAttribute('data-theme', next);
  else document.documentElement.removeAttribute('data-theme');
  try { localStorage.setItem('cm.theme', next); } catch {}
});

(function init() {
  try {
    const t = localStorage.getItem('cm.theme');
    if (t) document.documentElement.setAttribute('data-theme', t);
    if (localStorage.getItem('cm.showAdmin') === 'true') {
      state.showAdmin = true;
      document.getElementById('toggleAdmin').checked = true;
    }
  } catch {}
  reload().catch((e) => {
    document.getElementById('detail').replaceChildren(
      el('p', { class: 'empty', text: `載入資料失敗：${e.message}。請確認 server.py 正在執行。` }));
  });
})();
