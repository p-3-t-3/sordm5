'use strict';

// Spuštění:  node tests/sord-esnap-roundtrip.test.js
//
// Stroj nabootuje vestavěný monitor s testovací cartridge, uloží snapshot a běží
// dál. Snapshot se pak obnoví do úplně nového stroje, který musí běžet přesně
// stejně (CPU, RAM, VRAM, CTC, PSG) jako originál.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const sandbox = {
  console, TextEncoder, TextDecoder,
  atob: s => Buffer.from(s, 'base64').toString('binary')
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
for (const file of [
  'src/cpu/Z80.js', 'src/video/TMS9918.js', 'src/machine/DefaultMonitorRom.js',
  'src/machine/SordMemory.js', 'src/machine/SordKeyboard.js', 'src/machine/SordJoystick.js',
  'src/machine/Z80CTC.js', 'src/audio/SN76489.js', 'src/audio/SN76489Audio.js',
  'src/machine/SordMachine.js', 'src/snapshot/ESnap.js', 'src/snapshot/SordSnapshot.js'
]) {
  vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox, { filename: file });
}
const { SordMachine, SordSnapshot } = sandbox;
const U8 = vm.runInContext('Uint8Array', sandbox);   // pole z realmu sandboxu (instanceof)

function monitorBytes() {
  const binary = sandbox.atob(sandbox.SORD_DEFAULT_MONITOR_ROM_BASE64);
  return U8.from(binary, ch => ch.charCodeAt(0));
}

// Testovací cartridge. Hlavička podle monitoru: $2000 ≠ $FF = cartridge
// přítomna, $2001 = vstupní bod, $2003 = inicializace volaná před startem.
// Program počítá v RAM, píše do VRAM a hraje na PSG, mění tedy všechny bloky;
// přerušení monitoru (CTC3 / VDP) běží dál.
function testCartridge() {
  const code = [
    0x00, 0x06, 0x20,       // $2000: hlavička, start na $2006
    0x05, 0x20,             // $2003: inicializace na $2005
    0xC9,                   // $2005: ret
    0x31, 0x00, 0x80,       // ld sp,$8000
    0x21, 0x00, 0x90,       // ld hl,$9000
    // $200C loop:
    0x34,                   // inc (hl)
    0x7E,                   // ld a,(hl)
    0xD3, 0x10,             // out ($10),a   — VDP data
    0xE6, 0x0F,             // and $0F
    0xF6, 0x90,             // or $90        — PSG: hlasitost tónu A
    0xD3, 0x20,             // out ($20),a
    0x2C,                   // inc l         — zůstává v $9000–$90FF
    0xC3, 0x0C, 0x20        // jp loop
  ];
  return U8.from(code.concat(new Array(1000).fill(0xFF)));   // nekulatá velikost
}

function newMachine() {
  const machine = new SordMachine();
  machine.memory.loadMonitor(monitorBytes(), 'vestavěný');
  return machine;
}

function fingerprint(machine) {
  return JSON.stringify({
    cpu: machine.cpu.getState(),
    ram: Buffer.from(machine.memory.data).toString('base64'),
    vram: Buffer.from(machine.vdp.vram).toString('base64'),
    regs: Array.from(machine.vdp.registers),
    vdp: [machine.vdp.status, machine.vdp.address, machine.vdp.controlLatch, machine.vdp.readAhead],
    ctc: machine.ctc.channels.map(ch => [ch.running, ch.remainingCycles, ch.interruptPending, ch.interruptUnderService]),
    psg: machine.psg.getState(),
    time: [machine.totalCycles, machine.totalFrames]
  });
}

// 1) Originál: boot + běh, snapshot, další běh.
const original = newMachine();
original.memory.loadCartridge(testCartridge(), 'test.rom');
original.attachCPU();
original.reset();
for (let i = 0; i < 120; i++) original.runCpuFrame();

const buffer = SordSnapshot.create(original, { paused: true, cartridgeName: 'test.rom' });
const atSave = fingerprint(original);
for (let i = 0; i < 80; i++) original.runCpuFrame();
const after = fingerprint(original);
assert.notStrictEqual(atSave, after, 'Stroj se během testu musí měnit.');
const pc = original.cpu.getState().pc;
assert(original.psg.writeCount > 1000 && original.memory.data.subarray(0x9000, 0x9100).some(v => v !== 0), `Cartridge neběží (PC $${pc.toString(16)}).`);

// 2) Obnova do čistého stroje (bez cartridge, bez CPU).
const parsed = SordSnapshot.parse(buffer);
assert.strictEqual(parsed.paused, true);
assert.strictEqual(parsed.cartridge.name, 'test.rom');
assert.strictEqual(parsed.meta.cartridge, 'test.rom');

const restored = newMachine();
SordSnapshot.apply(restored, parsed);
assert.strictEqual(fingerprint(restored), atSave, 'Stav po obnově se liší od uloženého.');
assert.strictEqual(restored.memory.cartridgeSize, testCartridge().length);
assert.strictEqual(restored.memory.ramStart, original.memory.ramStart);
assert.strictEqual(restored.ctc.pendingCount, restored.ctc.channels.filter(ch => ch.interruptPending).length);
assert.strictEqual(restored.ctc.underServiceCount, restored.ctc.channels.filter(ch => ch.interruptUnderService).length);

for (let i = 0; i < 80; i++) restored.runCpuFrame();
assert.strictEqual(fingerprint(restored), after, 'Obnovený stroj běží jinak než originál.');

// 3) Snapshot bez cartridge vyjme cartridge z cílového stroje.
const bare = newMachine();
bare.attachCPU();
bare.reset();
for (let i = 0; i < 30; i++) bare.runCpuFrame();
const bareParsed = SordSnapshot.parse(SordSnapshot.create(bare));
assert.strictEqual(bareParsed.cartridge, null);
SordSnapshot.apply(restored, bareParsed);
assert.strictEqual(restored.memory.cartridgeSize, 0);
assert.strictEqual(fingerprint(restored), fingerprint(bare));

// 4) Poškozený soubor ani snapshot jiného stroje nesmí projít parse().
const corrupt = new U8(buffer.slice(0));
corrupt[corrupt.length - 10] ^= 0xFF;
assert.throws(() => SordSnapshot.parse(corrupt), /Kontrolní součet/);

const ES = sandbox.ESnap;
const foreign = ES.encode([ES.rawChunk('SYS ', U8.from([12, 0, 0, 0, ...Buffer.from('ondra-spo186')]), { flags: 1 })]);
assert.throws(() => SordSnapshot.parse(foreign), /není určen pro SORD/);

console.log(`OK — snapshot ${buffer.byteLength} B, round-trip i pokračování běhu shodné.`);
