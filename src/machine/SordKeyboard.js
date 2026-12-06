'use strict';

/**
 * SORD m.5 keyboard matrix.
 *
 * Ports $30-$36 return active-high key bits. The idle state is $00.
 * The layout is taken from the monitor ROM: IN $30 & $0F are the modifiers
 * (bit 0 CTRL, bit 1 FUNC, bits 2-3 SHIFT, tested as AND $0C at $060B),
 * and the key code table at $09F3 lists row $30 bits 6-7 (SPACE, CR) and
 * then rows $31-$36, eight keys each (tests/sord-keymap-rom.test.js).
 */
class SordKeyboard {
  constructor() {
    this.rows = new Uint8Array(7);
    this.codeMap = new Map();
    this.synthetic = new Map();
    this.lastHostEvent = '-';
    this.#buildMap();
  }

  reset() {
    this.rows.fill(0);
    this.synthetic.clear();
    this.lastHostEvent = '-';
  }

  readPort(port) {
    const row = (port & 0xFF) - 0x30;
    return row >= 0 && row < this.rows.length ? this.rows[row] : 0x00;
  }

  keyDown(event) {
    const mapping = this.codeMap.get(event.code);
    if (!mapping) { this.lastHostEvent = `DOWN ${event.code} (nezmapováno)`; return false; }
    this.#set(mapping.port, mapping.mask, true);
    this.lastHostEvent = `DOWN ${event.code} -> $${mapping.port.toString(16).toUpperCase()}/$${mapping.mask.toString(16).toUpperCase().padStart(2, '0')}`;
    return true;
  }

  keyUp(event) {
    const mapping = this.codeMap.get(event.code);
    if (!mapping) { this.lastHostEvent = `UP ${event.code} (nezmapováno)`; return false; }
    this.#set(mapping.port, mapping.mask, false);
    this.lastHostEvent = `UP ${event.code} -> $${mapping.port.toString(16).toUpperCase()}/$${mapping.mask.toString(16).toUpperCase().padStart(2, '0')}`;
    return true;
  }

  /** Useful for debugger output. */
  snapshot() {
    return Array.from(this.rows);
  }

  #set(port, mask, pressed) {
    const row = port - 0x30;
    if (pressed) this.rows[row] |= mask;
    else this.rows[row] &= (~mask) & 0xFF;
  }

  #map(code, port, bit) {
    this.codeMap.set(code, { port, mask: 1 << bit });
  }

  #buildMap() {
    // $30: modifiers, SPACE and CR.
    this.#map('ControlLeft',  0x30, 0);
    this.#map('ControlRight', 0x30, 0);
    this.#map('Tab',          0x30, 1); // FCTN
    this.#map('ShiftLeft',    0x30, 2);
    this.#map('ShiftRight',   0x30, 3);
    this.#map('Space',        0x30, 6);
    this.#map('Enter',        0x30, 7);
    this.#map('NumpadEnter',  0x30, 7);

    // $31: 1 2 3 4 5 6 7 8
    ['Digit1','Digit2','Digit3','Digit4','Digit5','Digit6','Digit7','Digit8']
      .forEach((code, bit) => this.#map(code, 0x31, bit));

    // $32: Q W E R T Y U I
    ['KeyQ','KeyW','KeyE','KeyR','KeyT','KeyY','KeyU','KeyI']
      .forEach((code, bit) => this.#map(code, 0x32, bit));

    // $33: A S D F G H J K
    ['KeyA','KeyS','KeyD','KeyF','KeyG','KeyH','KeyJ','KeyK']
      .forEach((code, bit) => this.#map(code, 0x33, bit));

    // $34: Z X C V B N M ,
    ['KeyZ','KeyX','KeyC','KeyV','KeyB','KeyN','KeyM','Comma']
      .forEach((code, bit) => this.#map(code, 0x34, bit));

    // $35: 9 0 - ^ . / _ \
    this.#map('Digit9',    0x35, 0);
    this.#map('Digit0',    0x35, 1);
    this.#map('Minus',     0x35, 2);
    this.#map('Equal',     0x35, 3);
    this.#map('Period',    0x35, 4);
    this.#map('Slash',     0x35, 5);
    this.#map('Backquote', 0x35, 6);
    this.#map('Backspace', 0x35, 7);

    // $36: O P @ [ L ; : ]
    this.#map('KeyO',         0x36, 0);
    this.#map('KeyP',         0x36, 1);
    this.#map('BracketLeft',  0x36, 2);
    this.#map('BracketRight', 0x36, 3);
    this.#map('KeyL',         0x36, 4);
    this.#map('Semicolon',    0x36, 5);
    this.#map('Quote',        0x36, 6);
    this.#map('Backslash',    0x36, 7);
  }
}

window.SordKeyboard = SordKeyboard;
