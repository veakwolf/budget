'use strict';

/* =========================================================
   Rozpočet – osobná appka na sledovanie výdavkov
   Dáta: lokálne v telefóne + synchronizácia s Google tabuľkou
   Výpočty (obdobia, tempo, pevné platby) sú v calc.js – rovnaké pre appku, widget aj Google skript.
   ========================================================= */

const C = BudgetCalc;
const KEY = 'rozpocet.v1';
const EVERY = { 1: 'mesačne', 2: 'každé 2 mesiace', 3: 'štvrťročne', 6: 'polročne', 12: 'ročne' };
const SOURCES = { applepay: 'Apple Pay', bmail: 'Tatra banka' };
const ICON_CHECK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const ICON_CROSS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

const eur = new Intl.NumberFormat('sk-SK', { style: 'currency', currency: 'EUR' });
const eur0 = new Intl.NumberFormat('sk-SK', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

/* ---------------- State ---------------- */

let S = load();
let M = model();
let ui = { tab: 'overview', month: M.currentPeriod(), filter: null, q: '', sub: null, showFilter: false };
let syncing = false;
let syncAgain = false;
let settingsDirty = false;
let settingsTimer = null;

function uid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

function load() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem(KEY)); } catch (e) { /* prázdne úložisko */ }
  if (!s || !s.settings) s = { tx: [], settings: C.clone(C.DEFAULT_SETTINGS), queue: [], conn: { url: '', token: '' }, lastSync: null };
  s.queue = Array.isArray(s.queue) ? s.queue : [];
  s.tx = (Array.isArray(s.tx) ? s.tx : []).map(C.normalizeTx);
  s.conn = s.conn || { url: '', token: '' };
  s.settings = C.normalizeSettings(s.settings, uid);
  return s;
}

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast('Nepodarilo sa uložiť v telefóne.'); }
}

function model() { return C.model(S, new Date()); }

/* ---------------- Helpers ---------------- */

const pad = C.pad;
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function color(c) { return /^#[0-9a-f]{3,8}$/i.test(c) || /^var\(--[a-z]+\)$/.test(c) ? c : '#9A9CC0'; }
function money(n) { return eur.format(Math.round(n * 100) / 100).replace('-', '−'); }
function money0(n) { return eur0.format(Math.round(n)).replace('-', '−'); }
function nowLocal() { return C.local(new Date()); }
function dayLabel(dateStr) {
  const diff = C.daysBetween(dateStr.slice(0, 10), C.ymd(new Date()));
  if (diff === 0) return 'Dnes';
  if (diff === 1) return 'Včera';
  return new Date(dateStr.slice(0, 10) + 'T12:00').toLocaleDateString('sk-SK', { weekday: 'long', day: 'numeric', month: 'long' });
}

/* ---------------- Sync ---------------- */

async function api(body) {
  // Bez hlavičky Content-Type (text/plain), aby prehliadač nerobil predbežný CORS dotaz, ktorý Google skript nevie.
  let res;
  try {
    res = await fetch(S.conn.url, {
      method: 'POST',
      body: JSON.stringify(Object.assign({}, body, { token: S.conn.token })),
      signal: AbortSignal.timeout ? AbortSignal.timeout(60000) : undefined
    });
  } catch (e) { throw new Error('Google skript neodpovedá.'); }
  if (!res.ok) throw new Error('Google skript odpovedal chybou ' + res.status + '.');
  const j = await res.json().catch(() => { throw new Error('Google skript nevrátil dáta. Skontroluj adresu a nasadenie.'); });
  if (!j.ok) throw new Error(j.error || 'Neznáma chyba servera.');
  return j;
}

function applyOp(op) {
  if (op.action === 'upsert') {
    const t = C.normalizeTx(op.tx);
    const i = S.tx.findIndex(x => x.id === t.id);
    if (i > -1) S.tx[i] = t; else S.tx.push(t);
  } else if (op.action === 'delete') {
    S.tx = S.tx.filter(t => t.id !== op.id);
  } else if (op.action === 'settings') {
    S.settings = C.normalizeSettings(op.settings, uid);
  }
}

function commit(ops) {
  ops = Array.isArray(ops) ? ops : [ops];
  for (const op of ops) {
    if (op.action === 'settings') { S.queue = S.queue.filter(o => o.action !== 'settings'); settingsDirty = false; clearTimeout(settingsTimer); }
    applyOp(op);
    S.queue.push(op);
  }
  save();
  render();
  sync();
}

function linkFixed(id, fixedId) {
  const links = S.settings.links;
  if ((links[id] || '') === (fixedId || '')) return false;
  if (fixedId) links[id] = fixedId; else delete links[id];
  return true;
}

function saveSettings() { commit({ action: 'settings', settings: C.clone(S.settings) }); }

async function sync(opts) {
  if (!S.conn.url || !S.conn.token) { setStatus('setup'); return; }
  if (syncing) { syncAgain = true; return; }
  // Pri prepínaní appiek netreba sťahovať všetko znova, ak sme to robili pred chvíľou.
  if (opts && opts.lazy && !S.queue.length && S.lastSync && Date.now() - S.lastSync < 20000) return;
  syncing = true;
  syncAgain = false;
  let ok = false;
  setStatus('busy');
  try {
    if (S.queue.length) {
      const ops = S.queue.slice();
      await api({ action: 'batch', ops });
      // Len odoslané: commit() mohol medzitým staré nastavenia v rade nahradiť novšími.
      S.queue = S.queue.filter(o => !ops.includes(o));
      save();
    }
    // Celá história raz za 6 hodín, inak len zmeny od poslednej synchronizácie (rýchlejšie, menej dát).
    const full = !S.serverNow || !S.tx.length || !S.lastFull || Date.now() - S.lastFull > 6 * 3600 * 1000;
    const req = full ? { action: 'all' } : { action: 'all', since: S.serverNow };
    // Pri otvorení appky (nie pri každom prepnutí) nech server najprv pozrie nové B-maily.
    if (!S.lastMail || Date.now() - S.lastMail > 60000) { req.mail = 1; S.lastMail = Date.now(); }
    const j = await api(req);
    const wasCurrent = ui.month === M.currentPeriod();
    if (j.delta) {
      const byId = new Map(S.tx.map(t => [t.id, t]));
      (j.deleted || []).forEach(id => byId.delete(String(id)));
      (j.tx || []).forEach(t => { const n = C.normalizeTx(t); byId.set(n.id, n); });
      S.tx = Array.from(byId.values());
    } else {
      S.tx = (Array.isArray(j.tx) ? j.tx : []).map(C.normalizeTx);
      S.lastFull = Date.now();
    }
    S.serverNow = j.now || null;
    // Ak práve píšeš v nastaveniach, nepremaž rozpísané zmeny verziou zo servera.
    if (j.settings && !settingsDirty) {
      S.settings = C.normalizeSettings(j.settings, uid);
      // Doplnené nastavenia pošli späť, nech ich vidí aj widget a skript.
      if (!(Number(j.settings.v) >= 2) && !S.queue.some(o => o.action === 'settings')) S.queue.push({ action: 'settings', settings: C.clone(S.settings) });
    }
    S.queue.forEach(applyOp); // zmeny urobené počas synchronizácie
    S.tx.forEach(t => { if (S.settings.links[t.id]) t.fixedId = S.settings.links[t.id]; });
    M = model();
    if (wasCurrent) ui.month = M.currentPeriod();
    S.lastSync = Date.now();
    save();
    ok = true;
    setStatus('ok');
  } catch (e) {
    setStatus('err', e.message);
  } finally {
    syncing = false;
    const a = document.activeElement;
    const typing = a && view.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT');
    if (!typing) render();
    // Čo pribudlo počas synchronizácie, pošli hneď, nie až pri ďalšom otvorení appky.
    if (ok && (syncAgain || S.queue.length)) sync();
  }
}

function setStatus(kind, msg) {
  const dot = document.getElementById('syncDot');
  const txt = document.getElementById('syncText');
  dot.className = 'dot';
  txt.title = '';
  if (kind === 'setup') { txt.textContent = 'Nepripojené'; }
  else if (kind === 'busy') { dot.classList.add('busy'); txt.textContent = 'Synchronizujem…'; }
  else if (kind === 'ok') {
    dot.classList.add('ok');
    const d = new Date(S.lastSync || Date.now());
    txt.textContent = S.queue.length ? 'Čaká na odoslanie' : 'Aktuálne ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  } else if (kind === 'err') {
    dot.classList.add('err');
    txt.textContent = navigator.onLine ? 'Chyba synchronizácie' : 'Offline';
    if (msg && navigator.onLine) txt.title = msg;
  }
}

/* ---------------- Rendering ---------------- */

const view = document.getElementById('view');
const ICON = {
  card: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M3 10.5h18"/></svg>',
  bank: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10l9-6 9 6M5 10v8M10 10v8M14 10v8M19 10v8M3 20h18"/></svg>',
  pen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4z"/></svg>',
  chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg>',
  filter: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M7 12h10M10 17h4"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/></svg>'
};
const SRC_ICON = { applepay: ICON.card, bmail: ICON.bank, manual: ICON.pen };

function dni(n) { return n + ' ' + (n === 1 ? 'deň' : n < 5 ? 'dni' : 'dní'); }
// „TESCO STORES SR“ → „Tesco Stores Sr“; bežný text nechá tak.
function pretty(s) {
  s = C.cleanMerchant(s);
  if (!s || /[a-záäčďéíĺľňóôŕšťúýž]/.test(s)) return s;
  return s.toLowerCase().replace(/(^|[\s.\-\/])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
}
function txTitle(t) {
  const cid = M.txCat(t);
  if (cid === 'pevne') { const fx = M.fixedFor(t); if (fx) return fx.name; }
  if (cid === 'sporenie' || t.category === 'sporenie') return t.amount < 0 ? 'Na sporiaci účet' : 'Zo sporiaceho účtu';
  if (cid === 'pozicka') return (t.amount < 0 ? 'Požičané: ' : 'Vrátené: ') + (pretty(t.merchant) || S.settings.loan.name);
  if (M.isSalary(t)) return 'Výplata';
  return pretty(t.merchant) || M.cat(cid).name;
}
function catOf(t) {
  const cid = M.txCat(t);
  if (cid === 'prijem') return { id: cid, name: 'Príjem', color: 'var(--mint)' };
  if (cid === 'pozicka') return { id: cid, name: t.amount < 0 ? 'Vráti sa' : 'Vrátené', color: '#6CC3CF' };
  const c = M.cat(cid);
  return { id: cid, name: M.isRefund(t) ? 'Vrátené · ' + c.name : c.name, color: c.color };
}

function render() {
  M = model();
  const cur = M.currentPeriod();
  if (ui.month > cur) ui.month = cur;
  const settings = ui.tab === 'settings';
  const p = ui.month.split('-').map(Number);
  document.getElementById('monthLabel').textContent = settings ? 'Nastavenia' : C.MONTHS[p[1] - 1] + (p[0] !== new Date().getFullYear() ? ' ' + p[0] : '');
  document.getElementById('monthRange').textContent = settings ? '' : M.monthLabel(ui.month);
  document.getElementById('prevMonth').hidden = settings;
  document.getElementById('nextMonth').hidden = settings;
  document.getElementById('nextMonth').disabled = ui.month >= cur;
  document.getElementById('gearBtn').classList.toggle('on', settings);
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === ui.tab));
  const overdue = M.dueList().some(s => s.state === 'overdue');
  document.querySelector('[data-tab="fixed"]').classList.toggle('alert', overdue);
  document.getElementById('addBtn').hidden = !(ui.tab === 'overview' || ui.tab === 'tx');
  // Otvorené rozbaľovacie položky (nastavenia) ostanú otvorené aj po prekreslení.
  const open = Array.from(view.querySelectorAll('details[open][data-k]')).map(d => d.dataset.k);
  const r = { overview: renderOverview, tx: renderTx, fixed: renderFixed, stats: renderStats, settings: renderSettings }[ui.tab];
  const q = document.activeElement && document.activeElement.id === 'search' ? document.activeElement.selectionStart : null;
  view.innerHTML = r();
  open.forEach(k => { const d = view.querySelector(`details[data-k="${CSS.escape(k)}"]`); if (d) d.open = true; });
  if (q != null) { const el = document.getElementById('search'); if (el) { el.focus(); el.setSelectionRange(q, q); } }
}

function dueBanner() {
  if (ui.month !== M.currentPeriod()) return '';
  const list = M.dueList().filter(s => s.state === 'overdue');
  if (!list.length) return '';
  return `<section class="alert-card">
    ${list.map(s => `<div class="alert-row">
      <span class="t"><b>${esc(s.f.name)} · ${money(s.f.amount)}</b><small>${esc(C.dueText(s))}</small></span>
      <button class="btn small" data-markpaid="${esc(s.f.id)}">Zaplatené</button></div>`).join('')}
  </section>`;
}

function renderOverview() {
  const d = M.monthData(ui.month);
  const isCur = ui.month === M.currentPeriod();
  if (!isCur) {
    const left = d.incomeLogged - d.fixed - d.variable - d.saved;
    return `${setupCard()}<section class="hero">
      <p class="label">${left < 0 ? 'Mesiac skončil v mínuse' : 'Na konci mesiaca ostalo'}</p>
      <p class="big${left < 0 ? ' neg' : ''}">${left < 0 ? '−' : ''}${money0(Math.abs(left))}</p>
      <div class="kv">${kv('Príjem', d.incomeLogged)}${kv('Pevné platby', d.fixed)}${kv('Sporenie', d.saved)}${kv('Výdavky', d.variable)}</div>
    </section>${envelopes(d, null)}`;
  }
  const acc = M.account();
  const pace = M.pace(ui.month);
  const waiting = M.waitingSalary(ui.month);
  if (!acc) {
    return `${setupCard()}${suggestBox()}${dueBanner()}
    <section class="hero">
      <p class="label">Na účte</p>
      <button class="acc-line empty" data-act="balance"><span>Zadaj stav účtu z aplikácie banky, ďalej sa bude počítať sám</span>${ICON.chev}</button>
    </section>${envelopes(d, pace)}`;
  }
  const goes = acc.fixedLeft + acc.saveLeft;
  const items = acc.unpaid.map(f => {
    const st = M.fixedStatus(f);
    return `<div class="goes-row"><span>${esc(f.name)}<small>${st.next ? (st.state === 'overdue' ? 'po splatnosti od ' : 'splatné ') + C.dmy(st.next) : ''}</small></span><b class="num">${money(M.fixedLeftIn(f, ui.month))}</b></div>`;
  });
  if (acc.saveLeft) items.push(`<div class="goes-row"><span>Sporenie<small>trvalý príkaz</small></span><b class="num">${money(acc.saveLeft)}</b></div>`);
  const all = pace.all && pace.frac < 1 && pace.all.state === 'ahead' ? pace.all : null;
  const neg = acc.now < 0;
  const owed = M.loanOwed();
  return `${setupCard()}${suggestBox()}${dueBanner()}
  <section class="hero">
    <button class="hero-btn" data-act="balance" aria-label="Upraviť stav účtu">
      <p class="label">Na účte</p>
      <p class="big${neg ? ' neg' : ''}">${neg ? '−' : ''}${money0(Math.abs(acc.now))}</p>
    </button>
    ${waiting ? `<p class="sub">Výplata mala prísť ${C.dmy(M.expectedEnd(ui.month))}, zatiaľ ju nevidím.</p>` : ''}
    ${all ? `<p class="note warn">Míňaš rýchlejšie, než je plán, o <b>${money0(all.diff)}</b>.</p>` : ''}
    <div class="acc-box">
      ${goes ? `<button data-act="toggle-goes" class="goes-head${ui.showGoes ? ' open' : ''}"><span>Do výplaty ešte odíde</span><span><b class="num">${money(goes)}</b>${ICON.chev}</span></button>
      ${ui.showGoes ? `<div class="goes-list">${items.join('')}</div>` : ''}` : '<div class="goes-head"><span>Všetky pevné platby sú zaplatené</span></div>'}
      ${owed > 0.009 ? `<button class="goes-head owed" data-act="loan-return"><span>${esc(S.settings.loan.name.charAt(0).toUpperCase() + S.settings.loan.name.slice(1))} ti má vrátiť</span><span><b class="num">${money(owed)}</b>${ICON.chev}</span></button>` : ''}
    </div>
  </section>
  ${envelopes(d, pace)}`;
}

function kv(k, v) { return `<div><span>${k}</span><b class="num">${money(v)}</b></div>`; }

function envelopes(d, pace) {
  const cats = S.settings.categories.filter(c => !C.NOT_SPENDING.includes(c.id));
  const list = cats.map((c, i) => {
    const spent = d.byCat[c.id] || 0;
    if (!c.limit && !spent) return null;
    const rem = c.limit - spent;
    const over = c.limit > 0 && spent > c.limit;
    const fill = c.limit ? Math.min(spent / c.limit * 100, 100) : 0;
    const p = pace && pace.frac > 0 && pace.frac < 1 ? pace.envs[c.id] : null;
    const ahead = !over && p && p.state === 'ahead';
    // Poradie: prečerpané, nad plánom, rozbehnuté, nedotknuté.
    const rank = over ? 0 : ahead ? 1 : spent > 0 ? 2 : 3;
    let small = '';
    if (over) small = `<small class="bad">prečerpané o ${money(-rem)}</small>`;
    else if (ahead) small = `<small class="warn">o ${money0(p.diff)} nad plánom k dnešku</small>`;
    const right = c.limit ? (over ? '−' + money(-rem) : money(rem)) : money(spent);
    // Čiarka plánu len pri obálke, v ktorej už niečo je.
    const marker = p && spent > 0 ? `<b style="left:${(pace.frac * 100).toFixed(1)}%"></b>` : '';
    const html = `<button class="env${rank === 3 ? ' idle' : ''}" data-env="${esc(c.id)}" style="--c:${color(over ? 'var(--coral)' : c.color)}">
      <span class="n">${esc(c.name)}</span>
      <span class="r num${over ? ' bad' : ''}">${right}</span>
      ${c.limit ? `<span class="bar"><i style="width:${fill.toFixed(1)}%"></i>${marker}</span>` : `<span class="nolimit">bez limitu</span>`}
      ${small}</button>`;
    return { rank, i, html };
  }).filter(Boolean).sort((a, b) => a.rank - b.rank || a.i - b.i);
  if (!list.length) return `<p class="hint pad">Nastav limity obálok v Nastaveniach.</p>`;
  return `<div class="section-h"><h2>Obálky</h2></div>
  <div class="list">${list.map(x => x.html).join('')}</div>`;
}

function setupCard() {
  if (S.conn.url) return '';
  return `<div class="card"><h2>Pripoj Google tabuľku</h2>
    <p>Kým nie je pripojená, platby sa ukladajú len v tomto telefóne a nič sa nezapisuje automaticky.</p>
    <button class="btn primary" data-go="settings" data-sub="conn">Pripojiť</button></div>`;
}

function suggestBox() {
  const list = M.suggestions();
  if (!list.length) return '';
  return `<section class="card sugg"><h2>Potvrď ${list.length === 1 ? 'návrh' : list.length < 5 ? list.length + ' návrhy' : list.length + ' návrhov'}</h2>${list.slice(0, 3).map(g => {
    const text = g.type === 'fixed'
      ? `<b>${esc(pretty(g.tx.merchant) || 'Platba')} · ${money(-g.tx.amount)}</b><small>${C.dmy(g.tx.date)} · je to ${esc(g.f.name)}?</small>`
      : `<b>${esc(pretty(g.name))} · ${money(g.amount)}</b><small>už ${g.count} mesiace po sebe · pridať k pevným platbám?</small>`;
    return `<div class="sugg-row"><span class="t">${text}</span><span class="sbtn">
      <button class="btn small" data-sugg-no="${esc(g.id)}">Nie</button>
      <button class="btn small primary" data-sugg-yes="${esc(g.id)}">Áno</button></span></div>`;
  }).join('')}</section>`;
}

function suggestAction(id, yes) {
  const g = M.suggestions().find(x => x.id === id);
  if (!g) return;
  const ops = [];
  let msg = 'Dobre, už sa nebudem pýtať';
  if (yes && g.type === 'fixed') {
    ops.push({ action: 'upsert', tx: C.normalizeTx(Object.assign({}, g.tx, { fixedId: g.f.id, category: 'pevne' })) });
    linkFixed(g.tx.id, g.f.id);
    msg = learn(g.tx.merchant, 'pevne', g.f.id) || `Odškrtnuté: ${g.f.name}`;
  } else if (yes && g.type === 'sub') {
    S.settings.fixed.push({ id: uid(), name: pretty(g.name), amount: g.amount, keywords: [g.key], day: g.day, every: 1, remind: true, auto: false });
    msg = `${pretty(g.name)} pridané k pevným platbám`;
  } else {
    S.settings.ignored.push(g.id);
  }
  ops.push({ action: 'settings', settings: C.clone(S.settings) });
  commit(ops);
  toast(msg);
}

function bars(rows, max) {
  return rows.map(r => `<div class="bar-row"><span class="bl">${esc(r.label)}</span>
    <span class="bt"><i style="width:${max ? Math.max(0, Math.min(100, r.value / max * 100)).toFixed(1) : 0}%;background:${color(r.color || 'var(--amber)')}"></i></span>
    <span class="bv num">${money0(r.value)}</span></div>`).join('');
}

function renderStats() {
  const key = ui.month;
  const d = M.monthData(key);
  const isCur = key === M.currentPeriod();
  const hist = M.history(key, 6);
  const shortLabel = k => C.MONTHS[Number(k.slice(5, 7)) - 1].slice(0, 3);
  const prev = hist.filter(h => h.key !== key);
  const cur = hist.find(h => h.key === key);
  const scale = isCur ? M.pace(key).frac || 1 : 1;
  const income = Math.max(d.incomeLogged, isCur ? d.incomeExpected : 0);
  const left = income - d.fixed - d.saving - d.variable;

  const sum = `<div class="card sumcard">
    ${kv('Príjem' + (isCur && d.incomeLogged < d.incomeExpected ? ' (očakávaný)' : ''), income)}
    ${kv('Pevné platby', -d.fixed)}${kv('Sporenie', -(isCur ? d.saving : d.saved))}${kv('Výdavky', -d.variable)}
    <div class="total"><span>${isCur ? 'Ostáva' : 'Ostalo'}</span><b class="num${left < 0 ? ' bad' : ''}">${money(left)}</b></div></div>`;

  const cats = S.settings.categories.filter(c => !C.NOT_SPENDING.includes(c.id)).map(c => {
    const now = cur ? cur.byCat[c.id] || 0 : 0;
    const avg = prev.length ? prev.reduce((a, h) => a + (h.byCat[c.id] || 0), 0) / prev.length : 0;
    return { c, now, avg, diff: now - avg * scale };
  }).filter(x => x.now > 0.5 || x.avg > 0.5);
  const catHtml = cats.map(x => {
    const dd = Math.round(x.diff);
    const cls = !prev.length || Math.abs(dd) < 3 ? '' : dd > 0 ? ' bad' : ' good';
    const txt = !prev.length ? '' : Math.abs(dd) < 3 ? 'ako zvyčajne' : (dd > 0 ? '+' : '−') + money0(Math.abs(dd)) + ' oproti priemeru';
    return `<div class="cmp-row" style="--c:${color(x.c.color)}"><span class="n">${esc(x.c.name)}</span><span class="num">${money0(x.now)}</span>
      ${txt ? `<small class="${cls}">${txt}</small>` : ''}</div>`;
  }).join('');

  const top = M.topMerchants(key, 5).map(t => Object.assign({}, t, { name: pretty(t.name) }));
  const goal = S.settings.reserve.monthly;
  const saved = M.savedIn(key);
  const res = M.reserve();
  const avgSaved = prev.length ? prev.reduce((a, h) => a + h.saved, 0) / prev.length : null;

  return `<div class="section-h"><h2>Mesiac v číslach</h2></div>${sum}
  ${hist.length > 1 ? `<div class="section-h"><h2>Výdavky po mesiacoch</h2><span>bez pevných platieb</span></div>
  <div class="card">${bars(hist.map(h => ({ label: shortLabel(h.key), value: h.variable, color: h.key === key ? 'var(--amber)' : 'var(--muted)' })), Math.max(1, ...hist.map(h => h.variable)))}</div>` : ''}
  ${catHtml ? `<div class="section-h"><h2>Kategórie</h2><span>${prev.length ? (isCur ? 'k dnešku, ' : '') + 'priemer ' + prev.length + ' mes.' : ''}</span></div><div class="list">${catHtml}</div>` : ''}
  ${top.length ? `<div class="section-h"><h2>Kde míňaš najviac</h2></div><div class="card">${bars(top.map(t => ({ label: t.name + (t.count > 1 ? ' ' + t.count + '×' : ''), value: t.sum })), Math.max(1, ...top.map(t => t.sum)))}</div>` : ''}
  <div class="section-h"><h2>Sporenie</h2></div>
  <div class="card stat3">
    <div><span>Tento mesiac</span><b class="num${goal && saved >= goal ? ' good' : ''}">${money0(saved)}</b>${goal ? `<small>z ${money0(goal)}</small>` : ''}</div>
    <div><span>Priemer</span><b class="num">${avgSaved != null ? money0(avgSaved) : '–'}</b><small>mesačne</small></div>
    <div><span>Sporiaci účet</span><b class="num">${res ? money0(res.balance) : '–'}</b>${res ? '' : '<small><button class="link" data-go="settings" data-sub="money">zadať</button></small>'}</div>
  </div>`;
}

function renderTx() {
  const d = M.monthData(ui.month);
  const q = C.norm(ui.q).trim();
  let tx = (q ? S.tx : d.tx).slice().sort((a, b) => b.date.localeCompare(a.date));
  if (q) tx = tx.filter(t => C.norm(t.merchant + ' ' + txTitle(t) + ' ' + t.note + ' ' + catOf(t).name + ' ' + String(Math.abs(t.amount)).replace('.', ',')).includes(q));
  if (ui.filter) tx = tx.filter(t => M.txCat(t) === ui.filter);
  const fcat = ui.filter ? (ui.filter === 'prijem' ? { name: 'Príjmy' } : M.cat(ui.filter)) : null;
  const chipList = S.settings.categories.concat([{ id: 'prijem', name: 'Príjmy', color: 'var(--mint)' }]);
  const chips = ui.showFilter ? `<div class="chips">${chipList.map(c => `<button class="chip${ui.filter === c.id ? ' on' : ''}" style="--c:${color(c.color)}" data-filter="${esc(c.id)}">${esc(c.name)}</button>`).join('')}</div>` : '';
  const top = `<div class="searchbar"><label class="search">${ICON.search}<input id="search" type="search" placeholder="Hľadať v celej histórii" value="${esc(ui.q)}" autocomplete="off"></label>
    <button class="icon-btn sq${ui.showFilter || ui.filter ? ' on' : ''}" data-act="toggle-filter" aria-label="Filter">${ICON.filter}</button></div>
    ${fcat ? `<div class="active-filter">Len: <b>${esc(fcat.name)}</b> <button class="link" data-filter="">zrušiť</button></div>` : ''}${chips}`;

  if (!tx.length) {
    return `${top}<div class="empty"><b>${q ? 'Nič som nenašiel' : 'Zatiaľ žiadne platby'}</b>
      ${q || ui.filter ? '' : 'Platby cez Apple Pay a z B-mailov sa sem zapíšu samy.'}</div>`;
  }
  const groups = {};
  tx.forEach(t => { const k = t.date.slice(0, 10); (groups[k] = groups[k] || []).push(t); });
  const html = Object.keys(groups).map(k => {
    const rows = groups[k];
    const daySum = rows.filter(t => t.amount < 0 && !C.NOT_SPENDING.includes(M.txCat(t))).reduce((a, t) => a - t.amount, 0);
    return `<div class="day"><span>${esc(q ? C.dmy(k) + ' ' + k.slice(0, 4) : dayLabel(k))}</span><span class="num">${daySum ? money(daySum) : ''}</span></div>
      <div class="list">${rows.map(t => {
        const c = catOf(t);
        const time = t.date.slice(11, 16);
        const meta = [c.name, time !== '00:00' ? time : ''].filter(Boolean).join(' · ');
        return `<button class="row${t.amount > 0 ? ' plus' : ''}" data-tx="${esc(t.id)}" style="--c:${color(c.color)}">
          <span class="c"></span>
          <span class="t"><b>${esc(txTitle(t))}</b><small>${SRC_ICON[t.source] ? `<i class="src">${SRC_ICON[t.source]}</i>` : ''}${esc(meta)}${t.note && !/^(platba|tpp)\s/i.test(t.note) ? ' · ' + esc(t.note) : ''}</small></span>
          <span class="a num${t.amount > 0 ? ' in' : ''}">${t.amount > 0 ? '+' : ''}${money(t.amount)}</span></button>`;
      }).join('')}</div>`;
  }).join('');
  const sum = q ? `<p class="hint pad">Nájdené ${tx.length} · spolu ${money(tx.reduce((a, t) => a + t.amount, 0))}</p>` : '';
  return `${top}${sum}${html}`;
}

function renderFixed() {
  const f = S.settings.fixed;
  if (!f.length) return `<div class="empty"><b>Žiadne pevné platby</b>Pridaj nájom, telefón a podobne.<br><br><button class="btn primary" data-go="settings" data-sub="fixed">Pridať</button></div>`;
  const isCur = ui.month === M.currentPeriod();
  const d = M.monthData(ui.month);
  const items = f.map(x => {
    const paid = M.paidInPeriod(x, ui.month);
    const st = M.fixedStatus(x);
    const counted = d.fixedItems.includes(x);
    let line, cls = '';
    if (paid) line = C.dmy(paid.date) + (paid.tx ? (SOURCES[paid.tx.source] ? ' · ' + SOURCES[paid.tx.source] : '') : paid.auto ? ' · strhla banka' : ' · odškrtnuté ručne');
    else if (isCur) {
      line = C.dueText(st);
      if (st.state === 'overdue') cls = ' late';
      else if (st.state === 'soon') cls = ' soon';
      if (x.every > 1) line += ' · ' + EVERY[x.every];
    } else line = counted ? 'platba sa nenašla' : 'v tomto mesiaci nebola splatná';
    const html = `<button class="check${cls}${paid ? ' done' : ''}" data-paid="${esc(x.id)}" aria-pressed="${!!paid}">
      <span class="box">${paid ? ICON_CHECK : ''}</span><span class="nm">${esc(x.name)}<small>${esc(line)}</small></span><span class="am num">${money(paid && paid.tx ? -paid.tx.amount : M.fixedAmt(x))}</span></button>`;
    return { x, paid, counted, st, html };
  });
  const relevant = items.filter(i => i.counted || i.paid);
  const amt = i => i.paid && i.paid.tx ? -i.paid.tx.amount : M.fixedAmt(i.x);
  const total = relevant.reduce((a, i) => a + amt(i), 0);
  const done = items.filter(i => i.paid).reduce((a, i) => a + amt(i), 0);
  const waiting = items.filter(i => !i.paid && (i.counted || isCur)).sort((a, b) => (a.st.daysTo == null ? 99 : a.st.daysTo) - (b.st.daysTo == null ? 99 : b.st.daysTo));
  const paidList = items.filter(i => i.paid);
  return `<section class="hero small">
    <p class="label">Zaplatené</p>
    <p class="big">${money0(done)} <span>z ${money0(total)}</span></p>
    <span class="bar wide"><i style="width:${total ? (done / total * 100).toFixed(1) : 0}%;background:var(--mint)"></i></span>
  </section>
  ${waiting.length ? `<div class="section-h"><h2>Čaká na platbu</h2><span>${waiting.length}</span></div><div class="list">${waiting.map(i => i.html).join('')}</div>` : ''}
  ${paidList.length ? `<details class="fold" data-k="paid"${waiting.length ? '' : ' open'}><summary class="section-h"><h2>Zaplatené</h2><span>${paidList.length} ${ICON.chev}</span></summary>
    <div class="list">${paidList.map(i => i.html).join('')}</div></details>` : ''}
  <p class="hint pad">Platby sa odškrtnú samy podľa B-mailu alebo Apple Pay. Ťuknutím odškrtneš ručne.</p>`;
}

/* ---------------- Nastavenia ---------------- */

const SUBS = {
  cats: 'Obálky a limity', fixed: 'Pevné platby', income: 'Príjem a výplata', money: 'Účet a sporenie', conn: 'Pripojenie a záloha'
};

function renderSettings() {
  const s = S.settings;
  if (!ui.sub) {
    const acc = M.account();
    const rows = [
      ['cats', `${s.categories.filter(c => !C.NOT_SPENDING.includes(c.id) && c.limit > 0).length} obálok · ${money0(s.categories.reduce((a, c) => a + (C.NOT_SPENDING.includes(c.id) ? 0 : c.limit || 0), 0))} mesačne`],
      ['fixed', `${s.fixed.length} platieb · ${money0(s.fixed.reduce((a, x) => a + x.amount, 0))} mesačne`],
      ['income', `${money0(s.income.reduce((a, x) => a + x.amount, 0))} mesačne`],
      ['money', `${acc ? 'účet ' + money0(acc.now) + ' · ' : ''}sporenie ${money0(s.reserve.monthly)} mesačne`],
      ['conn', S.conn.url ? (S.lastSync ? 'synchronizované ' + new Date(S.lastSync).toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'pripojené') : 'nepripojené']
    ];
    return `<div class="list menu">${rows.map(r => `<button class="menu-row" data-sub="${r[0]}"><span><b>${SUBS[r[0]]}</b><small>${esc(r[1])}</small></span>${ICON.chev}</button>`).join('')}</div>`;
  }
  const head = `<button class="back" data-sub="">${ICON.back}Späť</button><h2 class="sub-h">${SUBS[ui.sub]}</h2>`;
  return head + ({ cats: setCats, fixed: setFixed, income: setIncome, money: setMoney, conn: setConn }[ui.sub])();
}

function setCats() {
  const s = S.settings;
  const rows = s.categories.filter(c => !C.NOT_SPENDING.includes(c.id)).map(c => `
    <details class="item" data-k="c-${esc(c.id)}" style="--c:${color(c.color)}">
      <summary><span class="dot"></span><span class="nm">${esc(c.name)}</span><span class="num muted">${c.limit ? money0(c.limit) : 'bez limitu'}</span>${ICON.chev}</summary>
      <div class="item-body">
        <label class="field"><span>Názov</span><input class="input" value="${esc(c.name)}" data-cat-name="${esc(c.id)}"></label>
        <label class="field"><span>Mesačný limit (€)</span><input class="input" inputmode="decimal" value="${c.limit ? String(c.limit).replace('.', ',') : ''}" placeholder="bez limitu" data-cat-limit="${esc(c.id)}"></label>
        <label class="field"><span>Obchody (podľa nich sa platba zaradí, oddelené čiarkou)</span><textarea class="input" rows="2" data-cat-kw="${esc(c.id)}">${esc(c.keywords.join(', '))}</textarea></label>
        ${c.id === 'ostatne' ? '' : `<button class="btn small danger" data-cat-del="${esc(c.id)}">Odstrániť obálku</button>`}
      </div></details>`).join('');
  return `<p class="hint">Keď platbe zmeníš kategóriu, appka si obchod zapamätá sama.</p>
  <div class="list">${rows}</div>
  <div class="btns mt"><button class="btn small" data-act="add-cat">Pridať obálku</button></div>`;
}

function setFixed() {
  const s = S.settings;
  const rows = s.fixed.map(x => `
    <details class="item" data-k="f-${esc(x.id)}">
      <summary><span class="nm">${esc(x.name)}<small>${x.auto ? 'strháva banka · ' : ''}${x.day ? (x.day >= 28 && x.auto ? 'koniec mesiaca' : x.day + '. deň') : 'bez dňa'}${x.every > 1 ? ' · ' + EVERY[x.every] : ''}</small></span><span class="num">${money(x.amount)}</span>${ICON.chev}</summary>
      <div class="item-body">
        <div class="two">
          <label class="field"><span>Názov</span><input class="input" value="${esc(x.name)}" data-fix-name="${esc(x.id)}"></label>
          <label class="field"><span>Suma (€)</span><input class="input" inputmode="decimal" value="${x.amount ? String(x.amount).replace('.', ',') : ''}" data-fix-amt="${esc(x.id)}"></label>
        </div>
        <label class="field"><span>Text z platby (príjemca, obchod alebo číslo účtu)</span><input class="input" value="${esc(x.keywords.join(', '))}" placeholder="napr. orange" data-fix-kw="${esc(x.id)}"></label>
        <div class="two">
          <label class="field"><span>Deň splatnosti</span><input class="input" inputmode="numeric" value="${x.day || ''}" placeholder="–" data-fix-day="${esc(x.id)}"></label>
          <label class="field"><span>Ako často</span><select class="input" data-fix-every="${esc(x.id)}">
            ${Object.keys(EVERY).map(k => `<option value="${k}"${Number(k) === x.every ? ' selected' : ''}>${EVERY[k]}</option>`).join('')}</select></label>
        </div>
        <label class="tick"><input type="checkbox" data-fix-remind="${esc(x.id)}"${x.remind ? ' checked' : ''}> Upozorniť, keď nepríde</label>
        <label class="tick"><input type="checkbox" data-fix-auto="${esc(x.id)}"${x.auto ? ' checked' : ''}> Strháva banka sama (bez B-mailu)</label>
        <button class="btn small danger" data-fix-del="${esc(x.id)}">Odstrániť</button>
      </div></details>`).join('');
  return `<div class="list">${rows || '<p class="hint pad">Zatiaľ žiadne.</p>'}</div>
  <div class="btns mt"><button class="btn small" data-act="add-fix">Pridať pevnú platbu</button></div>
  <label class="field mt"><span>Pripomienky nezaplatených posielať od dňa v mesiaci</span>
    <input class="input short" inputmode="numeric" value="${s.remindDay}" data-remindday></label>
  <p class="hint">Raz za mesiac e-mailom a notifikáciou, len ak je niečo po splatnosti alebo splatné do 7 dní.</p>`;
}

function setIncome() {
  const s = S.settings;
  const rows = s.income.map(x => `<div class="inc-row">
      <input class="input" value="${esc(x.name)}" data-inc-name="${esc(x.id)}" aria-label="Názov">
      <input class="input num" inputmode="decimal" value="${x.amount ? String(x.amount).replace('.', ',') : ''}" data-inc-amt="${esc(x.id)}" aria-label="Suma">
      <button class="del" data-inc-del="${esc(x.id)}" aria-label="Odstrániť">${ICON_CROSS}</button></div>`).join('');
  return `<p class="hint">Očakávaný príjem. Použije sa, kým skutočný príjem nepríde.</p>
  ${rows}
  <div class="btns"><button class="btn small" data-act="add-inc">Pridať príjem</button></div>
  <label class="field mt"><span>Výplata prichádza od (text z platby, podľa neho začne nový mesiac)</span>
    <input class="input" value="${esc(s.salaryFrom)}" data-salaryfrom></label>
  <details class="adv" data-k="adv"><summary>Pokročilé ${ICON.chev}</summary>
    <label class="field"><span>Nový mesiac začne aj pri inom príjme aspoň (€)</span>
      <input class="input short" inputmode="decimal" value="${String(s.salaryMin).replace('.', ',')}" data-salarymin></label>
    <label class="field"><span>Náhradný deň výplaty, keď výplata nepríde</span>
      <input class="input short" inputmode="numeric" value="${s.payday}" data-payday></label>
  </details>`;
}

function setMoney() {
  const s = S.settings;
  const acc = M.account();
  const res = M.reserve();
  const sav = s.categories.find(c => c.id === 'sporenie');
  return `<div class="card">
    <h2>Bežný účet${acc ? ' · ' + money(acc.now) : ''}</h2>
    <p>${acc ? `Zadané ${C.dmy(acc.at)} o ${acc.at.slice(11, 16)}, odvtedy sa počíta z platieb.` : 'Zadaj zostatok z aplikácie banky, ďalej sa počíta sám.'}</p>
    <button class="btn small" data-act="balance">${acc ? 'Upraviť stav' : 'Zadať stav'}</button></div>
  <label class="field mt"><span>Každý mesiac odložiť aspoň (€)</span>
    <input class="input short" inputmode="decimal" value="${s.reserve.monthly ? String(s.reserve.monthly).replace('.', ',') : ''}" data-resgoal></label>
  <p class="hint">Táto suma sa odpočíta z peňazí na míňanie hneď od začiatku mesiaca.</p>
  <label class="field mt"><span>Trvalý príkaz na sporenie chodí dňa (prázdne = nemám)</span>
    <input class="input short" inputmode="numeric" value="${s.reserve.day || ''}" data-resday></label>
  <p class="hint">B-mail o presune na vlastný sporiaci účet banka neposiela, preto ho appka v tento deň započíta sama.</p>
  <label class="field mt"><span>Na sporiacom účte teraz (€)${res ? ' · zadané ' + C.dmy(res.from) : ''}</span>
    <input class="input short" inputmode="decimal" value="${s.reserve.from ? String(s.reserve.start).replace('.', ',') : ''}" data-resstart></label>
  <div class="section-h"><h2>Požičiavanie</h2></div>
  <p class="hint">Platby na toto meno nad zvolenú sumu sa nerátajú do výdavkov, ale ako požičané. Keď ti peniaze vráti, odpočítajú sa.</p>
  <div class="two">
    <label class="field"><span>Meno v platbe</span><input class="input" value="${esc(s.loan.keyword)}" data-loankw></label>
    <label class="field"><span>Od sumy (€)</span><input class="input" inputmode="decimal" value="${String(s.loan.min).replace('.', ',')}" data-loanmin></label>
  </div>
  ${sav ? `<label class="field mt"><span>Presuny na sporenie spoznám podľa (napr. číslo sporiaceho účtu)</span>
    <input class="input" value="${esc(sav.keywords.join(', '))}" data-cat-kw="sporenie"></label>` : ''}`;
}

function setConn() {
  return `<label class="field"><span>Adresa webovej aplikácie z Google skriptu</span>
    <input class="input" id="connUrl" value="${esc(S.conn.url)}" placeholder="https://script.google.com/macros/s/…/exec" autocapitalize="off" spellcheck="false"></label>
  <label class="field"><span>Kľúč</span>
    <input class="input" id="connToken" type="password" value="${esc(S.conn.token)}" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
  <div class="btns"><button class="btn primary" data-act="connect">Uložiť a pripojiť</button><button class="btn" data-act="sync">Synchronizovať</button></div>
  <div class="section-h"><h2>Záloha</h2></div>
  <div class="btns"><button class="btn small" data-act="export">Exportovať dáta</button><button class="btn small" data-act="import">Obnoviť zo zálohy</button></div>
  <input type="file" id="importFile" accept="application/json,.json" hidden>
  <p class="hint mt">Platieb v telefóne: ${S.tx.length} · čaká na odoslanie: ${S.queue.length}</p>`;
}

/* ---------------- Add / edit sheet ---------------- */

const wrap = document.getElementById('sheetWrap');
const sheet = document.getElementById('sheet');
let editing = null;
let asking = null;

// Okno na jednu sumu (stav účtu, vrátená pôžička) s číselnou klávesnicou.
function askAmount({ title, hint, value, onSave }) {
  asking = onSave;
  sheet.innerHTML = `<div class="grab"></div>
    <h2>${esc(title)}</h2>
    <input class="amount-in" id="fAsk" inputmode="decimal" placeholder="0,00" value="${esc(value)}" aria-label="Suma">
    <p class="amount-cur">eur</p>
    <p class="hint">${esc(hint)}</p>
    <div class="btns"><button type="button" class="btn" data-close>Zrušiť</button><button type="submit" class="btn primary">Uložiť</button></div>`;
  sheet.style.transform = '';
  wrap.hidden = false;
  document.getElementById('fAsk').select();
}

// Obchody, kde za posledné tri mesiace platíš najčastejšie.
function frequentShops() {
  const since = C.addMonths(M.today, -3);
  const shops = {};
  M.tx.forEach(t => {
    const key = C.merchantKey(t.merchant), cat = M.txCat(t);
    if (!key || /^\d/.test(key) || t.amount >= 0 || t.date < since || C.NOT_SPENDING.includes(cat)) return;
    const s = shops[key] = shops[key] || { count: 0, date: '' };
    s.count++;
    if (t.date > s.date) Object.assign(s, { date: t.date, cat, name: pretty(t.merchant).split(' ').slice(0, 2).join(' ') });
  });
  return Object.values(shops).sort((a, b) => b.count - a.count || b.date.localeCompare(a.date)).slice(0, 5);
}

function openSheet(tx) {
  const isNew = !tx;
  editing = tx ? C.clone(tx) : { id: uid(), date: nowLocal(), amount: 0, merchant: '', category: '', note: '', source: 'manual' };
  editing.picked = false;
  const fx = tx ? M.fixedFor(tx) : null;
  const cid = tx ? M.txCat(tx) : null;
  editing.type = fx ? 'fixed' : cid === 'sporenie' ? 'savings' : 'normal';
  editing.category = tx ? (C.NOT_SPENDING.includes(cid) || cid === 'prijem' ? M.guessCategory(tx.merchant) : cid) : (ui.filter && !C.NOT_SPENDING.includes(ui.filter) && ui.filter !== 'prijem' ? ui.filter : 'potraviny');
  editing.fixedPick = fx ? fx.id : (S.settings.fixed[0] || {}).id || '';
  const income = tx ? tx.amount > 0 : ui.filter === 'prijem';
  const spendCats = S.settings.categories.filter(c => !C.NOT_SPENDING.includes(c.id));
  const shops = isNew && !income ? frequentShops() : [];
  sheet.innerHTML = `<div class="grab"></div>
    <h2>${isNew ? 'Nová platba' : 'Platba'}</h2>
    <div class="seg" data-seg="kind">
      <button type="button" data-kind="out" class="${income ? '' : 'on'}">Výdavok</button>
      <button type="button" data-kind="in" class="${income ? 'on' : ''}">Príjem</button>
    </div>
    <input class="amount-in" id="fAmount" inputmode="decimal" placeholder="0,00" value="${editing.amount ? String(Math.abs(editing.amount)).replace('.', ',') : ''}" aria-label="Suma">
    <p class="amount-cur">eur</p>
    <label class="field"><span>Obchod alebo popis</span><input class="input" id="fMerchant" value="${esc(editing.merchant)}" placeholder="napr. Tesco"></label>
    ${shops.length ? `<div class="cats shops">${shops.map(s => `<button type="button" class="chip" style="--c:${color(M.cat(s.cat).color)}" data-shop="${esc(s.name)}" data-shopcat="${esc(s.cat)}">${esc(s.name)}</button>`).join('')}</div>` : ''}
    <div class="out-only" ${income ? 'hidden' : ''}>
      <div class="seg three" data-seg="type">
        <button type="button" data-type="normal">Bežný</button>
        <button type="button" data-type="fixed"${S.settings.fixed.length ? '' : ' disabled'}>Pevná platba</button>
        <button type="button" data-type="savings">Sporenie</button>
      </div>
      <div class="cats" id="fCats" data-for="normal">${spendCats.map(c => `<button type="button" class="chip" style="--c:${color(c.color)}" data-pick="${esc(c.id)}">${esc(c.name)}</button>`).join('')}</div>
      <label class="field" data-for="fixed"><span>Ktorá</span><select class="input" id="fFixed">
        ${S.settings.fixed.map(f => `<option value="${esc(f.id)}">${esc(f.name)} · ${money(f.amount)}</option>`).join('')}
      </select></label>
    </div>
    <div class="in-only" ${income ? '' : 'hidden'}>
      <label class="field"><span>Druh príjmu</span><select class="input" id="fRefund">
        <option value="">Príjem (výplata a pod.)</option>
        ${spendCats.map(c => `<option value="${esc(c.id)}"${tx && M.isRefund(tx) && tx.category === c.id ? ' selected' : ''}>Vrátené peniaze · ${esc(c.name)}</option>`).join('')}
        <option value="sporenie"${tx && tx.amount > 0 && tx.category === 'sporenie' ? ' selected' : ''}>Zo sporiaceho účtu</option>
      </select></label>
    </div>
    <div class="two">
      <label class="field"><span>Dátum</span><input class="input" type="date" id="fDay" value="${esc(editing.date.slice(0, 10))}"></label>
      <label class="field"><span>Čas</span><input class="input" type="time" id="fTime" value="${esc(editing.date.slice(11, 16) || '12:00')}"></label>
    </div>
    <label class="field"><span>Poznámka</span><input class="input" id="fNote" value="${esc(editing.note)}"></label>
    ${tx && SOURCES[tx.source] ? `<p class="hint">Zapísané automaticky: ${SOURCES[tx.source]}${tx.merchant && pretty(tx.merchant) !== txTitle(tx) ? ' · v banke ako „' + esc(tx.merchant) + '“' : ''}</p>` : ''}
    <div class="btns">
      ${isNew ? '' : '<button type="button" class="btn danger" data-act="delete">Zmazať</button>'}
      <button type="button" class="btn" data-close>Zrušiť</button>
      <button type="submit" class="btn primary">${isNew ? 'Pridať' : 'Uložiť'}</button>
    </div>`;
  sheet.dataset.kind = income ? 'in' : 'out';
  sheet.dataset.isNew = isNew ? '1' : '';
  sheet.style.transform = '';
  drawSheet();
  wrap.hidden = false;
  if (isNew) setTimeout(() => document.getElementById('fAmount').focus(), 60);
}

function drawSheet() {
  sheet.querySelectorAll('[data-type]').forEach(b => b.classList.toggle('on', b.dataset.type === editing.type));
  sheet.querySelectorAll('[data-for]').forEach(el => { el.hidden = el.dataset.for !== editing.type; });
  sheet.querySelectorAll('[data-pick]').forEach(b => b.classList.toggle('on', b.dataset.pick === editing.category));
  const sel = document.getElementById('fFixed');
  if (sel && editing.fixedPick) sel.value = editing.fixedPick;
}

function closeSheet() { wrap.hidden = true; editing = null; asking = null; }

// Kým typ a kategóriu nevyberieš sám, appka ich háda podľa názvu obchodu.
sheet.addEventListener('input', e => {
  if (e.target.id !== 'fMerchant' || !editing || editing.picked) return;
  const probe = { amount: -1, merchant: e.target.value, note: '', category: '' };
  const fx = M.fixedFor(probe);
  const g = M.guessCategory(e.target.value);
  if (fx) { editing.type = 'fixed'; editing.fixedPick = fx.id; }
  else if (g === 'sporenie') editing.type = 'savings';
  else { editing.type = 'normal'; if (g !== 'pevne') editing.category = g; }
  drawSheet();
});

sheet.addEventListener('change', e => {
  if (e.target.id === 'fFixed' && editing) { editing.fixedPick = e.target.value; editing.picked = true; }
});

sheet.addEventListener('click', e => {
  const k = e.target.closest('button[data-kind]');
  if (k) {
    sheet.dataset.kind = k.dataset.kind;
    sheet.querySelectorAll('[data-kind]').forEach(b => b.classList.toggle('on', b === k));
    sheet.querySelector('.out-only').hidden = k.dataset.kind === 'in';
    sheet.querySelector('.in-only').hidden = k.dataset.kind !== 'in';
    const shops = sheet.querySelector('.shops');
    if (shops) shops.hidden = k.dataset.kind === 'in';
    return;
  }
  const ty = e.target.closest('button[data-type]');
  if (ty) { editing.type = ty.dataset.type; editing.picked = true; drawSheet(); return; }
  const shop = e.target.closest('[data-shop]');
  if (shop) {
    document.getElementById('fMerchant').value = shop.dataset.shop;
    editing.type = 'normal';
    editing.category = shop.dataset.shopcat;
    drawSheet();
    return;
  }
  const p = e.target.closest('[data-pick]');
  if (p) { editing.category = p.dataset.pick; editing.picked = true; drawSheet(); return; }
  if (e.target.closest('[data-act="delete"]')) {
    const old = S.tx.find(t => t.id === editing.id);
    commit({ action: 'delete', id: editing.id });
    closeSheet();
    toast('Platba zmazaná', 'Späť', () => old && commit({ action: 'upsert', tx: old }));
  }
});

// Zapamätá si obchod pre kategóriu alebo pevnú platbu, aby si to nabudúce nemusel meniť.
function learn(merchant, catId, fixedId) {
  const key = C.merchantKey(merchant);
  if (!key) return '';
  const s = S.settings;
  if (fixedId) {
    const f = s.fixed.find(x => x.id === fixedId);
    if (!f) return '';
    const probe = { amount: -1, merchant, note: '', category: '' };
    if (M.fixedFor(probe) === f) return '';
    f.keywords.push(key);
    return `„${key}“ odteraz spoznám ako pevnú platbu ${f.name}`;
  }
  if (catId === 'pevne' || catId === 'prijem') return '';
  if (M.guessCategory(merchant) === catId) return '';
  s.categories.forEach(c => { c.keywords = c.keywords.filter(k => C.norm(k).trim() !== key); });
  if (catId !== 'ostatne') s.categories.find(c => c.id === catId).keywords.push(key);
  return `„${key}“ budem odteraz dávať do kategórie ${M.cat(catId).name}`;
}

sheet.addEventListener('submit', e => {
  e.preventDefault();
  if (asking) {
    const v = document.getElementById('fAsk').value;
    if (!/\d/.test(v)) { toast('Zadaj sumu.'); return; }
    const save = asking;
    closeSheet();
    save(C.parseMoney(v));
    return;
  }
  const amt = Math.abs(C.parseMoney(document.getElementById('fAmount').value));
  if (!amt) { toast('Zadaj sumu.'); document.getElementById('fAmount').focus(); return; }
  const income = sheet.dataset.kind === 'in';
  const isNew = !!sheet.dataset.isNew;
  const merchant = document.getElementById('fMerchant').value.trim();
  const note = document.getElementById('fNote').value.trim();
  const day = document.getElementById('fDay').value || C.ymd(new Date());
  const time = document.getElementById('fTime').value || '12:00';
  const type = income ? null : editing.type;
  const fixedId = type === 'fixed' ? (document.getElementById('fFixed') || {}).value || '' : '';
  const autoFx = M.fixedFor({ amount: -1, merchant, note, category: '' });
  const orig = S.tx.find(t => t.id === editing.id);
  let category;
  if (income) category = document.getElementById('fRefund').value || 'prijem';
  else if (type === 'fixed') category = 'pevne';
  else if (type === 'savings') category = 'sporenie';
  // Pri úprave bez zmeny kategórie nechaj pôvodnú (aby platba naďalej sledovala kľúčové slová).
  else category = editing.picked || isNew || !orig ? editing.category : (C.NOT_SPENDING.includes(orig.category) ? editing.category : orig.category);
  const tx = Object.assign({}, editing, { amount: income ? amt : -amt, merchant, note, date: day + 'T' + time, category });
  ['picked', 'type', 'fixedPick'].forEach(k => delete tx[k]);
  if (!income) {
    if (fixedId) tx.fixedId = fixedId;
    else if (autoFx || editing.fixedId) tx.fixedId = 'none'; // ručne zrušené priradenie k pevnej platbe
    else delete tx.fixedId;
  } else delete tx.fixedId;
  const ops = [];
  let learned = '';
  if (!income && merchant && editing.picked) learned = learn(merchant, category, fixedId);
  if (linkFixed(tx.id, tx.fixedId) || learned) ops.push({ action: 'settings', settings: C.clone(S.settings) });
  ops.unshift({ action: 'upsert', tx: C.normalizeTx(tx) });
  commit(ops);
  closeSheet();
  toast(learned || (isNew ? 'Platba pridaná' : 'Uložené'));
});

wrap.addEventListener('click', e => { if (e.target.closest('[data-close]')) closeSheet(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !wrap.hidden) closeSheet(); });

// Stiahnutie okna prstom smerom dole.
(function swipeToClose() {
  let y0 = null, dy = 0;
  sheet.addEventListener('touchstart', e => {
    const onGrab = e.target.closest('.grab, h2');
    y0 = (onGrab || sheet.scrollTop <= 0) && !e.target.closest('input, select, .cats') ? e.touches[0].clientY : null;
    dy = 0;
  }, { passive: true });
  sheet.addEventListener('touchmove', e => {
    if (y0 == null) return;
    dy = Math.max(0, e.touches[0].clientY - y0);
    sheet.style.transform = dy ? `translateY(${dy}px)` : '';
  }, { passive: true });
  sheet.addEventListener('touchend', () => {
    if (y0 == null) return;
    if (dy > 110) closeSheet();
    sheet.style.transform = '';
    y0 = null;
  });
})();

/* ---------------- Events ---------------- */

document.querySelector('.tabs').addEventListener('click', e => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  ui.tab = b.dataset.tab;
  ui.sub = null;
  render();
  window.scrollTo(0, 0);
});
document.getElementById('prevMonth').onclick = () => { ui.month = C.shiftMonth(ui.month, -1); render(); };
document.getElementById('nextMonth').onclick = () => { ui.month = C.shiftMonth(ui.month, 1); render(); };
document.getElementById('addBtn').onclick = () => openSheet(null);
document.getElementById('syncBtn').onclick = () => {
  const t = document.getElementById('syncText').textContent;
  toast(t + (document.getElementById('syncText').title ? ': ' + document.getElementById('syncText').title : ''));
  sync();
};
document.getElementById('gearBtn').onclick = () => {
  ui.tab = ui.tab === 'settings' && !ui.sub ? 'overview' : 'settings';
  ui.sub = null;
  render();
  window.scrollTo(0, 0);
};

function markPaid(id, key) {
  const m = S.settings.paid[key] = S.settings.paid[key] || {};
  m[id] = key === M.currentPeriod() ? C.ymd(new Date()) : true;
}

view.addEventListener('click', e => {
  const t = e.target;
  const env = t.closest('[data-env]');
  if (env) { ui.filter = env.dataset.env; ui.tab = 'tx'; render(); window.scrollTo(0, 0); return; }
  const f = t.closest('[data-filter]');
  if (f) { ui.filter = f.dataset.filter && f.dataset.filter !== ui.filter ? f.dataset.filter : null; ui.showFilter = false; render(); return; }
  const row = t.closest('[data-tx]');
  if (row) { const tx = S.tx.find(x => x.id === row.dataset.tx); if (tx) openSheet(tx); return; }
  const go = t.closest('[data-go]');
  if (go) { ui.tab = go.dataset.go; ui.sub = go.dataset.sub || null; render(); window.scrollTo(0, 0); return; }
  const sub = t.closest('[data-sub]');
  if (sub) { ui.sub = sub.dataset.sub || null; render(); window.scrollTo(0, 0); return; }
  const sy = t.closest('[data-sugg-yes],[data-sugg-no]');
  if (sy) { suggestAction(sy.dataset.suggYes || sy.dataset.suggNo, !!sy.dataset.suggYes); return; }
  const mp = t.closest('[data-markpaid]');
  if (mp) {
    markPaid(mp.dataset.markpaid, M.currentPeriod());
    saveSettings();
    toast('Odškrtnuté ako zaplatené');
    return;
  }
  const pd = t.closest('[data-paid]');
  if (pd) {
    const fx = S.settings.fixed.find(x => x.id === pd.dataset.paid);
    const paid = fx && M.paidInPeriod(fx, ui.month);
    if (paid && paid.tx) { openSheet(paid.tx); return; } // zaplatené platbou – otvor ju (dá sa odpojiť)
    const m = S.settings.paid[ui.month] = S.settings.paid[ui.month] || {};
    if (paid) delete m[pd.dataset.paid]; else markPaid(pd.dataset.paid, ui.month);
    saveSettings();
    return;
  }
  const act = t.closest('[data-act]');
  if (act) return settingsAction(act.dataset.act);
  const del = t.closest('[data-cat-del],[data-fix-del],[data-inc-del]');
  if (del) {
    const s = S.settings;
    if (del.dataset.catDel) {
      if (!confirm('Odstrániť kategóriu? Jej platby sa zaradia podľa kľúčových slov, inak do Ostatné.')) return;
      s.categories = s.categories.filter(c => c.id !== del.dataset.catDel);
    }
    if (del.dataset.fixDel) s.fixed = s.fixed.filter(x => x.id !== del.dataset.fixDel);
    if (del.dataset.incDel) s.income = s.income.filter(x => x.id !== del.dataset.incDel);
    saveSettings();
  }
});

function onSettingsInput(e) {
  const el = e.target, d = el.dataset, s = S.settings;
  if (el.id === 'search') { ui.q = el.value; render(); return; }
  const find = (arr, id) => arr.find(x => x.id === id) || {};
  const list = v => v.split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  if (d.catName) find(s.categories, d.catName).name = el.value;
  else if (d.catLimit) find(s.categories, d.catLimit).limit = C.parseMoney(el.value);
  else if (d.catKw) find(s.categories, d.catKw).keywords = list(el.value);
  else if (d.fixName) find(s.fixed, d.fixName).name = el.value;
  else if (d.fixAmt) find(s.fixed, d.fixAmt).amount = C.parseMoney(el.value);
  else if (d.fixKw) find(s.fixed, d.fixKw).keywords = list(el.value);
  else if (d.fixDay) { const n = Math.round(C.parseMoney(el.value)); find(s.fixed, d.fixDay).day = n >= 1 && n <= 31 ? n : null; }
  else if (d.fixEvery) find(s.fixed, d.fixEvery).every = Number(el.value) || 1;
  else if (d.fixRemind) find(s.fixed, d.fixRemind).remind = el.checked;
  else if (d.fixAuto) find(s.fixed, d.fixAuto).auto = el.checked;
  else if (d.incName) find(s.income, d.incName).name = el.value;
  else if (d.incAmt) find(s.income, d.incAmt).amount = C.parseMoney(el.value);
  else if ('salarymin' in d) { s.salaryMin = C.parseMoney(el.value) || C.SALARY_MIN; }
  else if ('remindday' in d) { const n = Math.round(C.parseMoney(el.value)); s.remindDay = n >= 1 && n <= 28 ? n : 15; }
  else if ('salaryfrom' in d) { s.salaryFrom = el.value.trim(); }
  else if ('resstart' in d) { s.reserve.start = C.parseMoney(el.value); s.reserve.from = C.ymd(new Date()); }
  else if ('loankw' in d) { s.loan.keyword = el.value.trim(); }
  else if ('loanmin' in d) { s.loan.min = C.parseMoney(el.value); }
  else if ('resday' in d) { const n = Math.round(C.parseMoney(el.value)); s.reserve.day = n >= 1 && n <= 31 ? n : null; }
  else if ('resgoal' in d) { s.reserve.monthly = C.parseMoney(el.value); }
  else if ('payday' in d) { s.payday = Math.min(28, Math.max(1, Math.round(C.parseMoney(el.value)) || 9)); }
  else return;
  // Uloží sa bez prekreslenia, aby písanie neskákalo.
  settingsDirty = true;
  clearTimeout(settingsTimer);
  settingsTimer = setTimeout(flushSettings, 900);
}
function flushSettings() {
  clearTimeout(settingsTimer);
  S.queue = S.queue.filter(o => o.action !== 'settings');
  S.queue.push({ action: 'settings', settings: C.clone(S.settings) });
  settingsDirty = false;
  save();
  M = model();
  ui.month = M.currentPeriod();
  sync();
}
view.addEventListener('input', e => { if (e.target.type !== 'checkbox' && e.target.tagName !== 'SELECT') onSettingsInput(e); });
view.addEventListener('change', e => {
  if (e.target.id === 'importFile') return importBackup(e.target.files[0]);
  if (e.target.type === 'checkbox' || e.target.tagName === 'SELECT') onSettingsInput(e);
});

async function importBackup(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const tx = Array.isArray(data.tx) ? data.tx : [];
    if (!tx.length && !data.settings) throw new Error('V súbore nie sú dáta Rozpočtu.');
    if (!confirm(`Obnoviť ${tx.length} platieb${data.settings ? ' a nastavenia' : ''} zo zálohy? Platby, ktoré už v appke sú, sa prepíšu verziou zo zálohy.`)) return;
    const ops = tx.map(t => ({ action: 'upsert', tx: C.normalizeTx(t) }));
    if (data.settings) ops.push({ action: 'settings', settings: C.normalizeSettings(data.settings, uid) });
    commit(ops);
    toast('Záloha obnovená');
  } catch (err) {
    toast('Zálohu sa nepodarilo načítať: ' + err.message);
  }
}

async function settingsAction(a) {
  const s = S.settings;
  if (a === 'connect') {
    S.conn.url = document.getElementById('connUrl').value.trim();
    S.conn.token = document.getElementById('connToken').value.trim();
    save();
    if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(S.conn.url)) {
      toast('Adresa má začínať https://script.google.com a končiť /exec.');
      return;
    }
    try {
      setStatus('busy');
      await api({ action: 'ping' });
      // Zmeny urobené offline pred pripojením sa odošlú; nastavenia prevezmeme zo servera.
      S.queue = S.queue.filter(o => o.action !== 'settings');
      save();
      toast('Pripojené');
      await sync();
    } catch (e) {
      setStatus('err', e.message);
      toast(e.message === 'Nesprávny kľúč.' ? 'Kľúč nesedí. Skontroluj ho v Google skripte.' : 'Nepodarilo sa pripojiť: ' + e.message);
    }
  } else if (a === 'loan-return') {
    const owed = M.loanOwed();
    askAmount({
      title: 'Vrátené mimo účtu',
      hint: `Napríklad v hotovosti. Ak vráti na účet, odpočíta sa samo. Dlží ešte ${money(owed)}.`,
      value: String(owed).replace('.', ','),
      onSave: v => {
        if (!v) return;
        commit({ action: 'upsert', tx: C.normalizeTx({ id: uid(), date: nowLocal(), amount: Math.abs(v), merchant: S.settings.loan.name, category: 'pozicka', note: 'vrátené mimo účtu', source: 'manual' }) });
        toast('Zapísané');
      }
    });
  } else if (a === 'toggle-goes') {
    ui.showGoes = !ui.showGoes;
    render();
  } else if (a === 'toggle-filter') {
    ui.showFilter = !ui.showFilter;
    render();
  } else if (a === 'balance') {
    const cur = M.account();
    askAmount({
      title: 'Stav bežného účtu',
      hint: 'Pozri v aplikácii banky. Ďalšie platby sa odpočítajú samy.',
      value: cur ? String(Math.round(cur.now * 100) / 100).replace('.', ',') : '',
      onSave: v => {
        S.settings.balance = { amount: v, at: nowLocal() };
        saveSettings();
        toast('Stav účtu uložený');
      }
    });
  } else if (a === 'sync') {
    sync();
  } else if (a === 'export') {
    const name = 'rozpocet-zaloha-' + nowLocal().slice(0, 10) + '.json';
    const json = JSON.stringify({ tx: S.tx, settings: S.settings }, null, 2);
    // Na iPhone (appka z plochy) sťahovanie nefunguje – ponúkne zdieľanie (Uložiť do Súborov, AirDrop, mail…).
    try {
      const file = new File([json], name, { type: 'application/json' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'Rozpočet – export' }); return; }
    } catch (err) { if (err && err.name === 'AbortError') return; }
    const blob = new Blob([json], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  } else if (a === 'import') {
    document.getElementById('importFile').click();
  } else if (a === 'add-cat') {
    s.categories.splice(s.categories.length - 3, 0, { id: uid(), name: 'Nová kategória', limit: 0, color: C.PALETTE[s.categories.length % C.PALETTE.length], keywords: [] });
    saveSettings();
  } else if (a === 'add-fix') {
    s.fixed.push({ id: uid(), name: 'Nová platba', amount: 0, keywords: [], day: null, every: 1, remind: true });
    saveSettings();
  } else if (a === 'add-inc') {
    s.income.push({ id: uid(), name: 'Príjem', amount: 0 });
    saveSettings();
  }
}

let toastTimer;
function toast(msg, actionLabel, action) {
  const el = document.getElementById('toast');
  el.innerHTML = esc(msg) + (actionLabel ? ` <button type="button">${esc(actionLabel)}</button>` : '');
  el.classList.toggle('has-action', !!actionLabel);
  if (actionLabel) el.querySelector('button').onclick = () => { el.classList.remove('show'); action(); };
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), actionLabel ? 5000 : 2600);
}

/* Po návrate do appky (napr. po platbe Apple Pay) načíta nové platby. */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') sync({ lazy: true });
  else if (settingsDirty) flushSettings(); // appku zavreli skôr, než sa zmena uložila
});
window.addEventListener('online', () => sync());

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

save();
render();
setStatus(S.conn.url ? 'ok' : 'setup');
if (S.conn.url) sync();

/* iOS Safari ignoruje user-scalable=no – zabráni zoomu dvojitým ťuknutím a štipnutím. */
(function noZoom() {
  let last = 0;
  document.addEventListener('touchend', e => {
    const now = Date.now();
    if (now - last < 350 && !e.target.closest('input, textarea, select')) e.preventDefault();
    last = now;
  }, { passive: false });
  ['gesturestart', 'gesturechange'].forEach(ev => document.addEventListener(ev, e => e.preventDefault(), { passive: false }));
})();
