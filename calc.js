/* =========================================================
   Rozpočet – spoločné výpočty
   Používa ich appka (index.html), widget v Scriptable aj Google skript,
   takže výsledky sú všade rovnaké. Žiadne tajné údaje tu nie sú.
   ========================================================= */
var BudgetCalc = (function () {
  'use strict';

  var SALARY_MIN = 850;          // príjem aspoň takto veľký začne nový rozpočtový mesiac
  var REMIND_DAYS = 3;           // koľko dní pred splatnosťou upozorniť
  var NOT_SPENDING = ['pevne', 'sporenie', 'pozicka'];
  var MONTHS = ['Január', 'Február', 'Marec', 'Apríl', 'Máj', 'Jún', 'Júl', 'August', 'September', 'Október', 'November', 'December'];
  // Farby kategórií – zámerne bez zelenej, žltej a červenej, tie patria stavu (príjem, varovanie, prečerpanie).
  var PALETTE = ['#7C9CFF', '#C9A77C', '#D98BB4', '#8DB0C8', '#A994E8', '#6CC3CF', '#B7B08A', '#9C8CC0', '#9A9CC0'];
  var DAY = 86400000;

  var DEFAULT_SETTINGS = {
    categories: [
      { id: 'potraviny', name: 'Potraviny', limit: 150, color: '#5EE0AE', keywords: ['tesco', 'coop', 'billa', 'lidl', 'kaufland'] },
      { id: 'vonku', name: 'Jedlo vonku', limit: 30, color: '#FF9F6B', keywords: ['wolt', 'bolt food', 'pizza'] },
      { id: 'doprava', name: 'Doprava', limit: 20, color: '#7FB2FF', keywords: ['uber', 'arriva'] },
      { id: 'ostatne', name: 'Ostatné', limit: 50, color: '#9A9CC0', keywords: [] },
      { id: 'pevne', name: 'Pevné platby', limit: 0, color: '#6B7099', keywords: [] }
    ],
    fixed: [],
    income: [],
    paid: {},
    payday: 9,
    salaryMin: SALARY_MIN,
    salaryFrom: 'stredna odborna skola elektrotechnicka',
    reserve: { start: 0, from: '', monthly: 200, day: 10 },
    ignored: [],
    balance: { amount: 0, at: '' },
    loan: { name: 'brat', keyword: 'kristian capka', min: 10 }
  };

  /* ---------------- Pomocné ---------------- */

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function pad(n) { return String(n).padStart(2, '0'); }
  function monthKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1); }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function local(d) { return ymd(d) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function shiftMonth(key, n) {
    var p = key.split('-').map(Number);
    return monthKey(new Date(p[0], p[1] - 1 + n, 1));
  }
  function daysInMonth(y, m0) { return new Date(y, m0 + 1, 0).getDate(); }
  // Deň v mesiaci; ak mesiac taký deň nemá (31. vo februári), vezme posledný.
  function dueOn(y, m0, day) {
    var d = new Date(y, m0, 1);
    return ymd(new Date(d.getFullYear(), d.getMonth(), Math.min(day, daysInMonth(d.getFullYear(), d.getMonth()))));
  }
  function utc(s) { var p = String(s).slice(0, 10).split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2]); }
  function daysBetween(a, b) { return Math.round((utc(b) - utc(a)) / DAY); }
  function addMonths(dateStr, n, day) {
    var p = dateStr.slice(0, 10).split('-').map(Number);
    return dueOn(p[0], p[1] - 1 + n, day || p[2]);
  }
  function dmy(s) { var p = String(s).slice(0, 10).split('-').map(Number); return p[2] + '. ' + p[1] + '.'; }

  // Malé písmená bez diakritiky, aby „Nájom“ našlo aj „najom“.
  function norm(s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  }

  function parseMoney(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    var s = String(v || '').replace(/[\s ]/g, '').replace(/[^\d,.\-]/g, '');
    var lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
    if (lc > -1 && ld > -1) s = lc > ld ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else if (lc > -1) s = s.replace(',', '.');
    var n = parseFloat(s);
    return isNaN(n) ? 0 : n;
  }

  // Dátum vždy ako miestny čas „RRRR-MM-DDTHH:MM“, nech príde z tabuľky v hocijakom tvare.
  function normDate(v) {
    if (v instanceof Date) return isNaN(v) ? '' : local(v);
    var s = String(v == null ? '' : v).trim();
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(s);
    if (m) {
      if (m[6]) { var z = new Date(s.replace(' ', 'T')); return isNaN(z) ? s : local(z); }
      return m[1] + '-' + m[2] + '-' + m[3] + 'T' + pad(m[4] || 0) + ':' + (m[5] || '00');
    }
    m = /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(s);
    if (m) return m[3] + '-' + pad(m[2]) + '-' + pad(m[1]) + 'T' + pad(m[4] || 0) + ':' + (m[5] || '00');
    var d = new Date(s);
    return isNaN(d) ? s : local(d);
  }

  function normalizeTx(t) {
    t = t || {};
    var out = {};
    for (var k in t) out[k] = t[k];
    out.id = String(t.id == null ? '' : t.id);
    out.date = normDate(t.date);
    out.amount = Math.round(parseMoney(t.amount) * 100) / 100;
    out.merchant = String(t.merchant == null ? '' : t.merchant);
    out.category = String(t.category == null ? '' : t.category);
    out.note = String(t.note == null ? '' : t.note);
    out.source = String(t.source == null ? '' : t.source);
    if (t.fixedId == null || t.fixedId === '') delete out.fixedId; else out.fixedId = String(t.fixedId);
    return out;
  }

  // Kľúčové slovo z názvu obchodu: „TESCO STORES SR 2345 TRNAVA“ → „tesco stores“.
  // Číslo účtu (prevod z B-mailu): „SK12 1100 0000 0026 1234 5678“ → „0026123456789“ (posledných 10 číslic).
  // „Platba kartou 4405**2627, Tesco Trnava.“ → „Tesco Trnava“ (text, ktorý dáva B-mail pred obchod).
  function cleanMerchant(m) {
    return String(m || '').replace(/^\s*(platba|v[yý]ber|n[aá]kup)\s+kartou\s+[\d*]+\s*,\s*/i, '').replace(/\.\s*$/, '').trim();
  }
  function merchantKey(m) {
    m = cleanMerchant(m);
    var digits = String(m || '').replace(/\s/g, '');
    if (/^(SK|CZ)?\d{2}[\d\/-]{8,}$/i.test(digits) || /\d{8,}/.test(digits) && !/[a-z]{3,}/i.test(m)) {
      var all = digits.replace(/\D/g, '');
      if (all.length >= 8) return all.slice(-10);
    }
    var words = norm(m).replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(function (w) { return w.length >= 3; });
    return words.slice(0, 2).join(' ');
  }

  function fallbackId() { return 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }

  function normalizeSettings(s, uidFn, now) {
    var uid = uidFn || fallbackId;
    s = s || {};
    var version = Number(s.v) || 1;
    var out = clone(DEFAULT_SETTINGS);
    for (var k in s) out[k] = s[k];

    out.categories = (out.categories || []).map(function (c, i) {
      return {
        id: String(c.id || uid()),
        name: String(c.name || 'Kategória'),
        limit: parseMoney(c.limit),
        color: c.color || PALETTE[i % PALETTE.length],
        keywords: Array.isArray(c.keywords) ? c.keywords.map(String).filter(Boolean) : []
      };
    });
    var has = function (id) { return out.categories.some(function (c) { return c.id === id; }); };
    if (!has('ostatne')) out.categories.push({ id: 'ostatne', name: 'Ostatné', limit: 0, color: '#9A9CC0', keywords: [] });
    if (!has('pevne')) out.categories.push({ id: 'pevne', name: 'Pevné platby', limit: 0, color: '#6B7099', keywords: [] });
    if (!has('sporenie')) out.categories.push({ id: 'sporenie', name: 'Sporenie a presuny', limit: 0, color: '#6FD3E8', keywords: [] });

    var pevneCat = out.categories.filter(function (c) { return c.id === 'pevne'; })[0];
    var oldFixedKw = pevneCat ? pevneCat.keywords : [];
    out.fixed = (out.fixed || []).map(function (f) {
      var kw = Array.isArray(f.keywords) ? f.keywords.map(String).filter(Boolean) : null;
      // Bez kľúčových slov: slová kategórie „Pevné platby“, ktoré sú v názve (napr. „orange“), inak prvé slovo názvu.
      if (!kw) {
        kw = [];
        if (version < 2) {
          var nm = norm(f.name);
          oldFixedKw.forEach(function (k) { if (k && nm.indexOf(norm(k)) > -1) kw.push(k); });
          var first = merchantKey(String(f.name).split(/[\s–-]/)[0]);
          if (!kw.length && first) kw.push(first);
        }
      }
      var day = Math.round(Number(f.day));
      var every = Math.round(Number(f.every));
      return {
        id: String(f.id || uid()),
        name: String(f.name || ''),
        amount: parseMoney(f.amount),
        keywords: kw,
        day: day >= 1 && day <= 31 ? day : null,
        every: [1, 2, 3, 6, 12].indexOf(every) > -1 ? every : 1,
        remind: f.remind !== false,
        // Strháva banka sama, B-mail o tom nechodí (poplatok za účet posledný deň mesiaca).
        auto: f.auto != null ? !!f.auto : (f.id === 'banka' || /poplatok za ucet/.test(norm(f.name)))
      };
    }).map(function (f) { if (f.auto && !f.day) f.day = 31; return f; });
    out.income = (out.income || []).map(function (f) {
      return { id: String(f.id || uid()), name: String(f.name || ''), amount: parseMoney(f.amount) };
    });
    out.paid = out.paid && typeof out.paid === 'object' ? out.paid : {};
    var pd = Math.round(Number(out.payday));
    out.payday = pd >= 1 && pd <= 28 ? pd : 9;
    var sm = parseMoney(out.salaryMin);
    if (version < 2 && (sm === 600 || !sm)) sm = SALARY_MIN;
    out.salaryMin = sm > 0 ? sm : SALARY_MIN;
    var rd = Math.round(Number(out.remindDay));
    out.remindDay = rd >= 1 && rd <= 28 ? rd : 15;
    out.remindFrom = /^\d{4}-\d{2}-\d{2}$/.test(out.remindFrom) ? out.remindFrom : ymd(now || new Date());
    out.salaryFrom = String(out.salaryFrom == null ? DEFAULT_SETTINGS.salaryFrom : out.salaryFrom);
    var rs = out.reserve && typeof out.reserve === 'object' ? out.reserve : {};
    out.reserve = { start: parseMoney(rs.start), from: /^\d{4}-\d{2}-\d{2}/.test(rs.from) ? String(rs.from).slice(0, 10) : '', monthly: rs.monthly == null ? 200 : parseMoney(rs.monthly), day: rs.day === null || rs.day === 0 ? null : (Math.round(Number(rs.day)) >= 1 && Math.round(Number(rs.day)) <= 31 ? Math.round(Number(rs.day)) : 10) };
    var bl = out.balance && typeof out.balance === 'object' ? out.balance : {};
    out.balance = { amount: parseMoney(bl.amount), at: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(bl.at) ? String(bl.at).slice(0, 16) : '' };
    var ln = out.loan && typeof out.loan === 'object' ? out.loan : {};
    out.loan = { name: String(ln.name || 'brat'), keyword: String(ln.keyword == null ? 'kristian capka' : ln.keyword), min: ln.min == null ? 10 : parseMoney(ln.min) };
    out.ignored = Array.isArray(out.ignored) ? out.ignored.map(String).slice(-200) : [];
    // v3: oprava starých nastavení – všeobecné slová („platba kartou“) sedeli na všetko,
    // sporenie bolo zadané ako pevná platba, nájom a garáže mestu sa poznajú podľa účtov mesta.
    if (version < 3) {
      var generic = ['platba kartou', 'platba', 'tpp', 'vyber kartou', 'karta'];
      out.fixed = out.fixed.filter(function (f) {
        if (norm(f.name).trim() === 'sporenie') { out.reserve.monthly = f.amount || out.reserve.monthly; if (f.day) out.reserve.day = f.day; return false; }
        return true;
      });
      out.fixed.forEach(function (f) {
        f.keywords = f.keywords.filter(function (k) { return generic.indexOf(norm(k).trim()) === -1; });
        var n = norm(f.name);
        if (/najom|garaz/.test(n) && !f.keywords.some(function (k) { return /\d{6,}/.test(k); })) f.keywords = f.keywords.concat(['1002481025', '1002489027']);
        if (/najom|garaz/.test(n) && !f.day) f.day = /najom/.test(n) ? 10 : 12;
      });
    }
    // v4: Google One sa platí cez Apple (APPLE.COM/BILL), Real-Debrid bol jednorazovo na 3 mesiace.
    if (version < 4) {
      out.fixed.forEach(function (f) {
        if (f.id === 'google' && f.keywords.indexOf('apple.com/bill') === -1) f.keywords.push('apple.com/bill');
        if (f.id === 'rd' && f.every === 1) { f.every = 3; f.remind = false; }
      });
      if (out.ignored.indexOf('sub:revolut') === -1) out.ignored.push('sub:revolut'); // dobíjanie Revolutu bolo jednorazové
    }
    // v5: Google One len cez Apple 7. dňa, Klarna splatená.
    if (version < 5) {
      out.fixed.forEach(function (f) { if (f.id === 'google') { f.keywords = ['apple.com/bill']; f.day = 7; } });
      if (out.ignored.indexOf('sub:klarna beliani') === -1) out.ignored.push('sub:klarna beliani');
    }
    // v6: nová paleta kategórií (oddelená od farieb stavu).
    if (version < 6) {
      var k = 0;
      out.categories.forEach(function (c) {
        if (c.id === 'ostatne') c.color = '#8A8DAE';
        else if (c.id === 'pevne') c.color = '#6B7099';
        else if (c.id === 'sporenie') c.color = '#6CC3CF';
        else c.color = PALETTE[k++ % 8];
      });
    }
    out.v = 6;
    return out;
  }

  /* ---------------- Model nad dátami ---------------- */

  function model(data, nowArg) {
    var now = nowArg || new Date();
    var S = data.settings && data.settings.v >= 6 ? data.settings : normalizeSettings(data.settings, null, now);
    var TX = (data.tx || []).map(normalizeTx);
    var today = ymd(now);
    var thisMonth = monthKey(now);
    var catById = {};
    S.categories.forEach(function (c) { catById[c.id] = c; });

    var fixedCache = {};
    function cat(id) { return catById[id] || catById.ostatne; }
    function hay(t) { return norm(t.merchant + ' ' + t.note); }

    function guessCategory(text) {
      var m = norm(text);
      for (var i = 0; i < S.categories.length; i++) {
        var c = S.categories[i];
        if (c.id === 'pevne' && !c.keywords.length) continue;
        for (var j = 0; j < c.keywords.length; j++) {
          var k = norm(c.keywords[j]).trim();
          if (k && (m.indexOf(k) > -1 || (/\d{6,}/.test(k) && m.replace(/\s/g, '').indexOf(k.replace(/\s/g, '')) > -1))) return c.id;
        }
      }
      return 'ostatne';
    }

    function kwHits(t) {
      var h = hay(t), h2 = h.replace(/\s/g, ''), h3 = ' ' + h.replace(/[^a-z0-9]+/g, ' ') + ' ';
      return S.fixed.filter(function (f) {
        return f.keywords.some(function (kw) {
          var k = norm(kw).trim(), k3 = k.replace(/[^a-z0-9]+/g, ' ').trim();
          return k && (h.indexOf(k) > -1 || h2.indexOf(k.replace(/\s/g, '')) > -1 || (k3 && h3.indexOf(k3) > -1));
        });
      });
    }

    /* Priradenie platieb k pevným platbám, raz pre všetky platby (od najstaršej).
       Viac položiek s rovnakým príjemcom (nájom v dvoch platbách a dve garáže mestu, aj po častiach):
       platba ide tej položke, ktorej v danom mesiaci ešte chýba aspoň toľko, a čo najpresnejšie.
       Keď nesedí žiadna (zmena ceny, vyúčtovanie), ide k položke s najbližšou sumou ako „navyše“. */
    var assign = null, extra = {};
    function buildAssign() {
      assign = {};
      var paidSum = {};
      TX.filter(function (t) { return t.amount < 0 && t.fixedId !== 'none'; })
        .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.id < b.id ? -1 : 1); })
        .forEach(function (t) {
          var amt = -t.amount, month = t.date.slice(0, 7), f = null;
          if (t.fixedId) f = S.fixed.filter(function (x) { return x.id === t.fixedId; })[0] || null;
          else {
            var hits = kwHits(t);
            if (!hits.length) return;
            var rem = function (x) { return x.amount - ((paidSum[x.id] || {})[month] || 0); };
            var fit = hits.filter(function (x) { return rem(x) >= amt - 0.01; })
              .sort(function (a, b) { return (rem(a) - amt) - (rem(b) - amt) || S.fixed.indexOf(a) - S.fixed.indexOf(b); });
            if (fit.length) f = fit[0];
            else {
              f = hits.slice().sort(function (a, b) { return Math.abs(a.amount - amt) - Math.abs(b.amount - amt); })[0];
              extra[t.id] = true;
            }
          }
          if (!f) return;
          assign[t.id] = f;
          var ps = paidSum[f.id] = paidSum[f.id] || {};
          ps[month] = (ps[month] || 0) + amt;
        });
    }
    function fixedFor(t) {
      if (!(t.amount < 0) || t.fixedId === 'none') return null;
      if (t.fixedId) return S.fixed.filter(function (f) { return f.id === t.fixedId; })[0] || null;
      if (!assign) buildAssign();
      if (t.id && t.id in assign) return assign[t.id];
      if (t.id && TX.some(function (o) { return o.id === t.id; })) return null;
      // Platba, ktorá ešte nie je uložená (napr. pri písaní do formulára): najbližšia suma.
      var hits = kwHits(t).sort(function (a, b) { return Math.abs(a.amount + t.amount) - Math.abs(b.amount + t.amount); });
      return hits[0] || null;
    }

    // Vrátené peniaze (napr. refundácia, niekto ti vráti za predplatné): príjem s kategóriou výdavku.
    function isRefund(t) {
      return t.amount > 0 && !!catById[t.category] && NOT_SPENDING.indexOf(t.category) === -1;
    }
    /* Požičané peniaze (bratovi): platba nad limit na jeho meno sa vráti, nie je to výdavok; jeho platba späť nie je príjem. */
    var loanKey = norm(S.loan.keyword).trim();
    function isLoan(t) {
      if (!loanKey || t.fixedId) return false;
      if (t.category && t.category !== 'ostatne' && t.category !== 'prijem' && t.category !== 'pozicka') return false;
      if (t.category === 'pozicka') return true;
      var h = hay(t);
      if (h.indexOf(loanKey) > -1) return t.amount > 0 || -t.amount > S.loan.min;
      // Vrátené z jeho účtu, aj keď je meno v B-maili napísané inak: rovnaké číslo účtu ako pri požičaní.
      if (t.amount > 0) { var acc = accountOf(t); return !!acc && loanAccounts().indexOf(acc) > -1; }
      return false;
    }
    function accountOf(t) { var m = /(\d{10})\s*$/.exec(String(t.note || '').trim()) || /(\d{10})\s*$/.exec(String(t.merchant || '').replace(/\s/g, '')); return m ? m[1] : ''; }
    var loanAccCache = null;
    function loanAccounts() {
      if (!loanAccCache) loanAccCache = TX.filter(function (t) { return t.amount < 0 && hay(t).indexOf(loanKey) > -1; }).map(accountOf).filter(Boolean);
      return loanAccCache;
    }
    function loanOwed() {
      return Math.round(TX.filter(isLoan).reduce(function (a, t) { return a - t.amount; }, 0) * 100) / 100;
    }
    function isIncome(t) { return t.amount > 0 && t.category !== 'sporenie' && !isRefund(t) && !isLoan(t); }
    var salaryKey = norm(S.salaryFrom).trim();
    function isSalary(t) {
      if (!isIncome(t)) return false;
      if (salaryKey && hay(t).indexOf(salaryKey) > -1) return true;
      return t.amount >= S.salaryMin;
    }

    function txCat(t) {
      if (isLoan(t)) return 'pozicka';
      if (isRefund(t)) return t.category;
      if (isIncome(t)) return 'prijem';
      if (t.fixedId && fixedFor(t)) return 'pevne';
      var explicit = catById[t.category] ? t.category : null;
      if (explicit && explicit !== 'ostatne') return explicit;
      if (fixedFor(t)) return 'pevne';
      // „Ostatné“ je len predvolená kategória – ak text sedí na sporenie alebo inú obálku, vyhrá ona.
      if (explicit && explicit !== 'ostatne') return explicit;
      return guessCategory(t.merchant + ' ' + t.note);
    }

    /* Rozpočtový mesiac začína príchodom výplaty (príjem aspoň salaryMin).
       Kľúč „2026-11“ = od novembrovej výplaty po decembrovú. Kým výplata nepríde, beží starý mesiac.
       Ak v minulom mesiaci výplata zapísaná nie je, použije sa náhradný deň výplaty. */
    var salaryCache = {};
    function salaryAt(key) {
      if (key in salaryCache) return salaryCache[key];
      var hits = TX.filter(function (t) { return t.date.slice(0, 7) === key && isSalary(t); })
        .map(function (t) { return t.date.slice(0, 16); }).sort();
      return (salaryCache[key] = hits[0] || null);
    }
    function periodStart(key) { return salaryAt(key) || key + '-' + pad(S.payday); }
    function periodEnd(key) {
      var next = shiftMonth(key, 1);
      var sal = salaryAt(next);
      if (sal) return sal;
      return next >= thisMonth ? '9999-12-31' : next + '-' + pad(S.payday);
    }
    function expectedEnd(key) { return salaryAt(shiftMonth(key, 1)) || shiftMonth(key, 1) + '-' + pad(S.payday); }
    function currentPeriod() { return salaryAt(thisMonth) ? thisMonth : shiftMonth(thisMonth, -1); }
    function inPeriod(key) {
      var from = periodStart(key), to = periodEnd(key);
      return function (dateStr) { var d = String(dateStr).slice(0, 16); return d >= from && d < to; };
    }
    // Pevné platby a sporenie sa rátajú po dňoch: trvalý príkaz v deň výplaty (aj ráno pred ňou) patrí do nového mesiaca.
    function inPeriodDay(key) {
      var from = periodStart(key).slice(0, 10), end = periodEnd(key), to = end.slice(0, 10);
      return function (dateStr) { var d = String(dateStr).slice(0, 10); return d >= from && (end === '9999-12-31' || d < to); };
    }
    // Výplata mala prísť (náhradný deň už bol), ale zatiaľ nie je zapísaná.
    function waitingSalary(key) {
      return key === currentPeriod() && !salaryAt(shiftMonth(key, 1)) && today >= expectedEnd(key).slice(0, 10);
    }

    function monthLabel(key) {
      var p = key.split('-').map(Number);
      if (S.payday === 1 && !salaryAt(key)) return MONTHS[p[1] - 1] + (p[0] !== now.getFullYear() ? ' ' + p[0] : '');
      var a = periodStart(key).slice(0, 10);
      var running = periodEnd(key) === '9999-12-31';
      var b = new Date(utc(expectedEnd(key)) - DAY);
      var bStr = b.getUTCFullYear() + '-' + pad(b.getUTCMonth() + 1) + '-' + pad(b.getUTCDate());
      return dmy(a) + ' – ' + (running && bStr < today ? 'dnes' : dmy(bStr));
    }

    /* ---------------- Pevné platby ---------------- */

    function nearestDue(dateStr, day) {
      var p = dateStr.split('-').map(Number), best = null, bestD = Infinity;
      for (var i = -1; i <= 1; i++) {
        var c = dueOn(p[0], p[1] - 1 + i, day);
        var d = Math.abs(daysBetween(dateStr, c));
        if (d < bestD) { bestD = d; best = c; }
      }
      return best;
    }

    // Suma pevnej platby podľa poslednej skutočnej platby (za posledné 4 mesiace), inak podľa nastavenia.
    function fixedAmt(f) {
      var pays = paymentsFor(f).filter(function (p) { return p.tx && daysBetween(p.date, today) <= 120; });
      if (!pays.length) return f.amount;
      var month = pays[pays.length - 1].date.slice(0, 7);
      var inMonth = pays.filter(function (p) { return p.date.slice(0, 7) === month; });
      if (inMonth.length === 1) return Math.round(-inMonth[0].tx.amount * 100) / 100;
      var sum = inMonth.filter(function (p) { return !extra[p.tx.id]; }).reduce(function (a, p) { return a - p.tx.amount; }, 0);
      return sum > 0 ? Math.round(sum * 100) / 100 : f.amount;
    }
    // Koľko z pevnej platby v danom mesiaci ešte chýba (pri platbe po častiach).
    function fixedLeftIn(f, key) {
      if (paidInPeriod(f, key)) return 0;
      var inside = inPeriodDay(key);
      var got = paymentsFor(f).filter(function (p) { return p.tx && inside(p.date); }).reduce(function (a, p) { return a - p.tx.amount; }, 0);
      return Math.max(0, Math.round((fixedAmt(f) - got) * 100) / 100);
    }

    // Dni, keď banka strhla automatickú platbu (deň splatnosti, bez dňa posledný deň mesiaca), za posledný rok až po dnes.
    function autoDates(f) {
      var out = [];
      for (var i = -12; i <= 0; i++) {
        var d = dueOn(now.getFullYear(), now.getMonth() + i, f.day || 31);
        if (d <= today) out.push(d);
      }
      return out;
    }

    // Všetky úhrady pevnej platby: nájdené platby + ručne odškrtnuté mesiace.
    function paymentsFor(f) {
      var list = TX.filter(function (t) { return fixedFor(t) === f; })
        .map(function (t) { return { date: t.date.slice(0, 10), tx: t }; });
      if (f.auto) autoDates(f).forEach(function (d) {
        if (!list.some(function (p) { return Math.abs(daysBetween(p.date, d)) <= 5; })) list.push({ date: d, tx: null, auto: true });
      });
      Object.keys(S.paid).forEach(function (key) {
        var v = S.paid[key] && S.paid[key][f.id];
        if (!v || !/^\d{4}-\d{2}$/.test(key)) return;
        var date = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10)
          : (function () { var p = key.split('-').map(Number); return dueOn(p[0], p[1] - 1, f.day || S.payday); })();
        list.push({ date: date, tx: null, manual: key });
      });
      return list.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    }

    // Kedy je ďalšia splatnosť a či je zaplatené – počíta sa od poslednej úhrady.
    function fixedStatus(f) {
      var pays = paymentsFor(f);
      var last = pays.length ? pays[pays.length - 1] : null;
      var next = null;
      if (f.day) {
        if (last) next = addMonths(nearestDue(last.date, f.day), f.every, f.day);
        else {
          next = dueOn(now.getFullYear(), now.getMonth(), f.day);
          // Bez histórie neupozorňujeme na splatnosti spred zapnutia pripomienok.
          while (next < S.remindFrom) next = addMonths(next, f.every, f.day);
        }
      } else if (last) {
        next = addMonths(last.date, f.every);
      }
      if (!next) return { f: f, state: 'unknown', last: last, next: null, daysTo: null };
      var daysTo = daysBetween(today, next);
      var state = daysTo < 0 ? 'overdue' : daysTo <= REMIND_DAYS ? 'soon' : 'ok';
      return { f: f, state: state, last: last, next: next, daysTo: daysTo };
    }

    function dueList() {
      return S.fixed.filter(function (f) { return f.remind && f.amount > 0; })
        .map(fixedStatus)
        .filter(function (s) { return s.state === 'overdue' || s.state === 'soon'; })
        .sort(function (a, b) { return a.daysTo - b.daysTo; });
    }

    /* Pripomienky (e-mail, notifikácia): najviac raz za mesiac na platbu a nie pred dňom remindDay.
       Pripomenie, čo je po splatnosti alebo splatné do 7 dní. sent = { 'id|RRRR-MM': 'RRRR-MM-DD' }. */
    function reminders(sent) {
      sent = sent || {};
      Object.keys(sent).forEach(function (k) { if (daysBetween(sent[k], today) > 70) delete sent[k]; });
      var list = [];
      if (now.getDate() >= S.remindDay) {
        S.fixed.filter(function (f) { return f.remind && f.amount > 0; }).map(fixedStatus).forEach(function (st) {
          if (st.daysTo == null || st.daysTo > 7) return;
          var k = st.f.id + '|' + thisMonth;
          if (sent[k]) return;
          sent[k] = today;
          list.push(st);
        });
      }
      return { list: list, sent: sent };
    }

    function paidInPeriod(f, key) {
      var inside = inPeriodDay(key);
      var hits = paymentsFor(f).filter(function (p) { return inside(p.date) || p.manual === key; });
      if (!hits.length) return null;
      // Zaplatené aj po častiach (garáž 30 € + 2,06 €): rozhoduje súčet.
      if (hits.some(function (p) { return !p.tx; })) return hits[hits.length - 1];
      var sum = hits.reduce(function (a, p) { return a - p.tx.amount; }, 0);
      if (sum < fixedAmt(f) - 0.05) return null;
      var last = hits[hits.length - 1];
      return { date: last.date, tx: last.tx, sum: Math.round(sum * 100) / 100 };
    }

    // Platba každý mesiac sa ráta vždy; štvrťročná a ročná len v mesiaci, keď je splatná.
    function fixedInPeriod(f, key) {
      if (f.every === 1) return true;
      if (paidInPeriod(f, key)) return true;
      var st = fixedStatus(f);
      if (!st.next) return false;
      var from = periodStart(key).slice(0, 10), to = expectedEnd(key).slice(0, 10);
      var day = f.day || Number(st.next.slice(8, 10));
      for (var i = -24; i <= 24; i++) {
        var d = addMonths(st.next, i * f.every, day);
        if (d >= from && d < to) return true;
      }
      return false;
    }

    /* ---------------- Mesiac ---------------- */

    function monthData(key) {
      var inside = inPeriod(key);
      var tx = TX.filter(function (t) { return inside(t.date); });
      var incomeLogged = tx.filter(isIncome).reduce(function (a, t) { return a + t.amount; }, 0);
      var incomeExpected = S.income.reduce(function (a, i) { return a + i.amount; }, 0);
      // Kým nepríde celý príjem, počíta sa s očakávaným (drobné príjmy ho neprepíšu).
      var income = Math.max(incomeLogged, incomeExpected);
      var fixedItems = S.fixed.filter(function (f) { return fixedInPeriod(f, key); });
      var fixed = fixedItems.reduce(function (a, f) { return a + fixedAmt(f); }, 0);
      var byCat = {};
      var variable = 0;
      tx.forEach(function (t) {
        if (isRefund(t)) {
          byCat[t.category] = (byCat[t.category] || 0) - t.amount;
          variable -= t.amount;
          return;
        }
        if (t.amount >= 0) return;
        var c = txCat(t);
        if (NOT_SPENDING.indexOf(c) > -1) return;
        byCat[c] = (byCat[c] || 0) - t.amount;
        variable -= t.amount;
      });
      // Sporenie (trvalý príkaz) nie sú peniaze na míňanie: počíta sa aspoň mesačný cieľ, aj kým presun nepríde.
      var savedNow = savedIn(key);
      var saving = Math.max(S.reserve.monthly || 0, savedNow, 0);
      return { saving: saving, saved: savedNow, tx: tx, income: income, incomeLogged: incomeLogged, incomeExpected: incomeExpected, fixed: fixed, fixedItems: fixedItems,
        variable: variable, left: income - fixed - variable - saving, byCat: byCat };
    }

    function daysLeft(key) {
      if (key !== currentPeriod() || waitingSalary(key)) return 0;
      return Math.max(1, daysBetween(today, expectedEnd(key)));
    }

    /* Tempo míňania: koľko by si mal mať minuté k dnešku, keby si míňal rovnomerne. */
    function pace(key) {
      var cur = currentPeriod();
      var start = periodStart(key).slice(0, 10), end = expectedEnd(key).slice(0, 10);
      var total = Math.max(1, daysBetween(start, end));
      var elapsed;
      if (key < cur || waitingSalary(key)) elapsed = total;
      else if (key > cur) elapsed = 0;
      else elapsed = Math.min(total, Math.max(0, daysBetween(start, today) + 1));
      var frac = elapsed / total;
      var d = monthData(key);
      var envs = {};
      var sumLimit = 0, sumSpent = 0;
      S.categories.forEach(function (c) {
        if (NOT_SPENDING.indexOf(c.id) > -1 || !(c.limit > 0)) return;
        var spent = d.byCat[c.id] || 0;
        sumLimit += c.limit; sumSpent += spent;
        envs[c.id] = one(c.limit, spent);
      });
      function one(limit, spent) {
        var expected = limit * frac;
        var diff = spent - expected;
        var tol = Math.max(2, limit * 0.08);
        var state = frac >= 1 ? (spent > limit ? 'over' : 'done')
          : elapsed < 4 && spent <= limit ? 'early' // prvé dni je tempo skreslené jedným veľkým nákupom
          : diff > tol ? 'ahead' : diff < -tol ? 'behind' : 'even';
        return {
          limit: limit, spent: spent, expected: expected, diff: diff, state: state,
          projected: elapsed >= 5 && frac > 0 && frac < 1 ? spent / frac : null
        };
      }
      return { frac: frac, elapsed: elapsed, total: total, envs: envs, all: sumLimit > 0 ? one(sumLimit, sumSpent) : null };
    }

    /* Odhad na koniec mesiaca: výdavky doteraz + priemerné denné tempo na zvyšné dni. */
    function forecast(key) {
      if (key !== currentPeriod() || waitingSalary(key)) return null;
      var start = periodStart(key).slice(0, 10), end = expectedEnd(key).slice(0, 10);
      var total = Math.max(1, daysBetween(start, end));
      var elapsed = Math.min(total, Math.max(1, daysBetween(start, today) + 1));
      if (elapsed < 4) return null;
      var d = monthData(key);
      // Tempo z tohto mesiaca, zmiernené priemerom posledných mesiacov (jeden veľký nákup ho nerozhodí).
      var daily = d.variable / elapsed;
      var hist = history(key, 3).filter(function (h) { return h.key !== key && h.variable > 0; });
      if (hist.length) {
        var avgDaily = hist.reduce(function (a, h) { return a + h.variable / h.days; }, 0) / hist.length;
        var w = elapsed / total;
        daily = daily * w + avgDaily * (1 - w);
      }
      var variable = d.variable + daily * (total - elapsed);
      return { variable: variable, left: d.income - d.fixed - d.saving - variable };
    }

    /* Posledných n mesiacov (staršie prvé), pre porovnanie. */
    function history(key, n) {
      var out = [];
      for (var i = n - 1; i >= 0; i--) {
        var k = shiftMonth(key, -i);
        var hasTx = TX.some(function (t) { return t.date.slice(0, 7) <= shiftMonth(k, 1); }) && TX.some(function (t) { return t.date.slice(0, 7) <= k; });
        if (!hasTx) continue;
        var d = monthData(k);
        var days = Math.max(1, daysBetween(periodStart(k).slice(0, 10), (k === currentPeriod() ? today : expectedEnd(k).slice(0, 10))));
        out.push({ key: k, variable: d.variable, fixed: d.fixed, income: d.incomeLogged, byCat: d.byCat, saved: savedIn(k), days: days });
      }
      return out;
    }

    /* Kde míňaš najviac v danom mesiaci (bez pevných platieb a sporenia). */
    function topMerchants(key, n) {
      var by = {};
      monthData(key).tx.forEach(function (t) {
        if (t.amount >= 0) return;
        var c = txCat(t);
        if (NOT_SPENDING.indexOf(c) > -1) return;
        var k = merchantKey(t.merchant) || norm(t.merchant) || '?';
        var o = by[k] = by[k] || { name: t.merchant, sum: 0, count: 0 };
        o.sum -= t.amount; o.count++;
      });
      return Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return b.sum - a.sum; }).slice(0, n || 5);
    }

    /* Sporenie: presuny na sporiaci účet mínus presuny späť. */
    function isSavings(t) { return t.category === 'sporenie' || (t.amount < 0 && txCat(t) === 'sporenie'); }
    function savedIn(key) {
      var inside = inPeriodDay(key);
      var real = TX.filter(function (t) { return inside(t.date) && isSavings(t); }).reduce(function (a, t) { return a - t.amount; }, 0);
      var auto = autoSaving(key);
      return real + (auto ? auto.amount : 0);
    }
    /* Trvalý príkaz na sporenie: B-mail o presune na vlastný sporiaci účet nechodí,
       preto sa v deň príkazu počíta ako odložený, ak ho nevidno medzi platbami. */
    function autoSaving(key) {
      var r = S.reserve;
      if (!r.day || !(r.monthly > 0)) return null;
      var inside = inPeriodDay(key);
      var p = periodStart(key).slice(0, 10).split('-').map(Number), d = null;
      for (var i = 0; i <= 1 && !d; i++) { var c = dueOn(p[0], p[1] - 1 + i, r.day); if (inside(c)) d = c; }
      if (!d || d > today) return null;
      var seen = TX.some(function (t) { return t.amount <= -(r.monthly - 0.01) && isSavings(t) && Math.abs(daysBetween(t.date.slice(0, 10), d)) <= 3; });
      return seen ? null : { date: d, amount: r.monthly };
    }
    function reserve() {
      var r = S.reserve;
      if (!r.from) return null;
      var moved = TX.filter(function (t) { return t.date.slice(0, 10) >= r.from && isSavings(t); }).reduce(function (a, t) { return a - t.amount; }, 0);
      return { balance: r.start + moved, from: r.from };
    }

    /* Stav účtu: zadaný zostatok + všetky pohyby zapísané po zadaní.
       K tomu, čo ešte tento mesiac odíde: nezaplatené pevné platby a zvyšok sporenia. */
    function account() {
      var b = S.balance;
      if (!b.at) return null;
      var moved = TX.filter(function (t) { return t.date.slice(0, 16) > b.at; }).reduce(function (a, t) { return a + t.amount; }, 0);
      // Trvalý príkaz na sporenie bez B-mailu, ktorý prešiel po zadaní stavu.
      var as = autoSaving(currentPeriod());
      if (as && as.date + 'T23:59' > b.at && as.date >= b.at.slice(0, 10)) moved -= as.amount;
      // Automatické platby bez B-mailu (poplatok za účet) strhnuté po zadaní stavu.
      S.fixed.forEach(function (f) {
        if (!f.auto) return;
        paymentsFor(f).forEach(function (p) { if (p.auto && p.date + 'T23:59' > b.at) moved -= f.amount; });
      });
      var now = b.amount + moved;
      var key = currentPeriod();
      var d = monthData(key);
      var unpaid = d.fixedItems.filter(function (f) { return !paidInPeriod(f, key); });
      var fixedLeft = unpaid.reduce(function (a, f) { return a + fixedLeftIn(f, key); }, 0);
      var saveLeft = Math.max(0, d.saving - d.saved);
      var free = now - fixedLeft - saveLeft;
      var dl = daysLeft(key);
      return { now: now, at: b.at, fixedLeft: fixedLeft, unpaid: unpaid, saveLeft: saveLeft, free: free, perDay: dl > 0 ? free / dl : null, days: dl };
    }

    /* Návrhy: platby, ktoré vyzerajú ako pevná platba, a nové opakované predplatné. */
    function suggestions() {
      var out = [];
      var since = addMonths(today, -2);
      var ign = {};
      S.ignored.forEach(function (k) { ign[k] = true; });
      // 1) Rovnaká suma ako pevná platba, ale podľa textu sa nespárovala.
      TX.forEach(function (t) {
        if (!(t.amount < 0) || t.date.slice(0, 10) < since || t.fixedId || fixedFor(t)) return;
        if (txCat(t) === 'sporenie' || ign['tx:' + t.id]) return;
        // Len ak tá pevná platba v tom mesiaci ešte neprišla (inak je to iný nákup s rovnakou sumou).
        var month = t.date.slice(0, 7);
        var f = S.fixed.filter(function (f) {
          return f.amount > 0 && !f.auto && Math.abs(fixedAmt(f) + t.amount) < 0.005 &&
            !paymentsFor(f).some(function (p) { return p.tx && p.date.slice(0, 7) === month; });
        })[0];
        if (f) out.push({ type: 'fixed', id: 'tx:' + t.id, tx: t, f: f, key: merchantKey(t.merchant) });
      });
      // Ten istý obchod sa pýta len raz (najnovšia platba).
      out = out.filter(function (g, i) { return !out.some(function (o, j) { return j !== i && o.key && o.key === g.key && o.tx.date > g.tx.date; }); });
      // 2) Ten istý príjemca s rovnakou sumou aspoň 2 mesiace po sebe → nové predplatné.
      var groups = {};
      TX.forEach(function (t) {
        if (!(t.amount < 0) || t.date.slice(0, 10) < addMonths(today, -4) || fixedFor(t)) return;
        var c = txCat(t);
        if (NOT_SPENDING.indexOf(c) > -1) return;
        // Obchody z obálok (jedlo, doprava…) nie sú predplatné.
        if (c !== 'ostatne' && catById[c] && catById[c].keywords.length) return;
        var k = merchantKey(t.merchant);
        if (!k) return;
        var g = groups[k + '|' + (-t.amount).toFixed(2)] = groups[k + '|' + (-t.amount).toFixed(2)] || { key: k, amount: -t.amount, tx: [] };
        g.tx.push(t);
      });
      Object.keys(groups).forEach(function (gk) {
        var g = groups[gk];
        if (ign['sub:' + g.key]) return;
        var months = {};
        g.tx.forEach(function (t) { months[t.date.slice(0, 7)] = t; });
        var keys = Object.keys(months).sort();
        if (keys.length < 2 || g.tx.length > keys.length + 1) return; // viac platieb za mesiac = nákupy, nie predplatné
        var consecutive = keys.some(function (k, i) { return i > 0 && shiftMonth(keys[i - 1], 1) === k; });
        if (!consecutive || keys[keys.length - 1] < shiftMonth(thisMonth, -1)) return;
        var last = months[keys[keys.length - 1]];
        out.push({ type: 'sub', id: 'sub:' + g.key, key: g.key, amount: g.amount, name: last.merchant, day: Number(last.date.slice(8, 10)), count: keys.length });
      });
      return out;
    }

    return {
      account: account, forecast: forecast, fixedAmt: fixedAmt, fixedLeftIn: fixedLeftIn, history: history, topMerchants: topMerchants, savedIn: savedIn, reserve: reserve, suggestions: suggestions,
      isRefund: isRefund, isSalary: isSalary, isLoan: isLoan, loanOwed: loanOwed,
      settings: S, tx: TX, today: today,
      cat: cat, guessCategory: guessCategory, txCat: txCat, fixedFor: fixedFor, isIncome: isIncome,
      salaryAt: salaryAt, periodStart: periodStart, periodEnd: periodEnd, expectedEnd: expectedEnd,
      currentPeriod: currentPeriod, waitingSalary: waitingSalary, monthLabel: monthLabel,
      monthData: monthData, daysLeft: daysLeft, pace: pace,
      paymentsFor: paymentsFor, fixedStatus: fixedStatus, dueList: dueList, reminders: reminders, paidInPeriod: paidInPeriod
    };
  }

  // Krátky text o stave pevnej platby (appka, widget, notifikácie, e-mail).
  function dni(n) { return n + (n === 1 ? ' deň' : n < 5 ? ' dni' : ' dní'); }
  function dueText(st) {
    if (st.state === 'overdue') {
      var n = -st.daysTo;
      return 'po splatnosti ' + (n === 1 ? 'od včera' : dni(n)) + ' (' + dmy(st.next) + ')';
    }
    if (st.daysTo === 0) return 'splatné dnes';
    if (st.daysTo === 1) return 'splatné zajtra';
    if (st.state === 'soon' || st.daysTo <= 7) return 'splatné o ' + dni(st.daysTo) + ' (' + dmy(st.next) + ')';
    if (st.state === 'ok') return 'ďalšia ' + dmy(st.next);
    return 'nastav deň splatnosti';
  }

  return {
    SALARY_MIN: SALARY_MIN, REMIND_DAYS: REMIND_DAYS, NOT_SPENDING: NOT_SPENDING, MONTHS: MONTHS, PALETTE: PALETTE,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    clone: clone, pad: pad, monthKey: monthKey, shiftMonth: shiftMonth, ymd: ymd, local: local, dmy: dmy,
    norm: norm, cleanMerchant: cleanMerchant, parseMoney: parseMoney, normDate: normDate, normalizeTx: normalizeTx, merchantKey: merchantKey,
    normalizeSettings: normalizeSettings, model: model, dueText: dueText, daysBetween: daysBetween, addMonths: addMonths
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = BudgetCalc;
