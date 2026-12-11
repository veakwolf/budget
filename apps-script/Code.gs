/**
 * Rozpočet – backend v Google tabuľke.
 *
 * Tento skript beží v TVOJOM Google účte. Appka v iPhone a skratka pre Apple Pay
 * sem posielajú platby a čítajú ich odtiaľto. Bez kľúča (TOKEN) sa k dátam nikto nedostane.
 *
 * Kľúč nikomu neposielaj a nedávaj ho do GitHubu.
 *
 * Po vložení kódu: ulož (Ctrl+S), hore vyber funkciu zapnutAutomatizaciu a stlač ▶ Spustiť (raz).
 * Potom Nasadiť → Spravovať nasadenia → ceruzka → Verzia: Nová verzia → Nasadiť (adresa …/exec ostane rovnaká).
 */
const TOKEN = 'SEM_KLUC';
const TZ = 'Europe/Bratislava';
const TX_SHEET = 'Transakcie';
const SET_SHEET = 'Nastavenia';
const MAIN_ACCOUNT = 'SEM_CISLO_UCTU';   // bežný účet, z ktorého sa čítajú B-maily
const SAVINGS = 'SEM_SPORIACI_UCET';      // sporiaci účet – presuny naň nie sú výdavok
const HEAD = ['id', 'datum', 'suma', 'obchod', 'kategoria', 'poznamka', 'zdroj', 'zmazane', 'upravene'];

/* Počiatočné nastavenia – použijú sa len pri úplne prvom spustení. Potom sa menia v appke. */
const SEED = {
  categories: [
    { id: 'potraviny', name: 'Potraviny', limit: 190, color: '#5EE0AE',
      keywords: ['tesco', 'coop', 'billa', 'lidl', 'kaufland', 'jednota', 'framipek', 'fresh', 'c022'] },
    { id: 'praca', name: 'Jedlo v práci', limit: 35, color: '#F4C152',
      keywords: ['top-relax', 'top relax'] },
    { id: 'vonku', name: 'Rozvoz a jedlo vonku', limit: 30, color: '#FF9F6B',
      keywords: ['wolt', 'foodora', 'bolt', 'pizza', 'vietfood', 'kebab', 'mcdonald', 'kfc', 'glacio'] },
    { id: 'doprava', name: 'Doprava', limit: 20, color: '#7FB2FF',
      keywords: ['arboria', 'arriva', 'zssk', 'uber', 'slovak lines'] },
    { id: 'hry', name: 'Hry', limit: 30, color: '#B79BFF',
      keywords: ['ricerotations', 'riserotations', 'funpay', 'g2g', 'raidbots', 'steam', 'eneba', 'freehourboost'] },
    { id: 'drogeria', name: 'Drogéria', limit: 35, color: '#FF8FC7',
      keywords: ['dm drogerie', 'drogerie', 'notino', 'rossmann', 'teta'] },
    { id: 'ostatne', name: 'Ostatné', limit: 50, color: '#9A9CC0', keywords: [] },
    { id: 'sporenie', name: 'Sporenie a presuny', limit: 0, color: '#6FD3E8', keywords: [] },
    { id: 'pevne', name: 'Pevné platby', limit: 0, color: '#6B7099',
      keywords: ['orange', 'zse', 'energetika', 'swan', 'blizzard', 'anthropic', 'claude', 'google', 'real-debrid', 'twitch', 'itunes', 'apple.com'] }
  ],
  fixed: [
    { id: 'najom', name: 'Nájom', amount: 280.14 },
    { id: 'garaz1', name: 'Garáž', amount: 32.06 },
    { id: 'garaz2', name: 'Garáž 2 (zrušiť)', amount: 32.06 },
    { id: 'orange', name: 'Orange – 2 paušály a splátky', amount: 90.45 },
    { id: 'zse', name: 'Elektrina ZSE', amount: 30 },
    { id: 'swan', name: 'Internet SWAN', amount: 23.06 },
    { id: 'claude', name: 'Claude', amount: 22.14 },
    { id: 'wow', name: 'WoW predplatné', amount: 12.99 },
    { id: 'google', name: 'Google One 2 TB', amount: 9.99 },
    { id: 'rd', name: 'Real-Debrid', amount: 9.00 },
    { id: 'twitch', name: 'Twitch', amount: 4.99 },
    { id: 'banka', name: 'Poplatok za účet', amount: 5.00 }
  ],
  income: [
    { id: 'vyplata', name: 'Výplata', amount: 921 },
    { id: 'urad', name: 'Úrad práce (brat)', amount: 446.30 }
  ],
  paid: {}
};

function doGet(e) {
  return handle_((e && e.parameter) || {});
}

function doPost(e) {
  let body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    body = {};
  }
  const params = (e && e.parameter) || {};
  Object.keys(params).forEach(function (k) {
    if (body[k] === undefined) body[k] = params[k];
  });
  return handle_(body);
}

function handle_(p) {
  if (String(p.token || '') !== TOKEN) return out_({ ok: false, error: 'Nesprávny kľúč.' });
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    switch (p.action) {
      case 'ping':
        return out_({ ok: true });
      case 'all':
        // Pri otvorení appky najprv pozri nové B-maily (napr. trvalý príkaz), nech sa pevné platby hneď odškrtnú.
        if (p.mail) { try { checkBankMail_(); } catch (err) {} }
        // S „since“ vráti len platby zmenené odvtedy (appka nemusí zakaždým sťahovať celú históriu).
        if (p.since) return out_(Object.assign({ ok: true, delta: true, settings: readSettings_(), now: now_() }, readTxSince_(String(p.since))));
        return out_({ ok: true, tx: readTx_(), settings: readSettings_(), now: now_() });
      case 'applepay':
        return out_({ ok: true, tx: addApplePay_(p) });
      case 'upsert':
        return out_({ ok: true, tx: upsertTx_(p.tx) });
      case 'delete':
        deleteTx_(p.id);
        return out_({ ok: true });
      case 'settings':
        saveSettings_(p.settings);
        return out_({ ok: true });
      case 'batch':
        (p.ops || []).forEach(function (op) {
          if (op.action === 'upsert') upsertTx_(op.tx);
          else if (op.action === 'delete') deleteTx_(op.id);
          else if (op.action === 'settings') saveSettings_(op.settings);
        });
        return out_({ ok: true });
      default:
        return out_({ ok: false, error: 'Neznáma akcia.' });
    }
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- Tabuľky ---------- */

function txSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(TX_SHEET);
  if (!sh) {
    sh = ss.insertSheet(TX_SHEET);
    sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('A:B').setNumberFormat('@');
    sh.getRange('D:I').setNumberFormat('@');
  }
  return sh;
}

function setSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SET_SHEET);
  if (!sh) {
    sh = ss.insertSheet(SET_SHEET);
    sh.getRange('A1').setValue('Nastavenia appky (neupravuj ručne)');
    sh.getRange('A2').setNumberFormat('@').setValue(JSON.stringify(SEED));
  }
  return sh;
}

function readSettings_() {
  const raw = setSheet_().getRange('A2').getValue();
  let s;
  try {
    s = raw ? JSON.parse(raw) : SEED;
  } catch (err) {
    s = SEED;
  }
  // Presuny na sporiaci účet appka spozná podľa jeho čísla (aj staršie platby zapísané ako Ostatné).
  const sav = (s.categories || []).filter(function (c) { return c.id === 'sporenie'; })[0];
  if (sav && SAVINGS && !/^SEM_/.test(SAVINGS)) {
    sav.keywords = sav.keywords || [];
    if (sav.keywords.indexOf(SAVINGS) === -1) sav.keywords.push(SAVINGS);
  }
  return s;
}

function saveSettings_(settings) {
  if (!settings || typeof settings !== 'object') return;
  setSheet_().getRange('A2').setNumberFormat('@').setValue(JSON.stringify(settings));
}

function fmtDate_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, "yyyy-MM-dd'T'HH:mm");
  return String(v || '');
}

function rowToTx_(r) {
  return {
    id: String(r[0]),
    date: fmtDate_(r[1]),
    amount: Number(r[2]) || 0,
    merchant: String(r[3] || ''),
    category: String(r[4] || ''),
    note: String(r[5] || ''),
    source: String(r[6] || '')
  };
}

function readTx_() {
  const sh = txSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const rows = sh.getRange(2, 1, last - 1, HEAD.length).getValues();
  return rows
    .filter(function (r) { return r[0] && String(r[7]) !== 'true' && r[7] !== true; })
    .map(rowToTx_);
}

function readTxSince_(since) {
  const sh = txSheet_();
  const last = sh.getLastRow();
  const res = { tx: [], deleted: [] };
  if (last < 2) return res;
  sh.getRange(2, 1, last - 1, HEAD.length).getValues().forEach(function (r) {
    if (!r[0] || fmtDate_(r[8]) < since) return;
    if (String(r[7]) === 'true' || r[7] === true) res.deleted.push(String(r[0]));
    else res.tx.push(rowToTx_(r));
  });
  return res;
}

function findRow_(sh, id) {
  const last = sh.getLastRow();
  if (last < 2) return -1;
  const ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === String(id)) return i + 2;
  }
  return -1;
}

function now_() {
  return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm");
}

function upsertTx_(tx) {
  if (!tx || !tx.id) throw new Error('Chýba id platby.');
  const sh = txSheet_();
  const row = [
    String(tx.id),
    String(tx.date || now_()),
    Number(tx.amount) || 0,
    String(tx.merchant || ''),
    String(tx.category || ''),
    String(tx.note || ''),
    String(tx.source || 'manual'),
    'false',
    now_()
  ];
  const at = findRow_(sh, tx.id);
  if (at > 0) sh.getRange(at, 1, 1, HEAD.length).setValues([row]);
  else sh.appendRow(row);
  return rowToTx_(row);
}

function deleteTx_(id) {
  const sh = txSheet_();
  const at = findRow_(sh, id);
  if (at > 0) sh.getRange(at, 8, 1, 2).setValues([['true', now_()]]);
}

/* ---------- Apple Pay zo skratky ---------- */

function parseAmount_(v) {
  if (typeof v === 'number') return v;
  let s = String(v || '').replace(/[^\d,.\-]/g, '');
  const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
  if (lc > -1 && ld > -1) {
    s = lc > ld ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lc > -1) {
    s = s.replace(',', '.');
  }
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}

function categorize_(merchant, settings) {
  const m = String(merchant || '').toLowerCase();
  const cats = (settings && settings.categories) || [];
  for (let i = 0; i < cats.length; i++) {
    const kws = cats[i].keywords || [];
    for (let j = 0; j < kws.length; j++) {
      if (kws[j] && m.indexOf(String(kws[j]).toLowerCase()) > -1) return cats[i].id;
    }
  }
  return 'ostatne';
}

function addApplePay_(p) {
  const raw = String(p.amount === undefined ? '' : p.amount);
  const amount = Math.abs(parseAmount_(raw));
  const merchant = String(p.merchant || 'Apple Pay').trim();
  let note = '';
  if (/\$|USD/i.test(raw)) note = 'Pôvodne v USD: ' + raw;
  else if (raw && !/€|EUR/i.test(raw) && /[A-Za-z£]/.test(raw)) note = 'Pôvodná suma: ' + raw;
  const tx = {
    id: 'ap-' + Utilities.getUuid(),
    date: now_(),
    amount: -amount,
    merchant: merchant,
    category: categorize_(merchant, readSettings_()),
    note: note,
    source: 'applepay'
  };
  return upsertTx_(tx);
}

/* Spusti raz ručne v editore (▶ Spustiť), aby sa vytvorili hárky a povolil prístup. */
function setup() {
  txSheet_();
  setSheet_();
  Logger.log('Hotovo. Hárky „Transakcie“ a „Nastavenia“ sú pripravené.');
}

/* ---------- B-mail z Tatra banky (prevody a príjmy) ---------- */

function parseBmail_(subject, body) {
  const text = String(body || '').replace(/\r/g, '');
  const m = text.match(/at (\d{2})\/(\d{2})\/(\d{4}),\s*(\d{1,2}):(\d{2}) the balance on your (\w+) (SK[0-9A-Z]+) was (decreased|increased) by ([\d.,\s]+) EUR/i);
  if (!m) return null;
  const idm = String(subject || '').match(/ID=([^)\s]+)/);
  const desc = (text.match(/Transaction description:\s*(.+)/i) || [])[1] || '';
  const party = (text.match(/Counterparty account:\s*(.+)/i) || [])[1] || '';
  const p = n => String(n).padStart(2, '0');
  return {
    bankId: idm ? idm[1] : '',
    date: m[3] + '-' + m[2] + '-' + m[1] + 'T' + p(m[4]) + ':' + m[5],
    account: m[7],
    debit: m[8].toLowerCase() === 'decreased',
    amount: parseAmount_(m[9].replace(/\s/g, '')),
    desc: desc.trim(),
    party: party.trim()
  };
}

function minutesBetween_(a, b) {
  const t = s => new Date(s.replace('T', ' ') + ':00').getTime();
  return Math.abs(t(a) - t(b)) / 60000;
}

function checkBankMail() {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    checkBankMail_();
  } finally {
    lock.releaseLock();
  }
}

function checkBankMail_() {
  {
    const props = PropertiesService.getScriptProperties();
    const used = JSON.parse(props.getProperty('matchedApplePay') || '[]');
    const settings = readSettings_();
    const sh = txSheet_();
    const threads = GmailApp.search('from:b-mail@tatrabanka.sk newer_than:7d', 0, 50);
    let all = null, gotIncome = false;
    threads.forEach(function (th) {
      th.getMessages().forEach(function (msg) {
        const b = parseBmail_(msg.getSubject(), msg.getPlainBody());
        if (!b || !b.amount) return;
        if (b.account.indexOf(MAIN_ACCOUNT) === -1) return;    // sporiaci účet – pohyb sa ukáže na bežnom
        const id = 'bm-' + (b.bankId || msg.getId());
        if (findRow_(sh, id) > 0) return;                        // už spracované (aj ak si ho zmazal)

        const isTransfer = /^platba/i.test(b.desc) || !!b.party;
        const digits = function (x) { return String(x || '').replace(/\D/g, ''); };
        const toSavings = SAVINGS && (digits(b.desc).indexOf(SAVINGS) > -1 || digits(b.party).indexOf(SAVINGS) > -1);

        // Platba kartou, ktorú už zapísalo Apple Pay → nezapisovať druhýkrát.
        if (b.debit && !isTransfer) {
          all = all || readTx_();
          const twin = all.find(function (t) {
            return t.source === 'applepay' && used.indexOf(t.id) === -1 &&
              Math.abs(Math.abs(t.amount) - b.amount) < 0.005 && minutesBetween_(t.date, b.date) <= 7 * 24 * 60;
          });
          if (twin) {
            used.push(twin.id);
            upsertTx_({ id: id, date: b.date, amount: 0, merchant: 'zhoda s Apple Pay', category: 'sporenie', note: twin.id, source: 'bmail-dup' });
            deleteTx_(id);
            return;
          }
        }

        const merchant = b.party || b.desc || (b.debit ? 'Platba' : 'Príjem');
        let category;
        if (toSavings) category = 'sporenie';
        else if (!b.debit) category = 'prijem';
        else category = categorize_(merchant + ' ' + b.desc, settings);

        if (!b.debit && !toSavings) gotIncome = true;
        upsertTx_({
          id: id,
          date: b.date,
          amount: b.debit ? -b.amount : b.amount,
          merchant: merchant,
          category: category,
          note: b.desc && b.party ? b.desc : '',
          source: 'bmail'
        });
      });
    });
    props.setProperty('matchedApplePay', JSON.stringify(used.slice(-300)));
    if (gotIncome) { try { mesacnySuhrn_(); } catch (err) { Logger.log('Súhrn: ' + err.message); } }
  }
}

/* Keď príde výplata, pošle súhrn mesiaca, ktorý práve skončil (raz za mesiac). */
function mesacnySuhrn_() {
  const B = rozpocetCalc_();
  const M = B.model({ tx: readTx_(), settings: readSettings_() }, new Date());
  const cur = M.currentPeriod();
  if (!M.salaryAt(cur)) return;
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('suhrnOdoslany') === cur) return;
  const key = B.shiftMonth(cur, -1);
  const d = M.monthData(key);
  const eur = function (n) { return (Math.round(n * 100) / 100).toFixed(2).replace('.', ',') + ' €'; };
  const lines = [];
  lines.push('Mesiac ' + M.monthLabel(key));
  lines.push('');
  lines.push('Príjem: ' + eur(d.incomeLogged));
  lines.push('Pevné platby: ' + eur(d.fixed));
  lines.push('Ostatné výdavky: ' + eur(d.variable));
  const rest = d.incomeLogged - d.fixed - d.variable - d.saved;
  lines.push((rest >= 0 ? 'Ostalo (po sporení): ' : 'Prečerpané: ') + eur(Math.abs(rest)));
  const saved = M.savedIn(key), goal = M.settings.reserve.monthly;
  lines.push('Odložené na sporenie: ' + eur(saved) + (goal ? ' z ' + eur(goal) + (saved >= goal ? ' – splnené' : ' – chýba ' + eur(goal - saved)) : ''));
  const res = M.reserve();
  if (res) lines.push('Na sporiacom účte: ' + eur(res.balance));
  lines.push('');
  lines.push('Obálky:');
  const hist = M.history(key, 4).filter(function (h) { return h.key !== key; });
  M.settings.categories.forEach(function (c) {
    if (B.NOT_SPENDING.indexOf(c.id) > -1) return;
    const spent = d.byCat[c.id] || 0;
    if (!spent && !c.limit) return;
    const avg = hist.length ? hist.reduce(function (a, h) { return a + (h.byCat[c.id] || 0); }, 0) / hist.length : null;
    lines.push('• ' + c.name + ': ' + eur(spent) + (c.limit ? ' z ' + eur(c.limit) + (spent > c.limit ? ' – NAD LIMIT' : '') : '') +
      (avg != null ? ' (priemer ' + eur(avg) + ')' : ''));
  });
  const top = M.topMerchants(key, 5);
  if (top.length) {
    lines.push('');
    lines.push('Najviac si minul:');
    top.forEach(function (t) { lines.push('• ' + t.name + ': ' + eur(t.sum) + (t.count > 1 ? ' (' + t.count + '×)' : '')); });
  }
  const unpaid = d.fixedItems.filter(function (f) { return !M.paidInPeriod(f, key); });
  if (unpaid.length) {
    lines.push('');
    lines.push('Pevné platby, ktoré som nenašiel: ' + unpaid.map(function (f) { return f.name; }).join(', '));
  }
  const sug = M.suggestions();
  if (sug.length) {
    lines.push('');
    lines.push('V appke čaká ' + sug.length + (sug.length === 1 ? ' návrh' : sug.length < 5 ? ' návrhy' : ' návrhov') + ' na potvrdenie.');
  }
  lines.push('');
  lines.push(APP_URL);
  GmailApp.sendEmail(mojEmail_(), 'Rozpočet: súhrn za ' + M.monthLabel(key), lines.join('\n'));
  props.setProperty('suhrnOdoslany', cur);
}

/* ---------- Automatizácia: spusti raz ručne (▶ Spustiť) ---------- */

/* Zapne kontrolu B-mailov každých 15 minút a ranné pripomienky nezaplatených pevných platieb. */
function zapnutAutomatizaciu() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['checkBankMail', 'dennaKontrola'].indexOf(t.getHandlerFunction()) > -1) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkBankMail').timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger('dennaKontrola').timeBased().atHour(8).everyDays(1).create();
  doplnKlucoveSlova_();
  checkBankMail();
  dennaKontrola();
  Logger.log('Hotovo. B-maily sa kontrolujú každých 15 minút, nezaplatené platby každé ráno okolo 8:00.');
}

/* Robí to isté ako zapnutAutomatizaciu. */
function zapnutKontroluMailov() { zapnutAutomatizaciu(); }

/* Pevné platby, ktorých platba sa volá inak ako položka (WoW platí Blizzard, Claude Anthropic). */
function doplnKlucoveSlova_() {
  const extra = { wow: ['blizzard'], claude: ['anthropic', 'claude'], zse: ['zse', 'energetika'], orange: ['orange'], swan: ['swan'],
    google: ['google'], rd: ['real-debrid'], twitch: ['twitch'] };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const s = rozpocetCalc_().normalizeSettings(readSettings_());
    s.fixed.forEach(function (f) {
      (extra[f.id] || []).forEach(function (k) { if (f.keywords.indexOf(k) === -1) f.keywords.push(k); });
    });
    saveSettings_(s);
  } finally {
    lock.releaseLock();
  }
}

/* ---------- Pripomienky nezaplatených ---------- */

const APP_URL = 'https://veakwolf.github.io/budget/';
const CALC_URL = 'https://raw.githubusercontent.com/veakwolf/budget/main/calc.js';

/* Každé ráno skontroluje pevné platby. E-mail pošle najviac raz za mesiac na platbu, od dňa pripomienok v appke (predvolene 15.). */
function dennaKontrola() {
  try { checkBankMail(); } catch (err) { Logger.log('B-mail: ' + err.message); }
  const B = rozpocetCalc_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  let data;
  try { data = { tx: readTx_(), settings: readSettings_() }; } finally { lock.releaseLock(); }
  const props = PropertiesService.getScriptProperties();
  const sent = JSON.parse(props.getProperty('rozpocetPripomienky') || '{}');
  const r = B.model(data, new Date()).reminders(sent);
  if (r.list.length) {
    const overdue = r.list.some(function (s) { return s.state === 'overdue'; });
    GmailApp.sendEmail(mojEmail_(),
      'Rozpočet: ' + (overdue ? 'nezaplatené – ' : 'čoskoro splatné – ') + r.list.map(function (s) { return s.f.name; }).join(', '),
      r.list.map(function (s) { return '• ' + s.f.name + ' (' + s.f.amount.toFixed(2).replace('.', ',') + ' €) – ' + B.dueText(s); }).join('\n') +
        '\n\nPlatbu som v Rozpočte zatiaľ nenašiel. Ak je zaplatená, odškrtni ju v appke: ' + APP_URL);
  }
  props.setProperty('rozpocetPripomienky', JSON.stringify(r.sent));
}

/* Adresa, na ktorú chodia B-maily – tam pôjdu aj pripomienky. */
function mojEmail_() {
  const th = GmailApp.search('from:b-mail@tatrabanka.sk', 0, 1)[0];
  const to = th ? th.getMessages()[0].getTo() : '';
  const m = /[^\s<>"',]+@[^\s<>"',]+/.exec(to);
  if (!m) throw new Error('Nenašiel som B-mail, neviem kam poslať pripomienku.');
  return m[0];
}

/* Spoločné výpočty z appky (calc.js na GitHube), aby skript, appka aj widget počítali rovnako. */
function rozpocetCalc_() {
  const cache = CacheService.getScriptCache();
  let code = cache.get('rozpocetCalc4');
  if (!code) {
    try {
      code = UrlFetchApp.fetch(CALC_URL + '?t=' + Date.now(), { muteHttpExceptions: true }).getContentText();
      if (!/var BudgetCalc/.test(code)) throw new Error('neúplný calc.js');
      cache.put('rozpocetCalc4', code, 3 * 3600);
      zalohaUloz_(code);
    } catch (err) {
      code = zalohaNacitaj_();
      if (!code) throw err;
    }
  }
  return new Function(code + '\nreturn BudgetCalc;')();
}

/* Vlastnosť skriptu unesie najviac 9 kB, preto záloha calc.js po kúskoch. */
function zalohaUloz_(code) {
  const parts = code.match(/[\s\S]{1,8000}/g) || [];
  const o = { rozpocetCalcN: String(parts.length) };
  parts.forEach(function (p, i) { o['rozpocetCalc_' + i] = p; });
  PropertiesService.getScriptProperties().setProperties(o);
}

function zalohaNacitaj_() {
  const props = PropertiesService.getScriptProperties();
  const n = Number(props.getProperty('rozpocetCalcN')) || 0;
  let code = '';
  for (let i = 0; i < n; i++) code += props.getProperty('rozpocetCalc_' + i) || '';
  return code || null;
}