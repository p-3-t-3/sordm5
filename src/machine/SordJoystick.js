'use strict';

/**
 * SORD m.5 dual joystick input.
 *
 * Port $37 (mirrored at $3F) returns active-high direction bits:
 *   bit 0  joystick 1 right
 *   bit 1  joystick 1 up
 *   bit 2  joystick 1 left
 *   bit 3  joystick 1 down
 *   bit 4  joystick 2 right
 *   bit 5  joystick 2 up
 *   bit 6  joystick 2 left
 *   bit 7  joystick 2 down
 *
 * The original SORD joystick interface has no fire-button bits on this port.
 */
class SordJoystick {
  constructor() {
    this.value = 0x00;
    this.codeMap = new Map();
    this.lastHostEvent = '-';
    this.#buildMap();
  }

  reset() {
    this.value = 0x00;
    this.lastHostEvent = '-';
  }

  readPort() {
    return this.value;
  }

  keyDown(event) {
    const mask = this.codeMap.get(event.code);
    if (mask === undefined) return false;
    this.value |= mask;
    this.lastHostEvent = `DOWN ${event.code} -> $37/$${mask.toString(16).toUpperCase().padStart(2, '0')}`;
    return true;
  }

  keyUp(event) {
    const mask = this.codeMap.get(event.code);
    if (mask === undefined) return false;
    this.value &= (~mask) & 0xFF;
    this.lastHostEvent = `UP ${event.code} -> $37/$${mask.toString(16).toUpperCase().padStart(2, '0')}`;
    return true;
  }

  snapshot() {
    return this.value;
  }

  #map(code, bit) {
    this.codeMap.set(code, 1 << bit);
  }

  #buildMap() {
    // Joystick 1: cursor keys.
    this.#map('ArrowRight', 0);
    this.#map('ArrowUp',    1);
    this.#map('ArrowLeft',  2);
    this.#map('ArrowDown',  3);

    // Joystick 2: numeric keypad. Num Lock state does not matter because
    // KeyboardEvent.code identifies the physical keypad keys.
    this.#map('Numpad6', 4);
    this.#map('Numpad8', 5);
    this.#map('Numpad4', 6);
    this.#map('Numpad2', 7);
  }
}

window.SordJoystick = SordJoystick;
