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
let ui = { tab: 'overview', month: M.currentPeriod(), filter: null, q: '' };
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
function money(n) { return eur.format(Math.round(n * 100) / 100); }
function money0(n) { return eur0.format(Math.round(n)); }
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
  const res = await fetch(S.conn.url, {
    method: 'POST',
    body: JSON.stringify(Object.assign({}, body, { token: S.conn.token }))
  });
  if (!res.ok) throw new Error('Server odpovedal chybou ' + res.status + '.');
  const j = await res.json();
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
      S.queue.splice(0, ops.length);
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

function render() {
  M = model();
  const cur = M.currentPeriod();
  if (ui.month > cur) ui.month = cur;
  document.getElementById('monthLabel').textContent = M.monthLabel(ui.month);
  document.getElementById('nextMonth').disabled = ui.month >= cur;
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === ui.tab));
  const due = M.dueList().filter(s => s.state === 'overdue').length;
  document.querySelector('[data-tab="fixed"]').classList.toggle('alert', due > 0);
  document.querySelector('.top .month').style.visibility = ui.tab === 'settings' ? 'hidden' : 'visible';
  document.getElementById('addBtn').hidden = ui.tab === 'settings' || ui.tab === 'fixed' || ui.tab === 'stats';
  const r = { overview: renderOverview, tx: renderTx, fixed: renderFixed, stats: renderStats, settings: renderSettings }[ui.tab];
  const q = document.activeElement && document.activeElement.id === 'search' ? document.activeElement.selectionStart : null;
  view.innerHTML = r();
  if (q != null) { const el = document.getElementById('search'); if (el) { el.focus(); el.setSelectionRange(q, q); } }
}

function paceText(p) {
  if (!p) return '';
  const d = Math.round(Math.abs(p.diff));
  if (p.state === 'ahead') return `o ${money0(d)} rýchlejšie než plán` + (p.projected ? `, smeruješ k ${money0(p.projected)}` : '');
  if (p.state === 'behind') return `o ${money0(d)} pod plánom`;
  if (p.state === 'even') return 'presne v pláne';
  return '';
}

function dueBanner() {
  if (ui.month !== M.currentPeriod()) return '';
  const list = M.dueList();
  if (!list.length) return '';
  return `<section class="due">
    <h3>${list.some(s => s.state === 'overdue') ? 'Nezaplatené' : 'Čoskoro splatné'}</h3>
    ${list.map(s => `<div class="due-row ${s.state}">
      <span class="t"><b>${esc(s.f.name)} · ${money(s.f.amount)}</b><small>${esc(C.dueText(s))}</small></span>
      <button class="btn small" data-markpaid="${esc(s.f.id)}">Zaplatené</button></div>`).join('')}
    <p class="hint">Platbu spoznám sám, keď príde cez Apple Pay alebo B-mail. Tlačidlom ju odškrtneš ručne.</p>
  </section>`;
}

function renderOverview() {
  const d = M.monthData(ui.month);
  const dl = M.daysLeft(ui.month);
  const pace = M.pace(ui.month);
  const isCur = ui.month === M.currentPeriod();
  const total = Math.max(d.income, d.fixed + d.saving + d.variable, 1);
  const pf = Math.min((d.fixed + d.saving) / total * 100, 100);
  const pv = Math.min(d.variable / total * 100, 100 - pf);
  const over = d.left < 0;
  let sub;
  if (isCur && M.waitingSalary(ui.month)) sub = `Výplata mala prísť <b>${C.dmy(M.expectedEnd(ui.month))}</b>, zatiaľ ju nevidím. Kým nepríde, počítam so starým mesiacom.`;
  else if (dl > 0 && d.left > 0) sub = `To je <b>${money(d.left / dl)}</b> na deň, ostáva ${dl} ${dl === 1 ? 'deň' : dl < 5 ? 'dni' : 'dní'}.`;
  else if (over) sub = `Si o <b>${money(-d.left)}</b> v mínuse oproti príjmu.`;
  else if (dl > 0) sub = 'Zatiaľ tu nie je príjem ani výdavky.';
  else sub = 'Mesiac je za tebou.';
  if (d.incomeLogged < d.incomeExpected) sub += `<br>Počítam s očakávaným príjmom, zatiaľ prišlo ${money(d.incomeLogged)}.`;
  const all = isCur && pace.all && pace.frac < 1 ? pace.all : null;
  const tempo = !all || all.state === 'early' ? ''
    : all.state === 'ahead' ? `<p class="tempo ahead">Tempo: míňaš o <b>${money0(all.diff)}</b> rýchlejšie, než by si mal.</p>`
    : all.state === 'behind' ? `<p class="tempo behind">Tempo: máš <b>${money0(-all.diff)}</b> rezervu oproti plánu.</p>`
    : '<p class="tempo even">Tempo: míňaš presne podľa plánu.</p>';

  const cats = S.settings.categories.filter(c => !C.NOT_SPENDING.includes(c.id));
  const envs = cats.map(c => {
    const spent = d.byCat[c.id] || 0;
    if (!c.limit && !spent) return '';
    const rem = c.limit - spent;
    const fill = c.limit ? Math.min(spent / c.limit * 100, 100) : 100;
    const isOver = c.limit > 0 && spent > c.limit;
    const right = c.limit ? (isOver ? '−' + money(-rem) : money(rem)) : money(spent);
    const small = c.limit ? `Minuté ${money(spent)} z ${money(c.limit)}` : 'Bez limitu';
    const p = isCur ? pace.envs[c.id] : null;
    const pt = p && pace.frac < 1 ? paceText(p) : '';
    const marker = p && pace.frac > 0 && pace.frac < 1 ? ` paced" style="--c:${color(c.color)};--fill:${fill}%;--pace:${(pace.frac * 100).toFixed(1)}%` : `" style="--c:${color(c.color)};--fill:${fill}%`;
    return `<button class="env${isOver ? ' over' : ''}${marker}" data-env="${esc(c.id)}">
      <span class="n">${esc(c.name)}</span><span class="r">${right}</span><span class="s">${small}</span>
      ${pt ? `<span class="p ${p.state}">${pt}</span>` : ''}</button>`;
  }).join('');

  const setup = !S.conn.url ? `<div class="card"><h3>Pripoj Google tabuľku</h3>
    <p>Kým nie je pripojená, platby sa ukladajú len v tomto telefóne a Apple Pay sa nezapisuje automaticky.</p>
    <button class="btn primary" data-go="settings">Otvoriť nastavenia</button></div>` : '';

  const fc = isCur ? M.forecast(ui.month) : null;
  const fcLine = fc ? `<p class="tempo ${fc.left < 0 ? 'ahead' : 'behind'}">Odhad na konci mesiaca: <b>${fc.left < 0 ? '−' : ''}${money0(Math.abs(fc.left))}</b>${fc.left < 0 ? ' v mínuse' : ' ostane'}</p>` : '';

  const acc = isCur ? M.account() : null;
  const accHtml = !isCur ? '' : acc ? `<section class="card acc">
      <div class="acc-top"><span>Na účte teraz</span><b class="num">${money(acc.now)}</b></div>
      ${acc.fixedLeft || acc.saveLeft ? `<p>Ešte odíde: ${acc.fixedLeft ? 'pevné ' + money(acc.fixedLeft) : ''}${acc.fixedLeft && acc.saveLeft ? ', ' : ''}${acc.saveLeft ? 'sporenie ' + money(acc.saveLeft) : ''}</p>` : ''}
      <p>Voľných peňazí: <b class="${acc.free < 0 ? 'neg' : ''}">${money(acc.free)}</b>${acc.perDay != null && acc.free > 0 ? `, to je <b>${money(acc.perDay)}</b> na deň` : ''}</p>
      <button class="link" data-act="balance">Upraviť stav (zadaný ${C.dmy(acc.at)} ${acc.at.slice(11, 16)})</button></section>`
    : `<section class="card acc"><p>Zadaj aktuálny stav účtu a appka bude vedieť, koľko máš reálne peňazí.</p><button class="btn small" data-act="balance">Zadať stav účtu</button></section>`;

  return `${setup}${isCur ? suggestBox() : ''}${dueBanner()}
  <section class="hero">
    <p class="label">${over ? 'Prečerpané' : 'Ostáva tento mesiac'}</p>
    <p class="big${over ? ' neg' : ''}">${over ? '−' : ''}${eur0.format(Math.abs(Math.round(d.left)))}</p>
    <p class="sub">${sub}</p>
    ${tempo}${fcLine}
    <div class="gauge" aria-hidden="true">
      <div class="gauge-bar"><i class="g-fixed" style="width:${pf}%"></i><i class="${over ? 'g-over' : 'g-var'}" style="width:${pv}%"></i></div>
    </div>
    <div class="legend">
      <div>Príjem<b>${money(d.income)}</b></div>
      <div><span class="sw" style="background:var(--muted);opacity:.55"></span>Pevné a sporenie<b>${money(d.fixed + d.saving)}</b></div>
      <div><span class="sw" style="background:var(--amber)"></span>Výdavky<b>${money(d.variable)}</b></div>
    </div>
  </section>
  ${accHtml}
  <div class="section-h"><h2>Obálky</h2><span>${isCur && pace.frac < 1 ? 'zostatok · čiarka = plán k dnešku' : 'zostatok z limitu'}</span></div>
  <div class="envs">${envs || '<p class="hint">Nastav limity kategórií v Nastaveniach.</p>'}</div>`;
}

function suggestBox() {
  const list = M.suggestions();
  if (!list.length) return '';
  return `<section class="card sugg"><h3>Návrhy</h3>${list.slice(0, 4).map(g => {
    const text = g.type === 'fixed'
      ? `<b>${esc(g.tx.merchant || 'Platba')} · ${money(-g.tx.amount)}</b><small>${C.dmy(g.tx.date)} – je to ${esc(g.f.name)}?</small>`
      : `<b>${esc(g.name)} · ${money(g.amount)}</b><small>platíš už ${g.count} mesiace po sebe – pridať ako pevnú platbu?</small>`;
    return `<div class="due-row"><span class="t">${text}</span><span class="sbtn">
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
    const tx = C.normalizeTx(Object.assign({}, g.tx, { fixedId: g.f.id, category: 'pevne' }));
    ops.push({ action: 'upsert', tx });
    msg = learn(g.tx.merchant, 'pevne', g.f.id) || `Odškrtnuté: ${g.f.name}`;
  } else if (yes && g.type === 'sub') {
    S.settings.fixed.push({ id: uid(), name: g.name, amount: g.amount, keywords: [g.key], day: g.day, every: 1, remind: true });
    msg = `${g.name} pridané medzi pevné platby`;
  } else {
    S.settings.ignored.push(g.id);
  }
  ops.push({ action: 'settings', settings: C.clone(S.settings) });
  commit(ops);
  toast(msg);
}

function bars(rows, max) {
  return rows.map(r => `<div class="bar-row"><span class="bl">${esc(r.label)}</span>
    <span class="bt"><i style="width:${max ? Math.min(100, r.value / max * 100).toFixed(1) : 0}%;background:${color(r.color || 'var(--amber)')}"></i></span>
    <span class="bv num">${money0(r.value)}</span></div>`).join('');
}

function renderStats() {
  const key = ui.month;
  const hist = M.history(key, 6);
  const shortLabel = k => C.MONTHS[Number(k.slice(5, 7)) - 1].slice(0, 3) + (k.slice(0, 4) !== String(new Date().getFullYear()) ? ' ' + k.slice(2, 4) : '');
  const maxV = Math.max(1, ...hist.map(h => h.variable));
  const prev = hist.filter(h => h.key !== key);
  const cur = hist.find(h => h.key === key);
  const isCur = key === M.currentPeriod();
  // Porovnanie kategórií s priemerom predchádzajúcich mesiacov (pri bežiacom mesiaci prepočítané na rovnaký počet dní).
  const scale = isCur ? M.pace(key).frac || 1 : 1;
  const cats = S.settings.categories.filter(c => !C.NOT_SPENDING.includes(c.id)).map(c => {
    const now = cur ? cur.byCat[c.id] || 0 : 0;
    const avg = prev.length ? prev.reduce((a, h) => a + (h.byCat[c.id] || 0), 0) / prev.length : 0;
    return { c, now, avg, diff: now - avg * scale };
  }).filter(x => x.now || x.avg);
  const catHtml = cats.map(x => {
    const d = Math.round(x.diff);
    const cls = !prev.length || Math.abs(d) < 3 ? '' : d > 0 ? ' up' : ' down';
    const txt = !prev.length ? '' : Math.abs(d) < 3 ? 'ako zvyčajne' : (d > 0 ? 'o ' + money0(d) + ' viac' : 'o ' + money0(-d) + ' menej') + ' ako priemer' + (isCur ? ' k dnešku' : '');
    return `<div class="cmp-row" style="--c:${color(x.c.color)}"><span class="n">${esc(x.c.name)}</span><span class="num">${money0(x.now)}</span>
      <small class="${cls}">${txt}${prev.length ? ` · priemer ${money0(x.avg)}` : ''}</small></div>`;
  }).join('');
  const top = M.topMerchants(key, 6);
  const maxT = Math.max(1, ...top.map(t => t.sum));
  const res = M.reserve();
  const saved = M.savedIn(key);
  const goal = S.settings.reserve.monthly;
  const hit = goal > 0 && saved >= goal;
  const resHtml = `<div class="card"><h3>Tento mesiac odložené ${money0(saved)}${goal ? ` z ${money0(goal)}` : ''}</h3>
      ${goal ? `<div class="gauge-bar"><i class="g-save" style="width:${Math.max(0, Math.min(100, saved / goal * 100)).toFixed(1)}%"></i></div>` : ''}
      <p style="margin-top:10px">${goal ? (hit ? 'Mesačný cieľ splnený.' : `Ešte ${money0(goal - saved)} do cieľa.`) : ''}
      ${prev.length ? ` Priemerne odkladáš ${money0(prev.reduce((a, h) => a + h.saved, 0) / prev.length)} mesačne.` : ''}
      ${res ? ` Na sporiacom účte máš asi <b>${money0(res.balance)}</b>.` : ' Zadaj v Nastaveniach, koľko máš teraz na sporiacom účte, a appka bude zostatok počítať sama.'}</p></div>`;
  return `<div class="section-h"><h2>Výdavky po mesiacoch</h2><span>bez pevných platieb</span></div>
  <div class="card">${hist.length ? bars(hist.map(h => ({ label: shortLabel(h.key), value: h.variable, color: h.key === key ? 'var(--amber)' : 'var(--muted)' })), maxV) : '<p>Zatiaľ málo dát.</p>'}</div>
  <div class="section-h"><h2>Kategórie</h2><span>${prev.length ? 'oproti priemeru ' + prev.length + ' mes.' : ''}</span></div>
  <div class="list cmp">${catHtml || '<p class="hint" style="padding:12px">Zatiaľ žiadne výdavky.</p>'}</div>
  <div class="section-h"><h2>Kde míňaš najviac</h2></div>
  <div class="card">${top.length ? bars(top.map(t => ({ label: t.name + (t.count > 1 ? ' (' + t.count + '×)' : ''), value: t.sum })), maxT) : '<p>Zatiaľ nič.</p>'}</div>
  <div class="section-h"><h2>Sporenie a rezerva</h2></div>
  ${resHtml}`;
}

function renderTx() {
  const d = M.monthData(ui.month);
  const q = C.norm(ui.q).trim();
  // Pri hľadaní sa prehľadáva celá história, nielen tento mesiac.
  let tx = (q ? S.tx : d.tx).slice().sort((a, b) => b.date.localeCompare(a.date));
  if (q) tx = tx.filter(t => C.norm(t.merchant + ' ' + t.note + ' ' + M.cat(M.txCat(t)).name + ' ' + String(Math.abs(t.amount)).replace('.', ',')).includes(q));
  if (ui.filter) tx = tx.filter(t => M.txCat(t) === ui.filter);
  const search = `<input class="input search" id="search" type="search" placeholder="Hľadať v celej histórii (obchod, poznámka, suma)" value="${esc(ui.q)}" autocomplete="off">`;
  const chipList = [{ id: '', name: 'Všetko' }].concat(S.settings.categories, [{ id: 'prijem', name: 'Príjmy' }]);
  const chips = chipList.map(c => `<button class="chip${(ui.filter || '') === c.id ? ' on' : ''}" data-filter="${esc(c.id)}">${esc(c.name)}</button>`).join('');

  if (!tx.length) {
    return `${search}<div class="filter">${chips}</div><div class="empty"><b>Zatiaľ tu nič nie je</b>
      ${q ? 'Nič som nenašiel.' : ui.filter ? 'V tejto kategórii tento mesiac nemáš žiadne platby.' : 'Platby cez Apple Pay a B-mail z banky sa sem zapíšu samy. Ostatné pridáš tlačidlom +.'}</div>`;
  }
  const groups = {};
  tx.forEach(t => { const k = t.date.slice(0, 10); (groups[k] = groups[k] || []).push(t); });
  const html = Object.keys(groups).map(k => {
    const rows = groups[k];
    // Denný súčet = čo si v ten deň minul; presuny na sporenie a príjmy sa nerátajú.
    const daySum = rows.filter(t => t.amount < 0 && M.txCat(t) !== 'sporenie').reduce((a, t) => a - t.amount, 0);
    return `<div class="day"><span>${esc(dayLabel(k))}</span><span class="num">${daySum ? money(daySum) : ''}</span></div>
      <div class="list">${rows.map(t => {
        const cid = M.txCat(t);
        const c = Object.assign({}, cid === 'prijem' ? { name: 'Príjem', color: 'var(--mint)' } : M.cat(cid));
        if (M.isRefund(t)) c.name = 'Vrátené – ' + M.cat(cid).name;
        const fx = cid === 'pevne' ? M.fixedFor(t) : null;
        const time = t.date.slice(11, 16);
        const meta = [fx ? fx.name : c.name, time !== '00:00' ? time : '', SOURCES[t.source] || ''].filter(Boolean).join(', ');
        return `<button class="row" data-tx="${esc(t.id)}" style="--c:${color(c.color)}">
          <span class="c"></span>
          <span class="t"><b>${esc(t.merchant || c.name)}</b><small>${esc(meta)}${t.note ? ' – ' + esc(t.note) : ''}</small></span>
          <span class="a${t.amount > 0 ? ' in' : ''}">${t.amount > 0 ? '+' : ''}${money(t.amount)}</span></button>`;
      }).join('')}</div>`;
  }).join('');
  const sum = q ? `<p class="hint">Nájdené: ${tx.length}, spolu ${money(tx.reduce((a, t) => a + t.amount, 0))}</p>` : '';
  return `${search}<div class="filter">${chips}</div>${sum}${html}`;
}

function renderFixed() {
  const f = S.settings.fixed;
  if (!f.length) return `<div class="empty"><b>Žiadne pevné platby</b>Pridaj nájom, telefón a podobne v Nastaveniach.</div>`;
  const isCur = ui.month === M.currentPeriod();
  const d = M.monthData(ui.month);
  const items = f.map(x => {
    const paid = M.paidInPeriod(x, ui.month);
    const st = M.fixedStatus(x);
    const counted = d.fixedItems.includes(x);
    let line, cls = '';
    if (paid) {
      line = 'Zaplatené ' + C.dmy(paid.date) + (paid.tx ? (SOURCES[paid.tx.source] ? ' · ' + SOURCES[paid.tx.source] : '') : paid.auto ? ' · strhla banka' : ' · ručne') + (isCur && st.next ? ' · ďalšia ' + C.dmy(st.next) : '');
      cls = ' done';
    } else if (isCur) {
      line = C.dueText(st);
      if (st.state === 'overdue') cls = ' late';
      else if (st.state === 'soon') cls = ' soon';
      if (x.every > 1) line += ' · ' + EVERY[x.every];
    } else line = counted ? 'Platba sa nenašla' : 'V tomto mesiaci nebola splatná';
    return { x, paid, counted, html: `<button class="check${cls}" data-paid="${esc(x.id)}" aria-pressed="${!!paid}">
      <span class="box">${paid ? ICON_CHECK : ''}</span><span class="nm">${esc(x.name)}<small>${esc(line)}</small></span><span class="am">${money(x.amount)}</span></button>` };
  });
  const total = items.filter(i => i.counted || i.paid).reduce((a, i) => a + i.x.amount, 0);
  const done = items.filter(i => i.paid).reduce((a, i) => a + i.x.amount, 0);
  return `<div class="section-h"><h2>Pevné platby</h2><span class="num">zaplatené ${money(done)} z ${money(total)}</span></div>
  <div class="list">${items.map(i => i.html).join('')}</div>
  <p class="hint" style="margin-top:12px">Zaplatené sa odškrtne samo, keď príde platba, ktorá obsahuje kľúčové slovo pevnej platby (nastavíš v Nastaveniach). Ak niečo nepríde do splatnosti, upozorní ťa widget a e-mail. Ťuknutím odškrtneš ručne.</p>`;
}

function renderSettings() {
  const s = S.settings;
  const catRows = s.categories.filter(c => !C.NOT_SPENDING.includes(c.id)).map(c => `
    <div class="edit-row cat" style="--c:${color(c.color)}">
      <span class="sw"></span>
      <input class="input" value="${esc(c.name)}" data-cat-name="${esc(c.id)}" aria-label="Názov kategórie">
      <input class="input num" inputmode="decimal" value="${c.limit ? String(c.limit).replace('.', ',') : ''}" placeholder="limit" data-cat-limit="${esc(c.id)}" aria-label="Mesačný limit">
      ${c.id === 'ostatne' ? '<span></span>' : `<button class="del" data-cat-del="${esc(c.id)}" aria-label="Odstrániť kategóriu">${ICON_CROSS}</button>`}
      <input class="input kw" value="${esc(c.keywords.join(', '))}" placeholder="kľúčové slová obchodov, oddelené čiarkou" data-cat-kw="${esc(c.id)}" aria-label="Kľúčové slová">
    </div>`).join('');
  const sav = s.categories.find(c => c.id === 'sporenie');
  const pev = s.categories.find(c => c.id === 'pevne');
  const fixRows = s.fixed.map(x => `
    <div class="edit-row fx">
      <input class="input" value="${esc(x.name)}" data-fix-name="${esc(x.id)}" aria-label="Názov">
      <input class="input num" inputmode="decimal" value="${x.amount ? String(x.amount).replace('.', ',') : ''}" placeholder="suma" data-fix-amt="${esc(x.id)}" aria-label="Suma">
      <button class="del" data-fix-del="${esc(x.id)}" aria-label="Odstrániť">${ICON_CROSS}</button>
      <div class="fx-more">
        <input class="input kw" value="${esc(x.keywords.join(', '))}" placeholder="text z platby, napr. orange alebo číslo účtu" data-fix-kw="${esc(x.id)}" aria-label="Kľúčové slová platby">
        <input class="input num kw" inputmode="numeric" value="${x.day || ''}" placeholder="deň" data-fix-day="${esc(x.id)}" aria-label="Deň splatnosti">
        <select class="input kw" data-fix-every="${esc(x.id)}" aria-label="Ako často">
          ${Object.keys(EVERY).map(k => `<option value="${k}"${Number(k) === x.every ? ' selected' : ''}>${EVERY[k]}</option>`).join('')}
        </select>
        <label class="tick"><input type="checkbox" data-fix-remind="${esc(x.id)}"${x.remind ? ' checked' : ''}> upozorniť</label>
        <label class="tick"><input type="checkbox" data-fix-auto="${esc(x.id)}"${x.auto ? ' checked' : ''}> strháva banka sama</label>
      </div>
    </div>`).join('');
  const incRows = s.income.map(x => `
    <div class="edit-row">
      <input class="input" value="${esc(x.name)}" data-inc-name="${esc(x.id)}" aria-label="Názov">
      <input class="input num" inputmode="decimal" value="${x.amount ? String(x.amount).replace('.', ',') : ''}" data-inc-amt="${esc(x.id)}" aria-label="Suma">
      <button class="del" data-inc-del="${esc(x.id)}" aria-label="Odstrániť">${ICON_CROSS}</button>
    </div>`).join('');

  return `
  <div class="section-h"><h2>Pripojenie</h2><span>${S.lastSync ? 'naposledy ' + new Date(S.lastSync).toLocaleString('sk-SK') : 'nepripojené'}</span></div>
  <label class="field"><span>Adresa webovej aplikácie z Google skriptu</span>
    <input class="input" id="connUrl" value="${esc(S.conn.url)}" placeholder="https://script.google.com/macros/s/…/exec" autocapitalize="off" spellcheck="false"></label>
  <label class="field"><span>Kľúč</span>
    <input class="input" id="connToken" type="password" value="${esc(S.conn.token)}" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
  <div class="btns"><button class="btn primary" data-act="connect">Uložiť a pripojiť</button></div>

  <div class="section-h"><h2>Obálky a limity</h2><span>na mesiac</span></div>
  <p class="hint">Platba sa zaradí podľa kľúčových slov v názve obchodu, napríklad „tesco“. Keď platbe zmeníš kategóriu, appka si obchod zapamätá sama.</p>
  ${catRows}
  <div class="btns"><button class="btn small" data-act="add-cat">Pridať kategóriu</button></div>
  ${sav ? `<label class="field" style="margin-top:14px"><span>Presuny na sporenie (nerátajú sa do výdavkov) – kľúčové slová, napr. číslo sporiaceho účtu</span>
    <input class="input" value="${esc(sav.keywords.join(', '))}" data-cat-kw="sporenie"></label>` : ''}

  <div class="section-h"><h2>Pevné platby</h2><span class="num">${money(s.fixed.reduce((a, x) => a + x.amount, 0))}</span></div>
  <p class="hint">Text z platby (názov obchodu, príjemca alebo číslo účtu) – podľa neho sa platba odškrtne sama a nezaráta sa do výdavkov. Deň splatnosti: kedy ťa upozorniť, ak platba nepríde. Bez dňa sa ráta mesiac od poslednej platby.</p>
  ${fixRows}
  <div class="btns"><button class="btn small" data-act="add-fix">Pridať pevnú platbu</button></div>
  <label class="field" style="margin-top:14px"><span>Pripomienky e-mailom a notifikáciou posielať od dňa v mesiaci (raz za mesiac, len čo je po splatnosti alebo splatné do 7 dní)</span>
    <input class="input num" inputmode="numeric" value="${s.remindDay}" data-remindday></label>
  ${pev && pev.keywords.length ? `<label class="field" style="margin-top:14px"><span>Staré kľúčové slová pevných platieb (najlepšie ich presuň k jednotlivým platbám vyššie)</span>
    <input class="input" value="${esc(pev.keywords.join(', '))}" data-cat-kw="pevne"></label>` : ''}

  <div class="section-h"><h2>Príjem</h2><span class="num">${money(s.income.reduce((a, x) => a + x.amount, 0))}</span></div>
  <p class="hint">Očakávaný príjem sa použije, kým v danom mesiaci nepríde skutočný.</p>
  ${incRows}
  <div class="btns"><button class="btn small" data-act="add-inc">Pridať príjem</button></div>
  <label class="field" style="margin-top:14px"><span>Nový mesiac začne, keď príde príjem aspoň (€)</span>
    <input class="input num" inputmode="decimal" value="${String(s.salaryMin).replace('.', ',')}" data-salarymin></label>
  <label class="field"><span>Výplata prichádza od (text z platby, podľa neho začne nový mesiac)</span>
    <input class="input" value="${esc(s.salaryFrom)}" data-salaryfrom></label>
  <label class="field"><span>Náhradný deň výplaty (ak výplata nie je zapísaná)</span>
    <input class="input num" inputmode="numeric" value="${s.payday}" data-payday></label>

  <div class="section-h"><h2>Sporenie</h2></div>
  <p class="hint">Zadaj, koľko máš teraz na sporiacom účte. Ďalej to appka počíta sama z presunov na sporenie a späť.</p>
  <label class="field"><span>Na sporiacom účte teraz (€)${s.reserve.from ? ' – zadané ' + C.dmy(s.reserve.from) : ''}</span>
    <input class="input num" inputmode="decimal" value="${s.reserve.from ? String(s.reserve.start).replace('.', ',') : ''}" data-resstart></label>
  <label class="field"><span>Každý mesiac odložiť aspoň (€)</span>
    <input class="input num" inputmode="decimal" value="${s.reserve.monthly ? String(s.reserve.monthly).replace('.', ',') : ''}" data-resgoal></label>

  <div class="section-h"><h2>Dáta</h2></div>
  <div class="btns">
    <button class="btn small" data-act="sync">Synchronizovať teraz</button>
    <button class="btn small" data-act="export">Stiahnuť zálohu</button>
    <button class="btn small" data-act="import">Obnoviť zo zálohy</button>
  </div>
  <input type="file" id="importFile" accept="application/json,.json" hidden>
  <p class="hint" style="margin-top:12px">Platieb v telefóne: ${S.tx.length}. Čaká na odoslanie: ${S.queue.length}.</p>`;
}

/* ---------------- Add / edit sheet ---------------- */

const wrap = document.getElementById('sheetWrap');
const sheet = document.getElementById('sheet');
let editing = null;

function openSheet(tx) {
  const isNew = !tx;
  editing = tx ? C.clone(tx) : { id: uid(), date: nowLocal(), amount: 0, merchant: '', category: '', note: '', source: 'manual' };
  editing.picked = false;
  editing.origCat = tx ? M.txCat(tx) : null;
  const fx = tx ? M.fixedFor(tx) : null;
  if (tx) editing.category = M.txCat(tx);
  else editing.category = ui.filter && ui.filter !== 'prijem' ? ui.filter : 'potraviny';
  if (fx) editing.category = 'pevne';
  const income = tx ? tx.amount > 0 : ui.filter === 'prijem';
  sheet.innerHTML = `<div class="grab"></div>
    <h2>${isNew ? 'Nová platba' : 'Upraviť platbu'}</h2>
    <div class="seg">
      <button type="button" data-kind="out" class="${income ? '' : 'on'}">Výdavok</button>
      <button type="button" data-kind="in" class="${income ? 'on' : ''}">Príjem</button>
    </div>
    <input class="amount-in" id="fAmount" inputmode="decimal" placeholder="0,00" value="${editing.amount ? String(Math.abs(editing.amount)).replace('.', ',') : ''}" aria-label="Suma">
    <p class="amount-cur">eur</p>
    <label class="field"><span>Obchod alebo popis</span><input class="input" id="fMerchant" value="${esc(editing.merchant)}" placeholder="napr. Tesco"></label>
    <div class="out-only" ${income ? 'hidden' : ''}>
      <div class="cats" id="fCats"></div>
      ${S.settings.fixed.length ? `<label class="field"><span>Pevná platba</span><select class="input" id="fFixed">
        <option value="">Nie je pevná platba</option>
        ${S.settings.fixed.map(f => `<option value="${esc(f.id)}"${fx === f ? ' selected' : ''}>${esc(f.name)}</option>`).join('')}
      </select></label>` : ''}
    </div>
    <div class="in-only" ${income ? '' : 'hidden'}>
      <label class="field"><span>Druh príjmu</span><select class="input" id="fRefund">
        <option value="">Príjem (výplata a pod.)</option>
        ${S.settings.categories.filter(c => !C.NOT_SPENDING.includes(c.id)).map(c => `<option value="${esc(c.id)}"${tx && M.isRefund(tx) && tx.category === c.id ? ' selected' : ''}>Vrátené peniaze – ${esc(c.name)}</option>`).join('')}
        <option value="sporenie"${tx && tx.amount > 0 && tx.category === 'sporenie' ? ' selected' : ''}>Zo sporiaceho účtu</option>
      </select></label>
    </div>
    <label class="field"><span>Dátum</span><input class="input" type="datetime-local" id="fDate" value="${esc(editing.date.slice(0, 16))}"></label>
    <label class="field"><span>Poznámka</span><input class="input" id="fNote" value="${esc(editing.note)}"></label>
    ${tx && SOURCES[tx.source] ? `<p class="hint">Zapísané automaticky: ${SOURCES[tx.source]}</p>` : ''}
    <div class="btns">
      ${isNew ? '' : '<button type="button" class="btn danger" data-act="delete">Zmazať</button>'}
      <button type="button" class="btn" data-close>Zrušiť</button>
      <button type="submit" class="btn primary">${isNew ? 'Pridať' : 'Uložiť zmeny'}</button>
    </div>`;
  drawCats();
  sheet.dataset.kind = income ? 'in' : 'out';
  sheet.dataset.isNew = isNew ? '1' : '';
  sheet.style.transform = '';
  wrap.hidden = false;
  if (isNew) setTimeout(() => document.getElementById('fAmount').focus(), 60);
}

function drawCats() {
  document.getElementById('fCats').innerHTML = S.settings.categories.map(c =>
    `<button type="button" class="chip${editing.category === c.id ? ' on' : ''}" style="--c:${color(c.color)}" data-pick="${esc(c.id)}">${esc(c.name)}</button>`).join('');
}

function closeSheet() { wrap.hidden = true; editing = null; }

// Kým si kategóriu nevyberieš sám, appka ju háda podľa názvu obchodu.
sheet.addEventListener('input', e => {
  if (e.target.id !== 'fMerchant' || !editing || editing.picked) return;
  const probe = { amount: -1, merchant: e.target.value, note: '', category: '' };
  const fx = M.fixedFor(probe);
  editing.category = fx ? 'pevne' : M.guessCategory(e.target.value);
  const sel = document.getElementById('fFixed');
  if (sel) sel.value = fx ? fx.id : '';
  drawCats();
});

sheet.addEventListener('change', e => {
  if (e.target.id !== 'fFixed' || !editing) return;
  editing.picked = true;
  if (e.target.value) editing.category = 'pevne';
  else if (editing.category === 'pevne') editing.category = M.guessCategory(document.getElementById('fMerchant').value);
  drawCats();
});

sheet.addEventListener('click', e => {
  const k = e.target.closest('button[data-kind]'); // pozor: data-kind má aj samotný formulár
  if (k) {
    sheet.dataset.kind = k.dataset.kind;
    sheet.querySelectorAll('[data-kind]').forEach(b => b.classList.toggle('on', b === k));
    sheet.querySelector('.out-only').hidden = k.dataset.kind === 'in';
    sheet.querySelector('.in-only').hidden = k.dataset.kind !== 'in';
    return;
  }
  const p = e.target.closest('[data-pick]');
  if (p) {
    editing.category = p.dataset.pick;
    editing.picked = true;
    const sel = document.getElementById('fFixed');
    if (sel && p.dataset.pick !== 'pevne') sel.value = '';
    drawCats();
    return;
  }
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
  const amt = Math.abs(C.parseMoney(document.getElementById('fAmount').value));
  if (!amt) { toast('Zadaj sumu.'); document.getElementById('fAmount').focus(); return; }
  const income = sheet.dataset.kind === 'in';
  const isNew = !!sheet.dataset.isNew;
  const merchant = document.getElementById('fMerchant').value.trim();
  const sel = document.getElementById('fFixed');
  const fixedId = income || !sel ? '' : sel.value;
  const autoFx = M.fixedFor({ amount: -1, merchant, note: document.getElementById('fNote').value, category: '' });
  const tx = Object.assign({}, editing, {
    amount: income ? amt : -amt,
    merchant,
    date: document.getElementById('fDate').value || nowLocal(),
    note: document.getElementById('fNote').value.trim(),
    // Pri úprave bez zmeny kategórie nechaj pôvodnú (aby platba naďalej sledovala kľúčové slová).
    category: income ? (document.getElementById('fRefund').value || 'prijem') : fixedId ? 'pevne' : (editing.picked || isNew) ? editing.category : (S.tx.find(t => t.id === editing.id) || editing).category
  });
  delete tx.picked; delete tx.origCat;
  if (!income) {
    if (fixedId) tx.fixedId = fixedId;
    else if (autoFx || editing.fixedId) tx.fixedId = 'none'; // ručne zrušené priradenie k pevnej platbe
    else delete tx.fixedId;
  } else delete tx.fixedId;
  const ops = [];
  let learned = '';
  if (!income && merchant && (editing.picked || fixedId)) {
    learned = learn(merchant, tx.category, fixedId);
    if (learned) ops.push({ action: 'settings', settings: C.clone(S.settings) });
  }
  ops.unshift({ action: 'upsert', tx: C.normalizeTx(tx) });
  commit(ops);
  closeSheet();
  toast(learned || (isNew ? 'Platba pridaná' : 'Zmeny uložené'));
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
  render();
  window.scrollTo(0, 0);
});
document.getElementById('prevMonth').onclick = () => { ui.month = C.shiftMonth(ui.month, -1); render(); };
document.getElementById('nextMonth').onclick = () => { ui.month = C.shiftMonth(ui.month, 1); render(); };
document.getElementById('addBtn').onclick = () => openSheet(null);
document.getElementById('syncBtn').onclick = () => sync();

function markPaid(id, key) {
  const m = S.settings.paid[key] = S.settings.paid[key] || {};
  m[id] = key === M.currentPeriod() ? C.ymd(new Date()) : true;
}

view.addEventListener('click', e => {
  const t = e.target;
  const env = t.closest('[data-env]');
  if (env) { ui.filter = env.dataset.env; ui.tab = 'tx'; render(); window.scrollTo(0, 0); return; }
  const f = t.closest('[data-filter]');
  if (f) { ui.filter = f.dataset.filter || null; render(); return; }
  const row = t.closest('[data-tx]');
  if (row) { const tx = S.tx.find(x => x.id === row.dataset.tx); if (tx) openSheet(tx); return; }
  const go = t.closest('[data-go]');
  if (go) { ui.tab = go.dataset.go; render(); return; }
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
  else if ('resgoal' in d) { s.reserve.monthly = C.parseMoney(el.value); }
  else if ('payday' in d) { s.payday = Math.min(28, Math.max(1, Math.round(C.parseMoney(el.value)) || 9)); }
  else return;
  // Uloží sa bez prekreslenia, aby písanie neskákalo.
  settingsDirty = true;
  clearTimeout(settingsTimer);
  settingsTimer = setTimeout(() => {
    S.queue = S.queue.filter(o => o.action !== 'settings');
    S.queue.push({ action: 'settings', settings: C.clone(S.settings) });
    settingsDirty = false;
    save();
    M = model();
    ui.month = M.currentPeriod();
    sync();
  }, 900);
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
  } else if (a === 'balance') {
    const cur = M.account();
    const v = prompt('Koľko máš teraz na bežnom účte (€)? Pozri v aplikácii Tatra banky.', cur ? String(Math.round(cur.now * 100) / 100).replace('.', ',') : '');
    if (v == null || !v.trim()) return;
    s.balance = { amount: C.parseMoney(v), at: nowLocal() };
    saveSettings();
    toast('Stav účtu uložený');
  } else if (a === 'sync') {
    sync();
  } else if (a === 'export') {
    const blob = new Blob([JSON.stringify({ tx: S.tx, settings: S.settings }, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'rozpocet-zaloha-' + nowLocal().slice(0, 10) + '.json';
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
