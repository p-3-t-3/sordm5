# Materiál třetích stran

Licence MIT v souboru `LICENSE` se vztahuje na kód emulátoru (`src/`, `index.html`, `tests/`)
a jeho dokumentaci, s výjimkami uvedenými níže.

| Soubory | Co to je | Licence / původ |
|---|---|---|
| `src/cpu/Z80.js` | interpretační jádro Z80, s místními úpravami | MIT, Molly Howell (DrGoldfire), `licenses/Z80-MIT.txt` |
| `src/video/TMS9918.js` | video TMS9918A, odvozené z datasheetu a z projektu vrEmuTms9918 | MIT, Troy Schrapel, `licenses/vrEmuTms9918-MIT.txt` |
| `src/machine/DefaultMonitorRom.js` | obraz monitoru SORD m.5 (8 KB, Base64) | Sord Computer Corporation, licence MIT se nevztahuje |
| `carts/Ondra_mezi_balvany_m5.rom` | hra Ondra mezi balvany, převod pro SORD m.5 | Jan Heřman (72ka), [github.com/72ka/Tesla_Ondra](https://github.com/72ka/Tesla_Ondra); přiloženo se svolením autora, licence MIT se nevztahuje |

## Odkud kód vychází

- Deska SORD m.5, paměť, klávesnice, joystick, Z80 CTC a zvuk jsou napsané v tomto projektu podle
  katalogových listů, dobové dokumentace a chování původní ROM.
- Rozložení klávesnice je odvozené z monitoru (modifikátory `IN $30 & $0F`, tabulka kódů `$09F3`),
  ověřuje ho `tests/sord-keymap-rom.test.js`.
- Zvukový čip SN76489 je napsaný podle katalogového listu TI SN76489A (útlum 2 dB na krok).
  Tabulka hlasitosti, která původně pocházela z kódu přibaleného k emulátoru JOndra, byla
  2026-12-05 nahrazena hodnotami z katalogového listu.
- Ovladač SORD m5 v MAME posloužil jen jako technická reference zapojení (např. CTC3 = přerušení VDP).
