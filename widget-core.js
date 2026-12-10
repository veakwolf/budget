// Rozpočet – jadro widgetu. Načítava ho malý zavádzač v Scriptable (widget-loader.js),
// takže zmeny tu sa do widgetu dostanú samy. Žiadne tajné údaje tu nie sú.
// Premenné URL_SKRIPTU a KLUC dodá zavádzač.
//
// Okrem widgetu posiela aj notifikácie, keď nejaká pevná platba nepríde do splatnosti.
// Spoľahlivo to funguje, keď skript spúšťa aj automatizácia v Skratkách (napr. denne o 9:00) – návod v README.

const RAW = 'https://raw.githubusercontent.com/veakwolf/budget/main/';
const C = {
  bg: new Color('#141933'),
  text: new Color('#ECEAF6'),
  muted: new Color('#9A9CC0'),
  mint: new Color('#5EE0AE'),
  amber: new Color('#F4C152'),
  coral: new Color('#FF7466'),
  bar: new Color('#262D55')
};
const fm = FileManager.local();
const docs = fm.documentsDirectory();
const file = name => fm.joinPath(docs, name);

function readJSON(name, fallback) {
  try { return fm.fileExists(file(name)) ? JSON.parse(fm.readString(file(name))) : fallback; } catch (e) { return fallback; }
}

// Spoločné výpočty z appky (calc.js); bez internetu posledná uložená verzia.
async function loadCalc() {
  let code = null;
  try {
    const r = new Request(RAW + 'calc.js?t=' + Date.now());
    r.timeoutInterval = 15;
    code = await r.loadString();
    if (!/var BudgetCalc/.test(code)) throw new Error('neúplný kód');
    fm.writeString(file('rozpocet-calc.js'), code);
  } catch (e) {
    code = fm.fileExists(file('rozpocet-calc.js')) ? fm.readString(file('rozpocet-calc.js')) : null;
  }
  if (!code) throw new Error('chýbajú výpočty, treba internet');
  return new Function(code + '\nreturn BudgetCalc;')();
}

// Kľúč ide v tele požiadavky, nie v adrese (adresy sa ukladajú v logoch Google).
async function fetchData() {
  let last;
  for (let i = 0; i < 2; i++) {
    try {
      const req = new Request(URL_SKRIPTU);
      req.method = 'POST';
      req.body = JSON.stringify({ action: 'all', token: KLUC });
      req.timeoutInterval = 40;
      const d = await req.loadJSON();
      if (!d.ok) throw new Error(d.error || 'Chyba servera');
      return d;
    } catch (e) { last = e; }
  }
  throw last;
}

function money(n, dec) {
  const v = Math.round(n * 100) / 100;
  return v.toLocaleString('sk-SK', { minimumFractionDigits: dec ? 2 : 0, maximumFractionDigits: dec ? 2 : 0 }) + ' €';
}

function compute(B, data) {
  const m = B.model(data, new Date());
  const key = m.currentPeriod();
  const d = m.monthData(key);
  const dl = m.daysLeft(key);
  const pace = m.pace(key);
  const envs = m.settings.categories
    .filter(c => B.NOT_SPENDING.indexOf(c.id) < 0 && c.limit > 0)
    .map(c => ({ name: c.name, color: c.color, limit: c.limit, left: c.limit - (d.byCat[c.id] || 0), pace: pace.envs[c.id] }))
    .sort((a, b) => a.left / a.limit - b.left / b.limit);
  return { left: d.left, perDay: dl > 0 ? d.left / dl : 0, waiting: m.waitingSalary(key), frac: pace.frac, envs, due: m.dueList() };
}

function bar(stack, ratio, color, width, marker) {
  const ctx = new DrawContext();
  ctx.size = new Size(width, 8);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const p1 = new Path(); p1.addRoundedRect(new Rect(0, 1, width, 6), 3, 3);
  ctx.addPath(p1); ctx.setFillColor(C.bar); ctx.fillPath();
  const w = Math.max(0, Math.min(1, ratio)) * width;
  if (w > 0) {
    const p2 = new Path(); p2.addRoundedRect(new Rect(0, 1, w, 6), 3, 3);
    ctx.addPath(p2); ctx.setFillColor(color); ctx.fillPath();
  }
  if (marker > 0 && marker < 1) { ctx.setFillColor(C.text); ctx.fillRect(new Rect(marker * width - 1, 0, 2, 8)); }
  const img = stack.addImage(ctx.getImage());
  img.imageSize = new Size(width, 8);
}

function build(B, r, family, error) {
  const w = new ListWidget();
  w.backgroundColor = C.bg;
  w.setPadding(14, 14, 12, 14);
  w.refreshAfterDate = new Date(Date.now() + 30 * 60 * 1000);

  const label = w.addText(error ? 'Rozpočet' : 'Ostáva tento mesiac');
  label.font = Font.mediumSystemFont(12);
  label.textColor = C.muted;

  if (error) {
    w.addSpacer(6);
    const e = w.addText(error);
    e.font = Font.systemFont(12);
    e.textColor = C.coral;
    return w;
  }

  const big = w.addText(money(r.left, false));
  big.font = Font.heavyRoundedSystemFont(family === 'small' ? 30 : 34);
  big.textColor = r.left < 0 ? C.coral : C.text;
  big.minimumScaleFactor = 0.6;

  const pd = w.addText(r.waiting ? 'Čakám na výplatu' : r.left > 0 ? money(r.perDay, true) + ' na deň' : 'Prečerpané');
  pd.font = Font.mediumSystemFont(13);
  pd.textColor = r.waiting ? C.amber : r.left > 0 ? C.mint : C.coral;

  const due = r.due;
  if (family === 'small') {
    if (due.length) {
      w.addSpacer(4);
      const t = w.addText((due[0].state === 'overdue' ? '⚠ ' : '') + due[0].f.name + (due.length > 1 ? ' +' + (due.length - 1) : ''));
      t.font = Font.semiboldSystemFont(12);
      t.textColor = due[0].state === 'overdue' ? C.coral : C.amber;
      t.lineLimit = 1;
    }
  } else {
    w.addSpacer(6);
    let rows = 0;
    for (const s of due.slice(0, 2)) {
      const t = w.addText((s.state === 'overdue' ? '⚠ ' : '') + s.f.name + ' – ' + B.dueText(s));
      t.font = Font.semiboldSystemFont(11);
      t.textColor = s.state === 'overdue' ? C.coral : C.amber;
      t.lineLimit = 1;
      t.minimumScaleFactor = 0.8;
      w.addSpacer(3);
      rows++;
    }
    for (const e of r.envs.slice(0, 3 - rows)) {
      const row = w.addStack();
      row.centerAlignContent();
      const n = row.addText(e.name);
      n.font = Font.systemFont(11);
      n.textColor = C.text;
      n.lineLimit = 1;
      row.addSpacer();
      const v = row.addText(money(e.left, false));
      v.font = Font.semiboldSystemFont(11);
      v.textColor = e.left < 0 ? C.coral : e.pace && e.pace.state === 'ahead' ? C.amber : C.text;
      w.addSpacer(2);
      bar(w, 1 - e.left / e.limit, e.left < 0 ? C.coral : new Color(e.color || '#5EE0AE'), 290, r.frac);
      w.addSpacer(3);
    }
  }

  w.addSpacer();
  const now = new Date();
  const upd = w.addText('Aktualizované ' + B.pad(now.getHours()) + ':' + B.pad(now.getMinutes()));
  upd.font = Font.systemFont(9);
  upd.textColor = C.muted;
  return w;
}

// Notifikácia: po splatnosti raz denne, „čoskoro splatné“ raz. V noci nič.
async function notify(B, due) {
  const h = new Date().getHours();
  if (h < 8 || h >= 21) return;
  const today = B.ymd(new Date());
  const sent = readJSON('rozpocet-notif.json', {});
  for (const k of Object.keys(sent)) if (B.daysBetween(sent[k], today) > 40) delete sent[k];
  for (const s of due) {
    const key = s.f.id + '|' + s.next + '|' + (s.state === 'overdue' ? today : 'soon');
    if (sent[key]) continue;
    const n = new Notification();
    n.title = (s.state === 'overdue' ? 'Nezaplatené: ' : 'Čoskoro splatné: ') + s.f.name;
    n.body = money(s.f.amount, true) + ', ' + B.dueText(s) + '. Platbu som zatiaľ nenašiel.';
    n.threadIdentifier = 'rozpocet';
    await n.schedule();
    sent[key] = today;
  }
  fm.writeString(file('rozpocet-notif.json'), JSON.stringify(sent));
}

const family = config.widgetFamily || 'medium';
let widget, B = null, result = null;
try {
  B = await loadCalc();
  let data, stale = false;
  try {
    data = await fetchData();
    fm.writeString(file('rozpocet-data.json'), JSON.stringify(data));
  } catch (e) {
    data = readJSON('rozpocet-data.json', null); // výpadok: posledné uložené dáta
    if (!data) throw new Error('Nepodarilo sa načítať: ' + e.message);
    stale = true;
  }
  result = compute(B, data);
  widget = build(B, result, family);
  if (stale) widget.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000);
  await notify(B, result.due);
} catch (e) {
  widget = build(B, null, family, e.message);
  widget.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000);
}

if (config.runsInWidget) Script.setWidget(widget);
else if (config.runsInApp) await widget.presentMedium();
else Script.setShortcutOutput(result ? result.due.map(s => s.f.name + ': ' + B.dueText(s)).join('\n') || 'Všetko zaplatené' : 'Chyba');
Script.complete();
