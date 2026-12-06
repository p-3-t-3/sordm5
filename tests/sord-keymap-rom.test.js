'use strict';

// Spuštění:  node tests/sord-keymap-rom.test.js
//
// Mapa kláves proti tabulce kódů v monitoru SORD m.5 ($09F3, bez modifikátorů):
// 2 bajty pro řádek $30 (bity 6-7: SPACE, CR), pak řádky $31-$36 po 8 klávesách.
// Každá PC klávesa musí stisknout tu pozici, pro kterou monitor vrátí očekávaný znak.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const sandbox = { atob: s => Buffer.from(s, 'base64').toString('binary') };
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const file of ['src/machine/DefaultMonitorRom.js', 'src/machine/SordKeyboard.js'])
  vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox, { filename: file });

const rom = Buffer.from(sandbox.SORD_DEFAULT_MONITOR_ROM_BASE64, 'base64');
const TABLE = 0x09F3;

// kód z tabulky monitoru pro stisknutou pozici (řádek, bit)
function romCode(port, bit) {
  if (port === 0x30) return bit >= 6 ? rom[TABLE + bit - 6] : undefined;
  return rom[TABLE + 2 + (port - 0x31) * 8 + bit];
}

function pressed(code) {
  const kb = new sandbox.SordKeyboard();
  kb.keyDown({ code });
  const rows = kb.snapshot();
  const hits = [];
  rows.forEach((v, r) => { for (let b = 0; b < 8; b++) if (v & (1 << b)) hits.push([0x30 + r, b]); });
  assert.strictEqual(hits.length, 1, `${code}: má stisknout právě jednu pozici`);
  return hits[0];
}

const expect = {
  Space: ' ', Enter: '\r', NumpadEnter: '\r',
  Minus: '-', Equal: '^', Period: '.', Slash: '/', Backquote: '_', Backspace: '\\',
  BracketLeft: '@', BracketRight: '[', Semicolon: ';', Quote: ':', Backslash: ']', Comma: ',',
};
for (const c of 'QWERTYUIOPASDFGHJKLZXCVBNM') expect['Key' + c] = c.toLowerCase();
for (let d = 0; d <= 9; d++) expect['Digit' + d] = String(d);

let n = 0;
for (const [code, ch] of Object.entries(expect)) {
  const [port, bit] = pressed(code);
  assert.strictEqual(romCode(port, bit), ch.charCodeAt(0), `${code} → $${port.toString(16)}/${bit}`);
  n++;
}

// modifikátory: řádek $30, bity 0-3 (monitor je čte jako IN $30 & $0F)
for (const [code, bit] of [['ControlLeft', 0], ['Tab', 1], ['ShiftLeft', 2], ['ShiftRight', 3]]) {
  assert.deepStrictEqual(pressed(code), [0x30, bit], code);
  n++;
}
console.log(`SORD keymap proti ROM: ${n} kláves OK`);
