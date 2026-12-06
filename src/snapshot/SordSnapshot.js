'use strict';

/*
 * Snapshoty SORD m5 ve formátu ESNAP 1.0 (viz ESNAP_FORMAT.md).
 *
 * Kontejner ESnap.js je sdílený s webulátorem Ondra SPO 186. Bloky SYS, META,
 * TIME, CPU, PSG a EXEC mají stejné kódování jako u Ondry; SORD přidává VDP,
 * CTC a nepovinnou cartridge (CART).
 *
 * Postup načtení je dvoufázový: parse() soubor celý ověří a dekóduje bez
 * jediné změny stroje, teprve apply() stav zapíše. Poškozený snapshot tak
 * běžící stroj nikdy nerozbije napůl.
 */
(function(root) {
  const MACHINE_ID = 'sord-m5';
  const VARIANT = 'default';
  const SCHEMA = 1;
  const CPU_ARCH = 'Z80 ';
  const CPU_STATE_VERSION = 1;

  const MONITOR_SIZE = 0x2000;
  const RAM_BASE = 0x2000;                // RAM blok = obraz $2000–$FFFF
  const RAM_SIZE = 0x10000 - RAM_BASE;
  const VDP_SIZE = 0x4000 + 16;
  const CTC_CHANNEL_SIZE = 24;
  const CTC_SIZE = 4 + 4 * CTC_CHANNEL_SIZE;
  const PSG_SIZE = 48;

  function esnap() {
    const api = root.ESnap;
    if (!api) throw new Error('Kontejner ESNAP není dostupný.');
    return api;
  }

  // --------------------------------------------------------------------------
  //  SYS — identita stroje bez potřeby JSON parseru
  // --------------------------------------------------------------------------

  function encodeSystemIdentity(machineId, variant) {
    const id = new TextEncoder().encode(machineId);
    const model = new TextEncoder().encode(variant);
    const bytes = new Uint8Array(4 + id.length + model.length);
    const view = new DataView(bytes.buffer);
    view.setUint16(0, id.length, true);
    view.setUint16(2, model.length, true);
    bytes.set(id, 4);
    bytes.set(model, 4 + id.length);
    return bytes;
  }

  function decodeSystemIdentity(bytes) {
    if (bytes.length < 4) throw new Error('Blok SYS má neplatnou délku.');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const idLength = view.getUint16(0, true);
    const variantLength = view.getUint16(2, true);
    if (!idLength || 4 + idLength + variantLength !== bytes.length) throw new Error('Blok SYS je poškozený.');
    return {
      machineId: new TextDecoder().decode(bytes.subarray(4, 4 + idLength)),
      variant: new TextDecoder().decode(bytes.subarray(4 + idLength))
    };
  }

  // --------------------------------------------------------------------------
  //  CPU — Z80, 40 bajtů, shodné s Ondrou
  // --------------------------------------------------------------------------

  function flagsToByte(flags) {
    return ((flags.S & 1) << 7) | ((flags.Z & 1) << 6) | ((flags.Y & 1) << 5) |
           ((flags.H & 1) << 4) | ((flags.X & 1) << 3) | ((flags.P & 1) << 2) |
           ((flags.N & 1) << 1) | (flags.C & 1);
  }

  function byteToFlags(value) {
    return {
      S: (value >> 7) & 1, Z: (value >> 6) & 1, Y: (value >> 5) & 1,
      H: (value >> 4) & 1, X: (value >> 3) & 1, P: (value >> 2) & 1,
      N: (value >> 1) & 1, C: value & 1
    };
  }

  function validateCpuState(state) {
    if (!state || typeof state !== 'object') throw new Error('Ve snapshotu chybí stav CPU.');
    const byteFields = ['a','b','c','d','e','h','l','a_prime','b_prime','c_prime','d_prime','e_prime','h_prime','l_prime','i','r'];
    const wordFields = ['ix','iy','sp','pc'];
    const integerIn = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;
    if (!byteFields.every(name => integerIn(state[name], 0xFF)) ||
        !wordFields.every(name => integerIn(state[name], 0xFFFF))) {
      throw new Error('Snapshot obsahuje neplatné registry CPU.');
    }
    for (const name of ['flags', 'flags_prime']) {
      const flags = state[name];
      if (!flags || !['S','Z','Y','H','X','P','N','C'].every(flag => integerIn(flags[flag], 1))) {
        throw new Error('Snapshot obsahuje neplatné příznaky CPU.');
      }
    }
    if (!integerIn(state.imode, 2) || !integerIn(state.iff1, 1) || !integerIn(state.iff2, 1) ||
        typeof state.halted !== 'boolean' || typeof state.do_delayed_di !== 'boolean' ||
        typeof state.do_delayed_ei !== 'boolean' || !Number.isInteger(state.cycle_counter) ||
        state.cycle_counter < 0 || state.cycle_counter > 0xFFFFFFFF) {
      throw new Error('Snapshot obsahuje neplatný řídicí stav CPU.');
    }
  }

  function encodeCpuState(state) {
    validateCpuState(state);
    const bytes = new Uint8Array(40);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < 4; i++) bytes[i] = CPU_ARCH.charCodeAt(i);
    view.setUint16(4, CPU_STATE_VERSION, true);
    view.setUint16(6, 0, true);
    bytes.set([
      state.a, flagsToByte(state.flags), state.b, state.c, state.d, state.e, state.h, state.l,
      state.a_prime, flagsToByte(state.flags_prime), state.b_prime, state.c_prime,
      state.d_prime, state.e_prime, state.h_prime, state.l_prime
    ], 8);
    view.setUint16(24, state.ix, true);
    view.setUint16(26, state.iy, true);
    view.setUint16(28, state.sp, true);
    view.setUint16(30, state.pc, true);
    bytes[32] = state.i;
    bytes[33] = state.r;
    bytes[34] = state.imode;
    bytes[35] = (state.iff1 & 1) | ((state.iff2 & 1) << 1) |
      (+state.halted << 2) | (+state.do_delayed_di << 3) | (+state.do_delayed_ei << 4);
    view.setUint32(36, state.cycle_counter, true);
    return bytes;
  }

  function decodeCpuState(bytes) {
    if (bytes.length !== 40) throw new Error('Blok CPU má neplatnou délku.');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const architecture = String.fromCharCode(...bytes.subarray(0, 4));
    if (architecture !== CPU_ARCH) {
      throw new Error(`Snapshot používá nepodporovaný procesor ${architecture.trim() || 'neznámý'}.`);
    }
    if (view.getUint16(4, true) !== CPU_STATE_VERSION || view.getUint16(6, true) !== 0) {
      throw new Error('Nepodporované schéma stavu Z80.');
    }
    const control = bytes[35];
    const state = {
      a: bytes[8], flags: byteToFlags(bytes[9]), b: bytes[10], c: bytes[11],
      d: bytes[12], e: bytes[13], h: bytes[14], l: bytes[15],
      a_prime: bytes[16], flags_prime: byteToFlags(bytes[17]),
      b_prime: bytes[18], c_prime: bytes[19], d_prime: bytes[20], e_prime: bytes[21],
      h_prime: bytes[22], l_prime: bytes[23],
      ix: view.getUint16(24, true), iy: view.getUint16(26, true),
      sp: view.getUint16(28, true), pc: view.getUint16(30, true),
      i: bytes[32], r: bytes[33], imode: bytes[34],
      iff1: control & 1, iff2: (control >> 1) & 1,
      halted: !!(control & 0x04), do_delayed_di: !!(control & 0x08),
      do_delayed_ei: !!(control & 0x10), cycle_counter: view.getUint32(36, true)
    };
    validateCpuState(state);
    return state;
  }

  // --------------------------------------------------------------------------
  //  TIME — u64 T-states, u64 snímky
  // --------------------------------------------------------------------------

  function encodeTimeState(machine) {
    const { totalCycles, totalFrames } = machine;
    if (!Number.isSafeInteger(totalCycles) || totalCycles < 0 ||
        !Number.isSafeInteger(totalFrames) || totalFrames < 0) {
      throw new Error('Časová osa emulátoru je mimo rozsah ESNAP.');
    }
    const bytes = new Uint8Array(16);
    const view = new DataView(bytes.buffer);
    view.setBigUint64(0, BigInt(totalCycles), true);
    view.setBigUint64(8, BigInt(totalFrames), true);
    return bytes;
  }

  function decodeTimeState(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const cycles = view.getBigUint64(0, true);
    const frames = view.getBigUint64(8, true);
    if (cycles > BigInt(Number.MAX_SAFE_INTEGER) || frames > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('Časová osa ESNAP je příliš dlouhá pro tuto implementaci.');
    }
    return { totalCycles: Number(cycles), totalFrames: Number(frames) };
  }

  // --------------------------------------------------------------------------
  //  VDP — TMS9918A: 16 kB VRAM + registry + stav portů
  // --------------------------------------------------------------------------

  function encodeVdpState(vdp) {
    const bytes = new Uint8Array(VDP_SIZE);
    const view = new DataView(bytes.buffer);
    bytes.set(vdp.vram, 0);
    bytes.set(vdp.registers, 0x4000);
    bytes[0x4008] = vdp.status & 0xFF;
    bytes[0x4009] = vdp.controlLatch & 1;
    bytes[0x400A] = vdp.controlFirstByte & 0xFF;
    bytes[0x400B] = vdp.readAhead & 0xFF;
    view.setUint16(0x400C, vdp.address & 0x3FFF, true);
    return bytes;
  }

  function decodeVdpState(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      vram: bytes.slice(0, 0x4000),
      registers: bytes.slice(0x4000, 0x4008),
      status: bytes[0x4008],
      controlLatch: bytes[0x4009] & 1,
      controlFirstByte: bytes[0x400A],
      readAhead: bytes[0x400B],
      address: view.getUint16(0x400C, true) & 0x3FFF
    };
  }

  // --------------------------------------------------------------------------
  //  CTC — Z80 CTC: vektor + 4 kanály po 24 bajtech
  // --------------------------------------------------------------------------

  const CTC_FLAGS = [
    'interruptEnabled', 'counterMode', null /* prescaler 256 */, 'risingEdge',
    'externalTrigger', 'waitingForConstant', 'running', 'interruptPending',
    'interruptUnderService'
  ];

  function encodeCtcState(ctc) {
    const bytes = new Uint8Array(CTC_SIZE);
    const view = new DataView(bytes.buffer);
    bytes[0] = ctc.vectorBase & 0xF8;
    ctc.channels.forEach((ch, i) => {
      const o = 4 + i * CTC_CHANNEL_SIZE;
      let flags = 0;
      CTC_FLAGS.forEach((name, bit) => {
        const on = name ? ch[name] : ch.prescaler === 256;
        if (on) flags |= 1 << bit;
      });
      view.setUint16(o, flags, true);
      view.setUint16(o + 2, ch.timeConstant & 0x1FF, true);
      view.setUint32(o + 4, ch.periodCycles >>> 0, true);
      view.setInt32(o + 8, Math.round(ch.remainingCycles), true);
      view.setUint32(o + 12, ch.interruptGeneratedCount >>> 0, true);
      view.setUint32(o + 16, ch.interruptAcceptedCount >>> 0, true);
    });
    return bytes;
  }

  function decodeCtcState(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const channels = [0, 1, 2, 3].map(i => {
      const o = 4 + i * CTC_CHANNEL_SIZE;
      const flags = view.getUint16(o, true);
      const ch = {};
      CTC_FLAGS.forEach((name, bit) => { if (name) ch[name] = !!(flags & (1 << bit)); });
      ch.prescaler = flags & 0x04 ? 256 : 16;
      ch.timeConstant = view.getUint16(o + 2, true);
      ch.periodCycles = view.getUint32(o + 4, true);
      ch.remainingCycles = view.getInt32(o + 8, true);
      ch.interruptGeneratedCount = view.getUint32(o + 12, true);
      ch.interruptAcceptedCount = view.getUint32(o + 16, true);
      if (ch.timeConstant > 256 || ch.periodCycles > 256 * 256) {
        throw new Error('Blok CTC obsahuje neplatné hodnoty.');
      }
      return ch;
    });
    return { vectorBase: bytes[0] & 0xF8, channels };
  }

  function applyCtcState(ctc, state) {
    ctc.reset();
    ctc.vectorBase = state.vectorBase;
    state.channels.forEach((saved, i) => {
      const ch = ctc.channels[i];
      Object.assign(ch, saved);
      if (ch.interruptPending) ctc.pendingCount++;
      if (ch.interruptUnderService) ctc.underServiceCount++;
    });
  }

  // --------------------------------------------------------------------------
  //  PSG — SN76489, 48 bajtů, shodné s Ondrou
  // --------------------------------------------------------------------------

  const PHASE_SCALE = 0x100000000;
  function phaseToU32(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Neplatná fáze SN76489.');
    const normalized = ((value % 1) + 1) % 1;
    return Math.floor(normalized * PHASE_SCALE) >>> 0;
  }

  function encodePsgState(state) {
    if (!state || !Array.isArray(state.registers) || state.registers.length !== 8 ||
        !Array.isArray(state.tonePhases) || state.tonePhases.length !== 3 ||
        !Number.isFinite(state.noisePhase) || !Number.isInteger(state.noiseShiftRegister)) {
      throw new Error('SN76489 neposkytl úplný stav pro ESNAP.');
    }
    const bytes = new Uint8Array(PSG_SIZE);
    const view = new DataView(bytes.buffer);
    state.registers.forEach((value, i) => view.setUint16(i * 2, value & 0x03FF, true));
    bytes[16] = state.latchedRegister & 0x07;
    state.tonePhases.forEach((value, i) => view.setUint32(20 + i * 4, phaseToU32(value), true));
    view.setUint32(32, phaseToU32(state.noisePhase), true);
    view.setUint32(36, state.noiseShiftRegister >>> 0, true);
    view.setUint32(40, Number.isInteger(state.writeCount) ? state.writeCount >>> 0 : 0, true);
    view.setUint16(44, state.lastWrite === null ? 0xFFFF : (state.lastWrite & 0xFF), true);
    return bytes;
  }

  function decodePsgState(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const lastWrite = view.getUint16(44, true);
    return {
      registers: Array.from({ length: 8 }, (_, i) => view.getUint16(i * 2, true)),
      latchedRegister: bytes[16] & 0x07,
      tonePhases: Array.from({ length: 3 }, (_, i) => view.getUint32(20 + i * 4, true) / PHASE_SCALE),
      noisePhase: view.getUint32(32, true) / PHASE_SCALE,
      noiseShiftRegister: view.getUint32(36, true),
      writeCount: view.getUint32(40, true),
      lastWrite: lastWrite === 0xFFFF ? null : (lastWrite & 0xFF)
    };
  }

  // --------------------------------------------------------------------------
  //  CART — u16 délka jména, jméno UTF-8, obsah ROM tak, jak byl vložen
  // --------------------------------------------------------------------------

  function encodeCartridge(bytes, name) {
    const label = new TextEncoder().encode(name || '');
    const out = new Uint8Array(2 + label.length + bytes.length);
    new DataView(out.buffer).setUint16(0, label.length, true);
    out.set(label, 2);
    out.set(bytes, 2 + label.length);
    return out;
  }

  function decodeCartridge(bytes) {
    if (bytes.length < 2) throw new Error('Blok CART je poškozený.');
    const nameLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(0, true);
    if (2 + nameLength > bytes.length) throw new Error('Blok CART je poškozený.');
    const rom = bytes.slice(2 + nameLength);
    if (!rom.length) throw new Error('Cartridge ve snapshotu je prázdná.');
    if (RAM_BASE + root.SordMemory.alignRomSize(rom.length) > 0x10000) {
      throw new Error('Cartridge ve snapshotu je příliš velká.');
    }
    return { name: new TextDecoder().decode(bytes.subarray(2, 2 + nameLength)), rom };
  }

  // --------------------------------------------------------------------------
  //  Uložení
  // --------------------------------------------------------------------------

  function create(machine, options = {}) {
    const ES = esnap();
    if (!machine.cpu) throw new Error('Emulátor ještě není spuštěný.');
    const REQUIRED = ES.ChunkFlags.REQUIRED;
    const MEDIA = ES.ChunkFlags.MEDIA;
    const mem = machine.memory;
    const opts = { schema: SCHEMA };

    const meta = {
      format: 'ESNAP',
      machineId: MACHINE_ID,
      machineName: 'SORD m5',
      variant: VARIANT,
      createdAt: new Date().toISOString(),
      emulator: { id: 'sord-m5-web', snapshotSchema: SCHEMA }
    };
    if (mem.cartridgeSize) meta.cartridge = options.cartridgeName || mem.cartridgeSource;

    const chunks = [
      ES.rawChunk('SYS ', encodeSystemIdentity(MACHINE_ID, VARIANT), { ...opts, flags: REQUIRED }),
      ES.jsonChunk('META', meta, opts),
      ES.rawChunk('TIME', encodeTimeState(machine), { ...opts, flags: REQUIRED }),
      ES.rawChunk('CPU ', encodeCpuState(machine.cpu.getState()), { ...opts, flags: REQUIRED }),
      ES.rawChunk('RAM ', mem.data.slice(RAM_BASE, 0x10000), { ...opts, flags: REQUIRED }),
      ES.rawChunk('ROM ', mem.data.slice(0, MONITOR_SIZE), { ...opts, flags: REQUIRED | MEDIA }),
      ES.rawChunk('VDP ', encodeVdpState(machine.vdp), { ...opts, flags: REQUIRED }),
      ES.rawChunk('CTC ', encodeCtcState(machine.ctc), { ...opts, flags: REQUIRED }),
      ES.rawChunk('PSG ', encodePsgState(machine.psg.getState()), { ...opts, flags: REQUIRED })
    ];
    if (mem.cartridgeSize) {
      const rom = mem.data.slice(RAM_BASE, RAM_BASE + mem.cartridgeSize);
      chunks.push(ES.rawChunk('CART', encodeCartridge(rom, options.cartridgeName || mem.cartridgeSource),
        { ...opts, flags: REQUIRED | MEDIA }));
    }
    chunks.push(ES.rawChunk('EXEC', new Uint8Array([options.paused ? 1 : 0]), opts));
    return ES.encode(chunks);
  }

  // --------------------------------------------------------------------------
  //  Načtení — parse() bez vedlejších účinků, apply() zapíše stav
  // --------------------------------------------------------------------------

  const SUPPORTED = new Set(['SYS /0', 'META/0', 'TIME/0', 'CPU /0', 'RAM /0', 'ROM /0',
    'VDP /0', 'CTC /0', 'PSG /0', 'CART/0', 'EXEC/0']);

  function parse(buffer) {
    const ES = esnap();
    const snapshot = ES.decode(buffer);
    const unknownRequired = snapshot.chunks.find(chunk =>
      !SUPPORTED.has(`${chunk.type}/${chunk.instance}`) && (chunk.flags & ES.ChunkFlags.REQUIRED));
    if (unknownRequired) throw new Error(`Snapshot vyžaduje neznámý blok ${unknownRequired.type}.`);

    const chunk = (type, length = null, required = true, encoding = ES.Encoding.RAW) => {
      const found = ES.findChunk(snapshot, type, 0, required);
      if (!found) return null;
      if (found.schema !== SCHEMA) throw new Error(`Nepodporované schéma bloku ${type}: ${found.schema}.`);
      if (found.encoding !== encoding) throw new Error(`Blok ${type} má nepodporované kódování.`);
      if (length !== null && found.data.length !== length) throw new Error(`Blok ${type} má neplatnou délku.`);
      return found;
    };

    const system = decodeSystemIdentity(chunk('SYS ').data);
    if (system.machineId !== MACHINE_ID) {
      throw new Error(`Snapshot není určen pro SORD m5 (${system.machineId || 'neznámý stroj'}).`);
    }
    const metaChunk = chunk('META', null, false, ES.Encoding.JSON);
    const meta = metaChunk ? ES.parseJsonChunk(metaChunk) : { format: 'ESNAP', ...system };
    if (!meta || meta.format !== 'ESNAP' || meta.machineId !== system.machineId) {
      throw new Error('Blok META neodpovídá identifikaci stroje v bloku SYS.');
    }

    const cartChunk = chunk('CART', null, false);
    const execChunk = chunk('EXEC', 1, false);
    return {
      meta,
      time: decodeTimeState(chunk('TIME', 16).data),
      cpu: decodeCpuState(chunk('CPU ', 40).data),
      ram: chunk('RAM ', RAM_SIZE).data,
      monitor: chunk('ROM ', MONITOR_SIZE).data,
      vdp: decodeVdpState(chunk('VDP ', VDP_SIZE).data),
      ctc: decodeCtcState(chunk('CTC ', CTC_SIZE).data),
      psg: decodePsgState(chunk('PSG ', PSG_SIZE).data),
      cartridge: cartChunk ? decodeCartridge(cartChunk.data) : null,
      paused: execChunk ? !!execChunk.data[0] : false
    };
  }

  function apply(machine, snap) {
    if (!machine.cpu) machine.attachCPU();
    const mem = machine.memory;

    // Nejdřív vše, co může ještě selhat (hodnoty už jsou ověřené parse()).
    const psg = new root.SN76489(machine.psg.clockHz);
    psg.setState(snap.psg);

    mem.loadMonitor(new Uint8Array(snap.monitor), 'ze snapshotu');
    if (snap.cartridge) mem.loadCartridge(snap.cartridge.rom, snap.cartridge.name || 'cartridge');
    else mem.ejectCartridge();
    mem.overlayEnabled = false;
    mem.data.set(snap.ram.subarray(mem.ramStart - RAM_BASE), mem.ramStart);

    const vdp = machine.vdp;
    vdp.reset();
    vdp.vram.set(snap.vdp.vram);
    vdp.registers.set(snap.vdp.registers);
    vdp.status = snap.vdp.status;
    vdp.controlLatch = snap.vdp.controlLatch;
    vdp.controlFirstByte = snap.vdp.controlFirstByte;
    vdp.readAhead = snap.vdp.readAhead;
    vdp.address = snap.vdp.address;

    applyCtcState(machine.ctc, snap.ctc);
    machine.psg.setState(snap.psg);
    machine.cpu.setState(snap.cpu);

    // Fyzicky stisknuté klávesy do snapshotu nepatří.
    machine.keyboard.reset();
    machine.joystick.reset();

    machine.totalCycles = snap.time.totalCycles;
    machine.totalFrames = snap.time.totalFrames;
    machine.interruptCount = 0;
    machine.lastInterruptChannel = null;
    machine.lastInterruptVector = null;
  }

  root.SordSnapshot = Object.freeze({ MACHINE_ID, SCHEMA, create, parse, apply });
})(typeof globalThis !== 'undefined' ? globalThis : window);
