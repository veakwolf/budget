// Rozpočet – jadro widgetu. Načítava ho malý zavádzač v Scriptable (widget-loader.js),
// takže zmeny tu sa do widgetu dostanú samy. Žiadne tajné údaje tu nie sú.
// Premenné URL_SKRIPTU a KLUC dodá zavádzač.

const C = {
  bg: new Color('#141933'),
  text: new Color('#ECEAF6'),
  muted: new Color('#9A9CC0'),
  mint: new Color('#5EE0AE'),
  coral: new Color('#FF7466'),
  bar: new Color('#262D55')
};

async function ask(title, key, placeholder) {
  const a = new Alert();
  a.title = title;
  a.addTextField(placeholder, Keychain.contains(key) ? Keychain.get(key) : '');
  a.addAction('Uložiť');
  a.addCancelAction('Zrušiť');
  if ((await a.present()) === -1) return null;
  const v = a.textFieldValue(0).trim();
  if (v) Keychain.set(key, v);
  return v;
}

async function setup() {
  await ask('Adresa Google skriptu', K_URL, 'https://script.google.com/macros/s/…/exec');
  await ask('Kľúč', K_TOKEN, 'kľúč z appky Rozpočet');
}

function pad(n) { return String(n).padStart(2, '0'); }
function money(n, dec) {
  const v = Math.round(n * 100) / 100;
  return v.toLocaleString('sk-SK', { minimumFractionDigits: dec ? 2 : 0, maximumFractionDigits: dec ? 2 : 0 }) + ' €';
}

function compute(data) {
  const s = data.settings || {};
  const cats = s.categories || [];
  const now = new Date();
  const pd = Math.min(28, Math.max(1, Math.round(Number(s.payday)) || 9));
  const minSal = Number(s.salaryMin) > 0 ? Number(s.salaryMin) : 600;
  const all = data.tx || [];
  const mk = d => d.getFullYear() + '-' + pad(d.getMonth() + 1);
  const shift = (k, n) => { const [yy, mm] = k.split('-').map(Number); return mk(new Date(yy, mm - 1 + n, 1)); };
  const salaryAt = k => all.filter(t => Number(t.amount) >= minSal && t.category !== 'sporenie' && String(t.date).slice(0, 7) === k)
    .map(t => String(t.date).slice(0, 16)).sort()[0] || null;
  const thisKey = mk(now);
  const key = salaryAt(thisKey) ? thisKey : shift(thisKey, -1);
  const from = salaryAt(key) || key + '-' + pad(pd);
  const nextSal = salaryAt(shift(key, 1));
  const to = nextSal || '9999-12-31';
  const endD = new Date((nextSal || shift(key, 1) + '-' + pad(pd)).slice(0, 10) + 'T00:00');
  const tx = all.filter(t => { const d = String(t.date).slice(0, 16); return d >= from && d < to; });
  const guess = m => {
    const low = String(m || '').toLowerCase();
    for (const c of cats) for (const k of c.keywords || []) if (k && low.includes(String(k).toLowerCase())) return c.id;
    return 'ostatne';
  };
  const catOf = t => (cats.find(c => c.id === t.category) ? t.category : guess(t.merchant));
  const incomeLogged = tx.filter(t => t.amount > 0 && t.category !== 'sporenie').reduce((a, t) => a + Number(t.amount), 0);
  const incomeExpected = (s.income || []).reduce((a, i) => a + Number(i.amount || 0), 0);
  const income = Math.max(incomeLogged, incomeExpected);
  const fixed = (s.fixed || []).reduce((a, f) => a + Number(f.amount || 0), 0);
  const byCat = {};
  let variable = 0;
  for (const t of tx) {
    if (t.amount >= 0) continue;
    const c = catOf(t);
    if (c === 'pevne' || c === 'sporenie') continue;
    byCat[c] = (byCat[c] || 0) - Number(t.amount);
    variable -= Number(t.amount);
  }
  const left = income - fixed - variable;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysLeft = Math.max(1, Math.round((endD - today) / 86400000));
  const envs = cats
    .filter(c => c.id !== 'pevne' && c.id !== 'sporenie' && Number(c.limit) > 0)
    .map(c => ({ name: c.name, color: c.color, limit: Number(c.limit), left: Number(c.limit) - (byCat[c.id] || 0) }))
    .sort((a, b) => a.left / a.limit - b.left / b.limit);
  return { left, perDay: daysLeft > 0 ? left / daysLeft : 0, envs };
}

function bar(stack, ratio, color, width) {
  const ctx = new DrawContext();
  ctx.size = new Size(width, 6);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const p1 = new Path(); p1.addRoundedRect(new Rect(0, 0, width, 6), 3, 3);
  ctx.addPath(p1); ctx.setFillColor(C.bar); ctx.fillPath();
  const w = Math.max(0, Math.min(1, ratio)) * width;
  if (w > 0) {
    const p2 = new Path(); p2.addRoundedRect(new Rect(0, 0, w, 6), 3, 3);
    ctx.addPath(p2); ctx.setFillColor(color); ctx.fillPath();
  }
  const img = stack.addImage(ctx.getImage());
  img.imageSize = new Size(width, 6);
}

function build(r, family, error) {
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

  const pd = w.addText(r.left > 0 ? money(r.perDay, true) + ' na deň' : 'Prečerpané');
  pd.font = Font.mediumSystemFont(13);
  pd.textColor = r.left > 0 ? C.mint : C.coral;

  if (family !== 'small') {
    w.addSpacer(8);
    for (const e of r.envs.slice(0, 3)) {
      const row = w.addStack();
      row.centerAlignContent();
      const n = row.addText(e.name);
      n.font = Font.systemFont(11);
      n.textColor = C.text;
      n.lineLimit = 1;
      row.addSpacer();
      const v = row.addText(money(e.left, false));
      v.font = Font.semiboldSystemFont(11);
      v.textColor = e.left < 0 ? C.coral : C.text;
      w.addSpacer(2);
      bar(w, 1 - e.left / e.limit, e.left < 0 ? C.coral : new Color(e.color || '#5EE0AE'), 290);
      w.addSpacer(4);
    }
  }

  w.addSpacer();
  const now = new Date();
  const upd = w.addText('Aktualizované ' + pad(now.getHours()) + ':' + pad(now.getMinutes()));
  upd.font = Font.systemFont(9);
  upd.textColor = C.muted;
  return w;
}


const family = config.widgetFamily || 'medium';
let widget;
const fmD = FileManager.local();
const dataCache = fmD.joinPath(fmD.documentsDirectory(), 'rozpocet-data.json');
async function fetchData() {
  let last;
  for (let i = 0; i < 2; i++) {
    try {
      const req = new Request(URL_SKRIPTU + '?action=all&token=' + encodeURIComponent(KLUC));
      req.timeoutInterval = 40;
      const d = await req.loadJSON();
      if (!d.ok) throw new Error(d.error || 'Chyba servera');
      return d;
    } catch (e) { last = e; }
  }
  throw last;
}
try {
  const data = await fetchData();
  fmD.writeString(dataCache, JSON.stringify(data));
  widget = build(compute(data), family);
} catch (e) {
  if (fmD.fileExists(dataCache)) {
    widget = build(compute(JSON.parse(fmD.readString(dataCache))), family);
  } else {
    widget = build(null, family, 'Nepodarilo sa načítať: ' + e.message);
  }
  widget.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000);
}
if (config.runsInWidget) Script.setWidget(widget);
else await widget.presentMedium();
Script.complete();
