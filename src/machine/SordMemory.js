'use strict';

class SordMemory {
  static MONITOR_SIZE = 0x2000;
  static CARTRIDGE_BASE = 0x2000;
  static ROM_PAGE_SIZE = 0x0800;

  constructor() {
    this.data = new Uint8Array(0x10000);
    this.data.fill(0xFF);
    this.monitorSize = 0;
    this.monitorSource = 'none';
    this.cartridgeSize = 0;
    this.cartridgeMappedSize = 0;
    this.cartridgeSource = 'none';
    this.ramStart = SordMemory.CARTRIDGE_BASE;
    this.ramEnd = 0x10000; // jako základ máme paměť až do 64kB
    this.overlayEnabled = false;
    this.expansionRam = null;
  }

  static alignRomSize(size) {
    if (!Number.isInteger(size) || size < 0) throw new TypeError('Neplatná velikost ROM.');
    if (size === 0) return 0;
    return Math.ceil(size / SordMemory.ROM_PAGE_SIZE) * SordMemory.ROM_PAGE_SIZE;
  }

  resetRAM() {
    if (this.ramStart < this.ramEnd) this.data.fill(0, this.ramStart, this.ramEnd);
    if (this.expansionRam) this.expansionRam.fill(0);
  }

  loadMonitor(bytes, source = 'custom') {
    if (!(bytes instanceof Uint8Array) || bytes.length !== SordMemory.MONITOR_SIZE) {
      throw new Error('Monitor ROM musí mít přesně 8192 bajtů.');
    }
    this.data.set(bytes, 0x0000);
    this.monitorSize = bytes.length;
    this.monitorSource = source;
  }

  loadCartridge(bytes, source = 'custom') {
    if (!(bytes instanceof Uint8Array)) throw new TypeError('Cartridge musí být Uint8Array.');
    if (bytes.length === 0) throw new Error('Cartridge ROM je prázdná.');

    const mappedSize = SordMemory.alignRomSize(bytes.length);
    if (SordMemory.CARTRIDGE_BASE + mappedSize > this.ramEnd) {
      throw new Error('Cartridge se nevejde před konec základní RAM ($8FFF).');
    }

    // Celý cartridge prostor nejdřív odpojíme. Nevyužitá část EPROM je 0xFF,
    // nikdy RAM. Tím se nekulaté dumpy chovají jako fyzický ROM čip.
    this.data.fill(0xFF, SordMemory.CARTRIDGE_BASE, this.ramEnd);
    this.data.set(bytes, SordMemory.CARTRIDGE_BASE);
    this.cartridgeSize = bytes.length;
    this.cartridgeMappedSize = mappedSize;
    this.cartridgeSource = source;
    this.#recalculateRamStart();
    return this.getCartridgeInfo();
  }

  ejectCartridge() {
    this.data.fill(0x00, SordMemory.CARTRIDGE_BASE, this.ramEnd);
    this.cartridgeSize = 0;
    this.cartridgeMappedSize = 0;
    this.cartridgeSource = 'none';
    this.#recalculateRamStart();
  }

  getMonitorInfo() {
    return { size: this.monitorSize, source: this.monitorSource };
  }

  getCartridgeInfo() {
    return {
      size: this.cartridgeSize,
      mappedSize: this.cartridgeMappedSize,
      padding: this.cartridgeMappedSize - this.cartridgeSize,
      source: this.cartridgeSource,
      ramStart: this.ramStart
    };
  }

  #recalculateRamStart() {
    this.ramStart = SordMemory.CARTRIDGE_BASE + this.cartridgeMappedSize;
  }

  enable64KExpansion(enabled) {
    if (!this.expansionRam) this.expansionRam = new Uint8Array(0x10000);
    this.overlayEnabled = Boolean(enabled);
  }

  read8(address) {
    address &= 0xFFFF;
    if (this.overlayEnabled) return this.expansionRam[address];

    if (address < this.ramStart) return this.data[address];
    if (address < this.ramEnd) return this.data[address];
    return 0xFF;
  }

  write8(address, value) {
    address &= 0xFFFF;
    value &= 0xFF;
    if (this.overlayEnabled) {
      this.expansionRam[address] = value;
    } else if (address >= this.ramStart && address < this.ramEnd) {
      this.data[address] = value;
    }
  }
}

window.SordMemory = SordMemory;
