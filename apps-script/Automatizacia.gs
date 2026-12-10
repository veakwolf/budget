/**
 * Rozpočet – automatizácia v Google skripte
 *
 * Pridaj tento súbor ako NOVÝ súbor do existujúceho projektu Google skriptu (ten, z ktorého je adresa …/exec).
 * Pôvodný kód nemeň – tento súbor ho len volá (funkcie doGet/doPost), takže funguje s tvojou tabuľkou tak, ako je.
 *
 * Čo robí:
 *  1. Každých 10 minút prečíta nové B-mail správy od Tatra banky a zapíše platby do Rozpočtu
 *     (prevody, trvalé príkazy, inkasá, výplatu, platby kartou). Platby, ktoré už zapísala skratka Apple Pay, preskočí.
 *  2. Každé ráno skontroluje pevné platby a ak niečo nepríde do splatnosti, pošle ti e-mail.
 *
 * Nastavenie (raz):
 *  1. Do KLUC nižšie vlož ten istý kľúč, aký máš v appke (Nastavenia → Kľúč).
 *  2. Hore vyber funkciu „nastavAutomatizaciu“ a stlač Spustiť. Google sa spýta na povolenia – povoľ.
 *  3. B-mail musí chodiť na Gmail toho istého účtu, pod ktorým beží tento skript.
 */
const ROZPOCET_AUTO = {
  KLUC: 'SEM_KLUC',
  BMAIL_HLADAJ: 'from:b-mail@tatrabanka.sk newer_than:10d',
  EMAIL_PRIPOMIENKY: true,
  HODINA_KONTROLY: 8,
  APP_URL: 'https://veakwolf.github.io/budget/',
  CALC_URL: 'https://raw.githubusercontent.com/veakwolf/budget/main/calc.js'
};

/* ---------------- Spustenie ---------------- */

function nastavAutomatizaciu() {
  if (!ROZPOCET_AUTO.KLUC || ROZPOCET_AUTO.KLUC === 'SEM_KLUC') throw new Error('Najprv vlož kľúč do ROZPOCET_AUTO.KLUC.');
  const ping = rozpocetVolaj_({ action: 'ping' });
  Logger.log('Spojenie s Rozpočtom: OK ' + JSON.stringify(ping).slice(0, 80));
  ScriptApp.getProjectTriggers()
    .filter(t => ['spracujBmaily', 'dennaKontrola'].indexOf(t.getHandlerFunction()) > -1)
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('spracujBmaily').timeBased().everyMinutes(10).create();
  ScriptApp.newTrigger('dennaKontrola').timeBased().atHour(ROZPOCET_AUTO.HODINA_KONTROLY).everyDays(1).create();
  const n = spracujBmaily();
  Logger.log('Hotovo. Zapísaných platieb z B-mailu: ' + n + '. Kontrola nezaplatených každý deň okolo ' + ROZPOCET_AUTO.HODINA_KONTROLY + ':00.');
}

// Na skúšku: vypíše, čo by sa zapísalo z posledných B-mailov, nič nezapíše.
function testBmail() {
  GmailApp.search(ROZPOCET_AUTO.BMAIL_HLADAJ, 0, 5).forEach(th => th.getMessages().forEach(msg => {
    Logger.log(msg.getDate() + ' → ' + JSON.stringify(parseBmail_(msg.getPlainBody())));
  }));
}

/* ---------------- B-mail → platby ---------------- */

function spracujBmaily() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return 0;
  try {
    const props = PropertiesService.getScriptProperties();
    const done = JSON.parse(props.getProperty('rozpocetBmailHotove') || '[]');
    const doneSet = {};
    done.forEach(id => { doneSet[id] = true; });

    const msgs = [];
    GmailApp.search(ROZPOCET_AUTO.BMAIL_HLADAJ, 0, 50).forEach(th => th.getMessages().forEach(m => {
      if (!doneSet[m.getId()]) msgs.push(m);
    }));
    if (!msgs.length) return 0;

    const data = rozpocetVolaj_({ action: 'all' });
    const B = rozpocetCalc_();
    const existing = (data.tx || []).map(B.normalizeTx);
    const ids = {};
    existing.forEach(t => { ids[t.id] = true; });

    const ops = [];
    msgs.forEach(m => {
      doneSet[m.getId()] = true;
      done.push(m.getId());
      const p = parseBmail_(m.getPlainBody());
      if (!p) return; // iná správa od banky (napr. denný zostatok)
      const id = 'bmail-' + m.getId();
      if (ids[id]) return;
      // Platbu kartou mohla už zapísať skratka Apple Pay (alebo si ju zapísal ručne) – rovnaká suma ± 3 dni.
      const dup = existing.concat(ops.map(o => o.tx)).some(t =>
        t.source !== 'bmail' && Math.abs(t.amount - p.amount) < 0.005 &&
        Math.abs(B.daysBetween(t.date.slice(0, 10), p.date.slice(0, 10))) <= 3);
      if (dup) return;
      ops.push({ action: 'upsert', tx: {
        id: id, date: p.date, amount: p.amount, merchant: p.merchant,
        category: p.amount > 0 ? 'prijem' : '', note: p.note, source: 'bmail'
      } });
    });
    if (ops.length) rozpocetVolaj_({ action: 'batch', ops: ops });
    props.setProperty('rozpocetBmailHotove', JSON.stringify(done.slice(-300)));
    return ops.length;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Prečíta B-mail notifikáciu Tatra banky, napr.:
 *   16.1.2015 12:51 bol zostatok Vasho uctu SK98… zvyseny o 12,31 EUR.
 *   Popis transakcie: …   Referencia platitela: /VS123/SS/KS   Informacia pre prijemcu: …
 * Funguje s diakritikou aj bez nej.
 */
function parseBmail_(text) {
  const strip = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ /g, ' ');
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(l => l.normalize('NFC'));
  const plain = lines.map(strip);
  const h = /(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})\s+(\d{1,2}):(\d{2})\s+bol\s+zostatok\s+vasho\s+uctu\s+(\S+)\s+(znizeny|zvyseny)\s+o\s+([\d .]*\d(?:,\d{1,2})?)\s*([A-Z]{3})/i
    .exec(plain.join('\n'));
  if (!h) return null;
  const field = name => {
    const re = new RegExp('^\\s*' + name + '\\s*:\\s*(.*)$', 'i');
    for (let i = 0; i < plain.length; i++) {
      const m = re.exec(plain[i]);
      if (m) return lines[i].slice(lines[i].length - m[1].length).trim();
    }
    return '';
  };
  const pad = n => String(n).padStart(2, '0');
  const num = Number(h[8].replace(/[ .]/g, '').replace(',', '.'));
  const amount = Math.round((/znizeny/i.test(h[7]) ? -num : num) * 100) / 100;
  const popis = field('Popis transakcie');
  const ref = field('Referencia platitela');
  const infoRaw = field('Informacia pre prijemcu');
  const info = /^\(CdtrRefInf\)/i.test(infoRaw) ? '' : infoRaw;
  const vs = (/\/VS0*(\d+)/i.exec(ref) || /\(Ref\)0*(\d+)\(\/Ref\)/i.exec(infoRaw) || [])[1] || '';
  const card = /kart|card|\bpos\b|apple ?pay|google ?pay/i.test(strip(popis));
  const cardMerchant = popis
    .replace(/^(platba|transakcia|nakup|nákup|úhrada|uhrada)\s+(platobnou\s+)?(kartou|kartu)\s*[:\-–]?\s*/i, '')
    .replace(/\b\d{4}\s?\d{2}[\*x]{2}\s?[\*x]{4}\s?\d{4}\b/i, '')
    .trim();
  const refName = ref && ref.charAt(0) !== '/' ? ref : '';
  let merchant = card ? (cardMerchant || popis) : (info || refName || popis);
  if (!merchant) merchant = amount < 0 ? 'Odchádzajúca platba' : 'Prijatá platba';
  const note = [popis && popis !== merchant ? popis : '', vs ? 'VS ' + vs : '', h[9].toUpperCase() !== 'EUR' ? 'mena ' + h[9].toUpperCase() : '']
    .filter(Boolean).join(' · ');
  return {
    date: h[3] + '-' + pad(h[2]) + '-' + pad(h[1]) + 'T' + pad(h[4]) + ':' + h[5],
    amount: amount, merchant: merchant.slice(0, 80), note: note.slice(0, 120), card: card, account: h[6]
  };
}

/* ---------------- Pripomienky nezaplatených ---------------- */

function dennaKontrola() {
  try { spracujBmaily(); } catch (e) { Logger.log('B-mail: ' + e.message); }
  if (!ROZPOCET_AUTO.EMAIL_PRIPOMIENKY) return;
  const B = rozpocetCalc_();
  const data = rozpocetVolaj_({ action: 'all' });
  const due = B.model(data, new Date()).dueList();
  const props = PropertiesService.getScriptProperties();
  const sent = JSON.parse(props.getProperty('rozpocetPripomenute') || '{}');
  const today = B.ymd(new Date());
  Object.keys(sent).forEach(k => { if (B.daysBetween(sent[k], today) > 40) delete sent[k]; });
  // Po splatnosti pripomenie každý deň, „čoskoro splatné“ len raz.
  const fresh = due.filter(s => !sent[s.f.id + '|' + s.next + '|' + (s.state === 'overdue' ? today : 'soon')]);
  if (fresh.length) {
    const overdue = fresh.filter(s => s.state === 'overdue');
    const subject = 'Rozpočet: ' + (overdue.length ? 'nezaplatené – ' : 'čoskoro splatné – ') + fresh.map(s => s.f.name).join(', ');
    const lines = fresh.map(s => '• ' + s.f.name + ' (' + s.f.amount.toFixed(2).replace('.', ',') + ' €) – ' + B.dueText(s));
    MailApp.sendEmail({
      to: Session.getEffectiveUser().getEmail(),
      subject: subject,
      body: lines.join('\n') + '\n\nPlatbu som v Rozpočte zatiaľ nenašiel. Ak je zaplatená, odškrtni ju v appke: ' + ROZPOCET_AUTO.APP_URL
    });
    fresh.forEach(s => { sent[s.f.id + '|' + s.next + '|' + (s.state === 'overdue' ? today : 'soon')] = today; });
  }
  props.setProperty('rozpocetPripomenute', JSON.stringify(sent));
}

/* ---------------- Pomocné ---------------- */

// Volá tvoj existujúci doPost – rovnako, ako keby to bola appka.
function rozpocetVolaj_(body) {
  if (typeof doPost !== 'function') throw new Error('V projekte chýba funkcia doPost – tento súbor patrí do toho istého projektu ako appka.');
  const payload = JSON.stringify(Object.assign({}, body, { token: ROZPOCET_AUTO.KLUC }));
  const out = doPost({ postData: { contents: payload, type: 'text/plain', length: payload.length }, parameter: {}, parameters: {} });
  let j;
  try { j = JSON.parse(out.getContent()); } catch (e) { throw new Error('doPost nevrátil JSON: ' + String(out && out.getContent && out.getContent()).slice(0, 120)); }
  if (!j.ok) throw new Error('Rozpočet: ' + (j.error || 'chyba'));
  return j;
}

// Spoločné výpočty z appky (calc.js na GitHube), uložené pre prípad výpadku.
function rozpocetCalc_() {
  const cache = CacheService.getScriptCache();
  let code = cache.get('rozpocetCalc');
  if (!code) {
    try {
      code = UrlFetchApp.fetch(ROZPOCET_AUTO.CALC_URL + '?t=' + Date.now(), { muteHttpExceptions: true }).getContentText();
      if (!/var BudgetCalc/.test(code)) throw new Error('neúplný calc.js');
      cache.put('rozpocetCalc', code, 6 * 3600);
      zalohaUloz_(code);
    } catch (e) {
      code = zalohaNacitaj_();
      if (!code) throw e;
    }
  }
  return new Function(code + '\nreturn BudgetCalc;')();
}

// Vlastnosť skriptu unesie najviac 9 kB, preto záloha calc.js po kúskoch.
function zalohaUloz_(code) {
  const props = PropertiesService.getScriptProperties();
  const parts = code.match(/[\s\S]{1,8000}/g) || [];
  const o = { rozpocetCalcN: String(parts.length) };
  parts.forEach((p, i) => { o['rozpocetCalc_' + i] = p; });
  props.setProperties(o);
}
function zalohaNacitaj_() {
  const props = PropertiesService.getScriptProperties();
  const n = Number(props.getProperty('rozpocetCalcN')) || 0;
  let code = '';
  for (let i = 0; i < n; i++) code += props.getProperty('rozpocetCalc_' + i) || '';
  return code || null;
}
