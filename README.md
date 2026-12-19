Rozpočet

Aplikácia na sledovanie výdavkov. Beží v iPhone ako webová appka z plochy, funguje aj offline a dáta sa synchronizujú do Google tabuľky cez Apps Script.

Väčšina vecí sa zapisuje sama: platby cez Apple Pay zapíše skratka v iPhone, prevody, výplatu a platby kartou skript vytiahne z B-mailov od Tatra banky. Kategórie sa priraďujú podľa kľúčových slov a keď platbe zmením kategóriu, appka si obchod zapamätá.

Mesiac sa neráta od prvého, ale od výplaty (príjem aspoň 850 €, dá sa zmeniť v nastaveniach).

Pevné platby (nájom, telefón, predplatné…) sa odškrtnú samy, keď príde platba s ich kľúčovým slovom. Ak niečo nepríde do splatnosti, raz za mesiac (od 15.) mi príde upozornenie e-mailom zo skriptu a notifikácia z widgetu v Scriptable.

Súbory
index.html, app.js, app.css – samotná appka
calc.js – výpočty (obdobia, tempo míňania, splatnosti), používa ich appka, widget aj skript
widget-loader.js, widget-core.js – widget pre Scriptable
apps-script/Code.gs – backend v Google tabuľke

Kľúč, čísla účtov a osobné údaje (mená, sumy, zamestnávateľ) v repe nie sú. Kľúč a účty sú v Code.gs len ako zástupné hodnoty, ostatné je v hárku Nastavenia.

Keby som to nastavoval odznova
V Tatra banke zapnúť B-mail e-mailom pre všetky pohyby na účte (na Gmail, pod ktorým beží skript).
Do Apps Scriptu vložiť Code.gs, doplniť TOKEN, MAIN_ACCOUNT a SAVINGS, raz spustiť zapnutAutomatizaciu a nasadiť ako webovú aplikáciu.
V appke v nastaveniach zadať adresu skriptu a kľúč, pri pevných platbách doplniť kľúčové slová a deň splatnosti.
V Skratkách pridať automatizáciu, ktorá ráno spustí skript widgetu, aby notifikácie chodili spoľahlivo.
