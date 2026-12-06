# ESNAP 1.0 — Emulator Snapshot Format

ESNAP je platformově a strojově nezávislý kontejner pro stav emulovaného
počítače. Stejný soubor má být možné používat ve webulátoru, picoM8 i emulátoru
na Raspberry Pi. Vícebajtová čísla jsou vždy little-endian.

## Přípona a identifikace

- přípona: `.esnap`
- magic: osm bajtů `EMUSNAP\0`
- MIME: `application/x-emulator-snapshot`

## Hlavička souboru (32 bajtů)

| Offset | Typ | Význam |
|---:|---|---|
| 0 | 8 B | `EMUSNAP\0` |
| 8 | u16 | hlavní verze |
| 10 | u16 | vedlejší verze |
| 12 | u16 | délka hlavičky souboru, v1 = 32 |
| 14 | u16 | délka hlavičky bloku, v1 = 24 |
| 16 | u32 | příznaky souboru |
| 20 | u32 | počet bloků |
| 24 | u32 | celková délka souboru |
| 28 | u32 | CRC32 všeho od offsetu 32 do konce |

## Hlavička bloku (24 bajtů)

| Offset | Typ | Význam |
|---:|---|---|
| 0 | 4 B | ASCII typ bloku |
| 4 | u16 | instance komponenty |
| 6 | u16 | verze schématu komponenty |
| 8 | u16 | kódování: 0 = raw, 1 = UTF-8 JSON |
| 10 | u16 | flags: bit 0 required, bit 1 embedded media |
| 12 | u32 | uložená délka |
| 16 | u32 | délka po rozbalení |
| 20 | u32 | CRC32 dat bloku |

ESNAP 1.0 nekomprimuje, takže obě délky musejí být stejné. Implementace smí
přeskočit neznámý nepovinný blok. Neznámý blok s příznakem `required` musí
odmítnout dříve, než změní stav běžícího stroje.

## SORD m5, schéma 1

`machineId` = `sord-m5`, varianta `default`. Kontejner (`src/snapshot/ESnap.js`)
je shodný s webulátorem Ondra SPO 186; bloky `SYS `, `META`, `TIME`, `CPU `,
`PSG ` a `EXEC` mají stejné kódování jako u Ondry.

| Blok | Kódování | Povinný | Obsah |
|---|---|---|---|
| `SYS ` | raw | ano | `machineId` a varianta bez potřeby JSON parseru |
| `META` | JSON | ne | jméno stroje, čas vytvoření, emulátor, jméno cartridge |
| `TIME` | raw | ano | u64 T-states od resetu, u64 počet snímků |
| `CPU ` | raw | ano | Z80, 40 bajtů (viz níže) |
| `RAM ` | raw | ano | 57 344 bajtů — obraz adres `$2000`–`$FFFF` |
| `ROM ` | raw | ano, media | 8 192 bajtů monitoru (`$0000`–`$1FFF`) |
| `VDP ` | raw | ano | TMS9918A, 16 400 bajtů |
| `CTC ` | raw | ano | Z80 CTC, 100 bajtů |
| `PSG ` | raw | ano | SN76489, 48 bajtů |
| `CART` | raw | ano, media | cartridge; chybí-li, žádná není vložena |
| `EXEC` | raw | ne | 1 bajt: 1 = pozastaveno |

`RAM ` pokrývá vždy celé `$2000`–`$FFFF`. Při obnově se nejdřív vloží cartridge
a do RAM se zapíše jen část od začátku RAM (konec cartridge zarovnaný na 2 kB);
bajty pod ní se ignorují.

### `CART`

| Offset | Typ | Význam |
|---:|---|---|
| 0 | u16 | délka jména souboru |
| 2 | UTF-8 | jméno souboru |
| 2+n | bajty | obsah ROM přesně tak, jak byl vložen (před zarovnáním) |

### `VDP `

| Offset | Typ | Význam |
|---:|---|---|
| 0 | 16 384 B | VRAM |
| 16 384 | 8 B | registry R0–R7 |
| 16 392 | u8 | stavový registr |
| 16 393 | u8 | latch řídicího portu (0/1) |
| 16 394 | u8 | první bajt řídicího zápisu |
| 16 395 | u8 | read-ahead buffer |
| 16 396 | u16 | adresa VRAM (14 bitů) |
| 16 398 | u16 | rezervováno, 0 |

### `CTC `

Bajt 0 = základ vektoru (`& $F8`), bajty 1–3 rezervované, pak čtyři kanály po
24 bajtech:

| Offset | Typ | Význam |
|---:|---|---|
| 0 | u16 | příznaky: bit 0 IRQ povoleno, 1 counter mode, 2 předdělička /256, 3 vzestupná hrana, 4 externí trigger, 5 čeká na časovou konstantu, 6 běží, 7 IRQ čeká, 8 IRQ v obsluze |
| 2 | u16 | časová konstanta (1–256, 0 = nenastavena) |
| 4 | u32 | perioda v taktech CPU (timer) nebo hranách (counter) |
| 8 | i32 | zbývá do dalšího přetečení |
| 12 | u32 | diagnostika: vygenerovaná IRQ |
| 16 | u32 | diagnostika: přijatá IRQ |
| 20 | u32 | rezervováno, 0 |

### `CPU `

`CPU ` používá číslo instance z hlavičky bloku, takže jeden stroj může mít více
procesorů. Payload začíná společnou osmibajtovou obálkou:

| Offset | Typ | Význam |
|---:|---|---|
| 0 | 4 B | identifikátor architektury |
| 4 | u16 | verze stavu konkrétního procesoru |
| 6 | u16 | CPU flags, ve verzi 1 nulové |

Definované identifikátory architektur:

| ID | Procesor |
|---|---|
| `Z80 ` | Zilog Z80 |
| `8080` | Intel 8080 |
| `6502` | MOS Technology 6502 |
| `68K ` | Motorola 68000 |

SORD používá `CPU / instance 0`, architekturu `Z80 ` a verzi stavu 1. Za
osmibajtovou obálkou následuje 32 bajtů: hlavní a alternativní osmibitové
registry včetně zabaleného F/F', IX, IY, SP, PC, I, R, IM, řídicí příznaky a
interní čítač právě prováděné instrukce. Celý blok má tedy 40 bajtů.

### `PSG `

Ukládá pouze skutečný obnovitelný stav: osm registrů, latched register,
tři fáze tónů, fázi šumu, LFSR a diagnostické počítadlo zápisů. Fáze jsou u32
fixed-point, kde celý rozsah 0…2^32 představuje jednu periodu. Takt čipu ani
odvozené frekvence a hlasitosti se neukládají; patří ke konfiguraci stroje.

Fyzicky stisknuté klávesy, AudioContext, canvas, GPIO a otevřené hostitelské
soubory nejsou stav emulovaného hardwaru a do ESNAP nepatří.
