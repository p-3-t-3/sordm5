'use strict';

/*
 * Minimal JavaScript TMS9918A/TMS9929A implementation for SORD M5 Phase 2.
 * Architecture and behaviour follow the TMS9918A data sheet and the MIT
 * vrEmuTms9918 project by Troy Schrapel. This phase renders the four display
 * modes. Phase 4.3 adds the TMS9918A four-sprites-per-scanline limit
 * and fifth-sprite status reporting. Phase 4.4 adds pixel-accurate sprite
 * coincidence detection and status bit 5. Phase 4.5 reports the last sprite
 * processed in status bits 0-4 when the fifth-sprite flag is clear, and shares
 * one sprite-row pixel walker between rendering and coincidence testing.
 */
class TMS9918 {
  static WIDTH = 256;
  static HEIGHT = 192;

  // Canvas ImageData is RGBA byte ordered. On the little-endian machines used
  // by browsers, Uint32 writes therefore have to be encoded as 0xAABBGGRR.
  static PALETTE = new Uint32Array([
    0xFF000000, 0xFF000000, 0xFF3BB747, 0xFF6ECC7C,
    0xFFE6555D, 0xFFF17680, 0xFF4B4BED, 0xFFF1C76F,
    0xFF4F5AE0, 0xFF6A80F0, 0xFF3FC3C7, 0xFF6FCED3,
    0xFF3BAF3B, 0xFFC95BB6, 0xFFCCCCCC, 0xFFFFFFFF
  ]);

  constructor() {
    this.vram = new Uint8Array(0x4000);
    this.registers = new Uint8Array(8);
    this.framebuffer = new Uint32Array(TMS9918.WIDTH * TMS9918.HEIGHT);
    this.sprites = [];
    this.reset();
  }

  reset() {
    this.registers.fill(0);
    this.status = 0;
    this.address = 0;
    this.controlLatch = 0;
    this.controlFirstByte = 0;
    this.readAhead = 0;
    this.framebuffer.fill(TMS9918.PALETTE[0]);
    this.sprites = [];
    this.lastSpriteProcessed = 31;
  }

  writeControl(value) {
    value &= 0xFF;
    if (this.controlLatch === 0) {
      this.controlFirstByte = value;
      this.controlLatch = 1;
      return;
    }

    if (value & 0x80) {
      this.registers[value & 7] = this.controlFirstByte;
    } else {
      this.address = (this.controlFirstByte | ((value & 0x3F) << 8)) & 0x3FFF;
      if ((value & 0x40) === 0) {
        this.readAhead = this.vram[this.address];
        this.address = (this.address + 1) & 0x3FFF;
      }
    }
    this.controlLatch = 0;
  }

  writeData(value) {
    value &= 0xFF;
    this.controlLatch = 0;
    this.readAhead = value;
    this.vram[this.address] = value;
    this.address = (this.address + 1) & 0x3FFF;
  }

  readData() {
    this.controlLatch = 0;
    const value = this.readAhead;
    this.readAhead = this.vram[this.address];
    this.address = (this.address + 1) & 0x3FFF;
    return value;
  }

  readStatus() {
    const value = this.status;
    this.status = 0;
    this.controlLatch = 0;
    return value;
  }

  setRegister(index, value) {
    this.writeControl(value);
    this.writeControl(0x80 | (index & 7));
  }

  setWriteAddress(address) {
    this.writeControl(address & 0xFF);
    this.writeControl(0x40 | ((address >>> 8) & 0x3F));
  }

  writeBlock(address, data) {
    this.setWriteAddress(address);
    for (const value of data) this.writeData(value);
  }



  /*
   * Phase 4.1: decode the Sprite Attribute Table (SAT).
   *
   * Each SAT entry is four bytes: Y, X, pattern number and colour/flags.
   * The Y byte contains the scanline immediately above the sprite, hence the
   * visible top coordinate is Y + 1. Values E0h..FFh wrap to -31..0, which
   * permits sprites to enter from above the active picture. D0h terminates
   * the active sprite list.
   *
   * No pixels are drawn in this phase. The returned objects are deliberately
   * complete enough for the later scanline renderer, collision logic and
   * fifth-sprite detection to use the same decoded data.
   */
  parseSprites() {
    const attributeBase = this.#spriteAttributeTableAddress();
    const patternBase = this.#spritePatternTableAddress();
    const size = (this.registers[1] & 0x02) !== 0 ? 16 : 8;
    const magnified = (this.registers[1] & 0x01) !== 0;
    const displayedSize = magnified ? size * 2 : size;
    const sprites = [];
    let lastSpriteProcessed = 31;   // "usually 31"; a D0h terminator lowers it

    for (let index = 0; index < 32; index++) {
      const address = (attributeBase + index * 4) & 0x3FFF;
      const rawY = this.vram[address];

      if (rawY === 0xD0) { lastSpriteProcessed = index; break; }

      const rawX = this.vram[(address + 1) & 0x3FFF];
      const rawPattern = this.vram[(address + 2) & 0x3FFF];
      const colorByte = this.vram[(address + 3) & 0x3FFF];

      let y = rawY + 1;
      if (y >= 0xE1) y -= 0x100;

      const earlyClock = (colorByte & 0x80) !== 0;
      const pattern = size === 16 ? rawPattern & 0xFC : rawPattern;

      sprites.push({
        index,
        address,
        rawY,
        rawX,
        rawPattern,
        colorByte,
        x: rawX - (earlyClock ? 32 : 0),
        y,
        pattern,
        patternAddress: (patternBase + pattern * 8) & 0x3FFF,
        color: colorByte & 0x0F,
        earlyClock,
        size,
        magnified,
        displayedSize
      });
    }

    this.sprites = sprites;
    this.lastSpriteProcessed = lastSpriteProcessed;
    return sprites;
  }

  get mode() {
    if (this.registers[0] & 0x02) return 'GRAPHICS_II';
    const bits = (this.registers[1] >>> 3) & 3;
    if (bits === 1) return 'MULTICOLOR';
    if (bits === 2) return 'TEXT';
    return 'GRAPHICS_I';
  }

  beginVBlank() {
    this.status |= 0x80;
  }

  get interruptEnabled() {
    return (this.registers[1] & 0x20) !== 0;
  }

  renderFrame() {
    this.parseSprites();

    const bg = this.registers[7] & 0x0F;
    this.framebuffer.fill(TMS9918.PALETTE[bg]);

    if ((this.registers[1] & 0x40) === 0) {
      return this.framebuffer;
    }

    switch (this.mode) {
      case 'GRAPHICS_II': this.#renderGraphicsII(); break;
      case 'MULTICOLOR': this.#renderMulticolor(); break;
      case 'TEXT': this.#renderText(); break;
      default: this.#renderGraphicsI(); break;
    }

    // The TMS9918A does not display sprites in Text mode. In the bitmap and
    // multicolor modes, sprites are composited after the background. Lower
    // SAT numbers have priority, so draw from 31 down to 0.
    if (this.mode !== 'TEXT') this.#renderSprites();

    return this.framebuffer;
  }

  #nameTableAddress() { return (this.registers[2] & 0x0F) << 10; }
  #spriteAttributeTableAddress() { return (this.registers[5] & 0x7F) << 7; }
  #spritePatternTableAddress() { return (this.registers[6] & 0x07) << 11; }
  #colorTableAddress() {
    const mask = this.mode === 'GRAPHICS_II' ? 0x80 : 0xFF;
    return (this.registers[3] & mask) << 6;
  }
  #patternTableAddress() {
    const mask = this.mode === 'GRAPHICS_II' ? 0x04 : 0x07;
    return (this.registers[4] & mask) << 11;
  }
  #mainBackground() { return this.registers[7] & 0x0F; }
  #mainForeground() {
    const c = this.registers[7] >>> 4;
    return c === 0 ? this.#mainBackground() : c;
  }
  #resolveColor(c) { return c === 0 ? this.#mainBackground() : c; }

  #putPixel(x, y, colorIndex) {
    if (x < 0 || x >= 256 || y < 0 || y >= 192) return;
    this.framebuffer[y * 256 + x] = TMS9918.PALETTE[this.#resolveColor(colorIndex)];
  }


  /*
   * Phase 4.3: scanline sprite renderer with fifth-sprite handling.
   *
   * The TMS9918A evaluates sprites in SAT order independently for every
   * active scanline. Only the first four sprites intersecting that line are
   * displayed. If another sprite intersects the same line, status bit 6 is
   * latched and bits 0..4 receive that fifth sprite's SAT index.
   *
   * A colour-zero sprite is transparent, but still participates in sprite
   * evaluation and therefore counts toward the four-sprite limit.
   */
  #renderSprites() {
    for (let scanline = 0; scanline < TMS9918.HEIGHT; scanline++) {
      const visible = [];

      // Sprite evaluation is always performed in ascending SAT order.
      for (const sprite of this.sprites) {
        if (scanline < sprite.y ||
            scanline >= sprite.y + sprite.displayedSize) {
          continue;
        }

        if (visible.length === 4) {
          // The status flag is cleared only by readStatus(). Keep the first
          // fifth-sprite result latched until software reads the status port.
          if ((this.status & 0x40) === 0) {
            this.status = (this.status & 0xA0) | 0x40 | (sprite.index & 0x1F);
          }
          break;
        }

        visible.push(sprite);
      }

      // Collision is based on overlapping pattern bits, not on the sprite
      // colour. A colour-zero sprite is invisible but can still collide.
      this.#detectSpriteCollisionScanline(visible, scanline);

      // Lower SAT numbers have priority. Draw the selected four back-to-front
      // so sprite 0 remains visually in front where opaque pixels overlap.
      for (let i = visible.length - 1; i >= 0; i--) {
        this.#renderSpriteScanline(visible[i], scanline);
      }
    }

    // With no fifth-sprite condition, status bits 0-4 report the last sprite
    // processed (TMS9918A data sheet). Only meaningful while 5S (bit 6) is 0,
    // and it must not disturb the latched F (bit 7) or coincidence (bit 5) bits.
    if ((this.status & 0x40) === 0) {
      this.status = (this.status & 0xE0) | (this.lastSpriteProcessed & 0x1F);
    }
  }

  /*
   * Shared walker over the opaque (set) pattern pixels of one sprite on one
   * scanline. It yields each covered screen X (already expanded for magnify),
   * so the renderer and the coincidence detector cannot drift apart. Both
   * 8x8 and 16x16 (quadrant layout N, N+1 | N+2, N+3) are handled here.
   */
  #forEachSpriteRowPixel(sprite, scanline, emit) {
    const scale = sprite.magnified ? 2 : 1;
    const sourceSize = sprite.size;
    const sourceY = Math.floor((scanline - sprite.y) / scale);
    const tileY = sourceY >>> 3;
    const row = sourceY & 7;

    for (let sourceX = 0; sourceX < sourceSize; sourceX++) {
      const tileX = sourceX >>> 3;
      const bit = 0x80 >>> (sourceX & 7);
      const patternOffset = sourceSize === 16 ? (tileX * 2 + tileY) * 8 : 0;
      const patternByte = this.vram[
        (sprite.patternAddress + patternOffset + row) & 0x3FFF
      ];

      if ((patternByte & bit) === 0) continue;

      const x = sprite.x + sourceX * scale;
      for (let dx = 0; dx < scale; dx++) emit(x + dx);
    }
  }

  /*
   * Phase 4.4: sprite coincidence detection.
   *
   * The TMS9918A sets status bit 5 when foreground pattern pixels from two
   * active sprites occupy the same pixel position. Sprite colour does not
   * participate in the test, so transparent colour 0 still collides. The
   * flag remains latched until readStatus() clears the status register.
   *
   * Detection is performed on the same four sprites selected by the
   * per-scanline sprite evaluator. Fifth and subsequent sprites are inactive
   * for that scanline and therefore do not take part in coincidence testing.
   */
  #detectSpriteCollisionScanline(sprites, scanline) {
    if ((this.status & 0x20) !== 0 || sprites.length < 2) return;

    const occupied = new Set();

    for (const sprite of sprites) {
      let collided = false;
      this.#forEachSpriteRowPixel(sprite, scanline, (pixelX) => {
        if (occupied.has(pixelX)) collided = true;
        else occupied.add(pixelX);
      });
      if (collided) {
        this.status |= 0x20;
        return;
      }
    }
  }

  #renderSpriteScanline(sprite, scanline) {
    if (sprite.color === 0) return;
    this.#forEachSpriteRowPixel(sprite, scanline, (x) => {
      this.#putSpritePixel(x, scanline, sprite.color);
    });
  }

  #putSpritePixel(x, y, colorIndex) {
    if (x < 0 || x >= 256 || y < 0 || y >= 192) return;
    this.framebuffer[y * 256 + x] = TMS9918.PALETTE[colorIndex & 0x0F];
  }

  #renderGraphicsI() {
    const nameBase = this.#nameTableAddress();
    const patternBase = this.#patternTableAddress();
    const colorBase = this.#colorTableAddress();

    for (let row = 0; row < 24; row++) {
      for (let col = 0; col < 32; col++) {
        const chr = this.vram[(nameBase + row * 32 + col) & 0x3FFF];
        const colors = this.vram[(colorBase + (chr >>> 3)) & 0x3FFF];
        const fg = colors >>> 4;
        const bg = colors & 0x0F;
        for (let py = 0; py < 8; py++) {
          const patt = this.vram[(patternBase + chr * 8 + py) & 0x3FFF];
          for (let px = 0; px < 8; px++) {
            this.#putPixel(col * 8 + px, row * 8 + py, patt & (0x80 >>> px) ? fg : bg);
          }
        }
      }
    }
  }

  #renderGraphicsII() {
    const nameBase = this.#nameTableAddress();
    const patternBase = this.#patternTableAddress();
    const colorBase = this.#colorTableAddress();

    for (let row = 0; row < 24; row++) {
      const sectionOffset = (row >>> 3) * 0x800;
      for (let col = 0; col < 32; col++) {
        const chr = this.vram[(nameBase + row * 32 + col) & 0x3FFF];
        for (let py = 0; py < 8; py++) {
          const offs = sectionOffset + chr * 8 + py;
          const patt = this.vram[(patternBase + offs) & 0x3FFF];
          const colors = this.vram[(colorBase + offs) & 0x3FFF];
          const fg = colors >>> 4;
          const bg = colors & 0x0F;
          for (let px = 0; px < 8; px++) {
            this.#putPixel(col * 8 + px, row * 8 + py, patt & (0x80 >>> px) ? fg : bg);
          }
        }
      }
    }
  }

  #renderText() {
    const nameBase = this.#nameTableAddress();
    const patternBase = this.#patternTableAddress();
    const fg = this.#mainForeground();
    const bg = this.#mainBackground();

    for (let row = 0; row < 24; row++) {
      for (let col = 0; col < 40; col++) {
        const chr = this.vram[(nameBase + row * 40 + col) & 0x3FFF];
        for (let py = 0; py < 8; py++) {
          const patt = this.vram[(patternBase + chr * 8 + py) & 0x3FFF];
          for (let px = 0; px < 6; px++) {
            this.#putPixel(8 + col * 6 + px, row * 8 + py, patt & (0x80 >>> px) ? fg : bg);
          }
        }
      }
    }
  }

  #renderMulticolor() {
    const nameBase = this.#nameTableAddress();
    const patternBase = this.#patternTableAddress();

    for (let row = 0; row < 24; row++) {
      for (let col = 0; col < 32; col++) {
        const chr = this.vram[(nameBase + row * 32 + col) & 0x3FFF];
        for (let blockY = 0; blockY < 2; blockY++) {
          // Multicolor selects the pattern byte by the character row (mod 4)
          // and the vertical half: byte = (row & 3) * 2 + half.
          const colors = this.vram[(patternBase + chr * 8 + (row & 3) * 2 + blockY) & 0x3FFF];
          const left = colors >>> 4;
          const right = colors & 0x0F;
          for (let py = 0; py < 4; py++) {
            for (let px = 0; px < 4; px++) this.#putPixel(col * 8 + px, row * 8 + blockY * 4 + py, left);
            for (let px = 4; px < 8; px++) this.#putPixel(col * 8 + px, row * 8 + blockY * 4 + py, right);
          }
        }
      }
    }
  }
}

window.TMS9918 = TMS9918;
