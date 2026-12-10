# Rozpočet

Osobná appka na sledovanie výdavkov pre iPhone. Beží ako webová appka z ikonky na ploche (bez lišty Safari) a funguje aj offline.

- **Prehľad** – koľko ostáva tento mesiac, koľko na deň, tempo míňania, obálky kategórií s limitmi, upozornenie na nezaplatené
- **Platby** – zoznam platieb podľa dní, filtrovanie podľa kategórie, úprava a mazanie (so „Späť“)
- **Pevné** – nájom, telefón, predplatné; odškrtnú sa samy, keď príde platba
- **Nastavenia** – pripojenie, limity, kľúčové slová, pevné platby so splatnosťou, príjem, záloha a obnova

Dáta sa ukladajú v telefóne a synchronizujú sa so súkromnou Google tabuľkou cez Google Apps Script.
V tomto repe nie sú žiadne osobné dáta ani kľúče – tie sú len v Google tabuľke a v nastaveniach appky v telefóne.

## Čo sa deje samo

| Čo | Ako |
|---|---|
| Platby cez Apple Pay | skratka v iPhone ich zapíše hneď po zaplatení |
| Prevody, trvalé príkazy, inkasá, výplata, platby fyzickou kartou | Google skript každých 10 minút prečíta B-mail od Tatra banky (`apps-script/Automatizacia.gs`) |
| Duplicity | platba kartou, ktorú už zapísala skratka Apple Pay (rovnaká suma ± 3 dni), sa z B-mailu nezapíše druhýkrát |
| Nový mesiac | začne sám, keď príde príjem aspoň 850 € (dá sa zmeniť v Nastaveniach) |
| Kategória | podľa kľúčových slov; keď platbe zmeníš kategóriu, appka si obchod zapamätá |
| Pevné platby | odškrtnú sa samy, keď príde platba s ich kľúčovým slovom (napr. „orange“ alebo číslo účtu prenajímateľa); nezarátajú sa do výdavkov |
| Nezaplatené | ak platba nepríde do dňa splatnosti (alebo mesiac od poslednej platby), príde notifikácia z widgetu a e-mail z Google skriptu |

Výpočty (obdobia, tempo, splatnosti) sú v `calc.js` a používa ich appka, widget aj Google skript, takže všade vychádza to isté.

## Nastavenie automatizácie

### 1. B-mail v Tatra banke
V appke Tatra banka: Nastavenia → B-mail → zapni e-mailové notifikácie o pohyboch na účte (všetky sumy, prichádzajúce aj odchádzajúce).
E-maily musia chodiť na Gmail účtu, pod ktorým beží Google skript Rozpočtu.

### 2. Google skript
1. Otvor projekt Google skriptu Rozpočtu (ten, z ktorého je adresa `…/exec`).
2. Pridaj nový súbor `Automatizacia.gs` a vlož doň obsah `apps-script/Automatizacia.gs`. Pôvodný kód nemeň.
3. Do `KLUC` vlož kľúč z appky.
4. Vyber funkciu `nastavAutomatizaciu` a stlač **Spustiť**, povoľ prístupy (Gmail, odosielanie e-mailov, externé požiadavky).
5. Na kontrolu môžeš spustiť `testBmail` – v logu uvidíš, ako skript prečítal posledné B-maily (nič nezapíše).

### 3. Notifikácie v iPhone (widget)
Widget v Scriptable sa obnovuje sám a pri nezaplatenej platbe pošle notifikáciu. Aby to chodilo aj vtedy, keď sa widget dlho neobnoví:
Skratky → Automatizácia → Nová → **Čas dňa** (napr. 9:00, denne) → **Spustiť ihneď** → akcia Scriptable **Run Script** → skript Rozpočtu (v nastaveniach akcie vypni „Run In App“).

### 4. Pevné platby v appke
Nastavenia → Pevné platby: ku každej doplň text, ktorý sa objaví v platbe (názov obchodu, meno príjemcu alebo číslo účtu), deň splatnosti a ako často sa platí.
Bez dňa splatnosti sa ďalšia splatnosť ráta mesiac (alebo štvrťrok, rok…) od poslednej platby.
