# SORD m5 Web Emulator — Phase 2

Phase 2 navazuje na první úspěšný boot monitoru a přidává první časované zařízení.

## Novinky

- opravené pořadí RGB/BGR při zápisu `Uint32Array` do Canvas `ImageData`
- minimální čtyřkanálový Z80 CTC na portech `$00-$03`
- zápis základního CTC vektoru
- timer mode s předděličkou `/16` a `/256`
- časová konstanta, včetně hodnoty `0 = 256`
- pending interrupt a obsluha Z80 `IM 2`
- CTC běží podle skutečných taktů jednotlivých instrukcí
- VBlank status VDP je oddělený od samotného renderování
- rozšířený diagnostický panel: `I`, `IM`, `IFF1`, `IFF2`, `HALT`, CTC0 a počet IRQ

## Aktuální omezení

- counter mode a externí trigger CTC zatím nemají připojené signály
- daisy-chain priorita je zatím zjednodušená na první pending kanál
- VDP interrupt není ještě připojen do přerušovací soustavy
- klávesnice, PSG a kazeta zatím nejsou implementovány
- paměťová mapa stále používá zjednodušený model Phase 1

## Test očekávaný pro STC player

Inicializace:

```asm
ld a,$A7
out ($00),a
ld a,$5D
out ($00),a
```

nastaví CTC0 jako timer s IRQ, předděličkou `/256` a konstantou 93, tedy přibližně 150 Hz při CPU/CTC taktu 3,579545 MHz.


## Phase 2.1 – CTC vector diagnostics

- CTC interrupt vector is now explicitly `(base & $F8) | (channel << 1)`.
- Channel priority is CTC0, CTC1, CTC2, CTC3.
- Debug panel shows generated and accepted IRQ counts for every channel and the last acknowledged vector.

## Phase 2.2 – klidový stav klávesnice

Porty `$30` až `$36` nyní při neimplementované klávesnici vracejí `$00`. Klávesnice SORD M5 používá aktivní jedničky, takže `$00` znamená, že není stisknuta žádná klávesa ani modifikátor.

## Phase 2.3 – keyboard

- ports `$30`–`$36` are now backed by a live active-high keyboard matrix
- idle value remains `$00`
- browser keys are mapped to the original SORD rows according to the machine keyboard layout
- `Ctrl`, both `Shift` keys, `Tab` as `FCTN`, `Space` and `Enter` are supported
- the debugger shows all seven keyboard port bytes in real time


## Phase 2.4
Klávesnicové porty $30-$36 jsou nyní správně zrcadlené také na $38-$3E (A3 se nedekóduje), jak odpovídá zapojení.


## Phase 2.5 – diagnostika klávesnice

Debugger zobrazuje počty čtení kanonických portů $30-$36, přesné adresy $30-$3F, poslední hodnotu/PC a poslední browserovou klávesovou událost.

## Phase 3.0.3b – tři tónové kanály

- Web Audio nyní generuje a míchá Tone A, Tone B a Tone C
- každý kanál používá vlastní 10bitovou periodu a samostatnou fázi
- registry hlasitosti 0–15 používají relativní útlumovou tabulku z referenční implementace JOndra
- hodnota hlasitosti 15 kanál úplně umlčí
- šumový kanál zatím není generován; jeho registry a zápisy zůstávají dostupné v debuggeru


## Phase 3.0.3c

SN76489 audio now includes all three tone channels and the noise channel: periodic/white LFSR modes, fixed /512, /1024, /2048 clocks and Tone C-derived clocking.

## Phase 5.2 — Memory manager

- The original 8 kB monitor ROM is bundled and loaded automatically.
- A custom 8 kB monitor can replace it and is retained in browser storage; the original can be restored from the UI.
- The inserted cartridge is retained across reset and page reload until explicitly ejected.
- Cartridge dumps are rounded up to 2 kB mapping pages and padded with `0xFF`; RAM begins after the mapped ROM block, not after the last byte in the file.

## UI — rodina PMD 85 / Ondra

- Vzhled sjednocený s webulátory PMD 85 a Ondra SPO 186: CRT vlevo, ovládací sloupec vpravo, pod obrazovkou celá obrazovka a stav s LED.
- Monitor ROM je jediný vestavěný (volba vlastního monitoru zrušena, starý uložený monitor se z `localStorage` maže).
- Šachta CARTRIDGE: vložit / vyjmout, případně přetažením `.rom` / `.bin` na obrazovku. Po vložení se stroj resetuje a CPU hned běží.
- Stroj se po otevření stránky sám spustí (vestavěný monitor + případně uložená cartridge).
- RESET, PAUZA / BĚŽ, ZVUK, DEBUG (registry, CTC, PSG) a NÁPOVĚDA.
- Obraz je vždy barevný; volí se jen scanlines (pamatuje se). Scanlines se kreslí v celých fyzických pixelech.
- Hlavní smyčka dávkuje snímky 50 Hz podle reálného času, takže rychlost nezávisí na obnovovací frekvenci monitoru.

## Snapshoty ESNAP

- Tlačítka 💾 ULOŽIT / 📂 NAHRÁT, nebo přetažení `.esnap` na obrazovku.
- Formát ESNAP 1.0 sdílený s webulátorem Ondra SPO 186 (`src/snapshot/ESnap.js` je shodná kopie); bloky SORDu popisuje `ESNAP_FORMAT.md`.
- Snapshot obsahuje CPU, RAM, monitor, cartridge (je-li vložena), VDP, CTC, PSG a stav pauzy. Načtená cartridge zůstane v šachtě i po reloadu.
- Soubor se nejdřív celý ověří (`SordSnapshot.parse`) a teprve pak zapíše do stroje (`SordSnapshot.apply`).
- Test: `node tests/sord-esnap-roundtrip.test.js` — obnovený stroj musí běžet přesně stejně jako originál.
- Test: `node tests/sord-keymap-rom.test.js` — mapa kláves proti tabulce kódů v monitoru.

## Spuštění z odkazu

`index.html?CART=jmeno` vloží cartridge `carts/jmeno.rom` (přípona `.rom` se doplní, pokud chybí; jiná přípona, např. `?CART=hra.bin`, se zachová) a hned ji spustí. Název parametru nerozlišuje velikost písmen, povolené jsou jen prosté názvy souborů (žádné cesty). Při chybě se ohlásí a SORD naběhne s monitorem.

## Licence

Kód emulátoru je pod licencí MIT, viz `LICENSE`. `Z80.js` a části `TMS9918.js` odvozené z vrEmuTms9918
jsou samostatné komponenty pod licencí MIT (texty v `licenses/`). Obraz monitoru a přiložená cartridge
jsou materiál třetích stran, viz `THIRD_PARTY.md`.
