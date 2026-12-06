'use strict';

class SordMachine {
  static CPU_HZ = 3_579_545;
  static FPS = 50;
  static CTC_FIRST_PORT = 0x00;
  static CTC_LAST_PORT = 0x03;
  static VDP_DATA_PORT = 0x10;
  static VDP_CONTROL_PORT = 0x11;
  static PSG_FIRST_PORT = 0x20;
  static PSG_LAST_PORT = 0x2F;
  static KBD_FIRST_PORT = 0x30;
  static KBD_LAST_PORT = 0x36;
  static JOYSTICK_PORT = 0x37;

  constructor() {
    this.memory = new SordMemory();
    this.vdp = new TMS9918();
    this.ctc = new Z80CTC();
    this.keyboard = new SordKeyboard();
    this.joystick = new SordJoystick();
    this.psg = new SN76489(SordMachine.CPU_HZ);
    this.audio = new SN76489Audio(this.psg);
    this.cpu = null;
    this.running = false;
    this.lastFrameCycles = 0;
    this.totalCycles = 0;   // hlavní časová osa (T-states) — ukládá se do snapshotu
    this.totalFrames = 0;
    this.interruptCount = 0;
    this.lastInterruptChannel = null;
    this.lastInterruptVector = null;
    this.ioReadCounts = new Uint32Array(256);
    this.keyboardReadCounts = new Uint32Array(7);
    this.joystickReadCount = 0;
    this.lastJoystickRead = null;
    this.lastKeyboardRead = null;
    this.keyboardReadTrace = [];

    this.bus = {
      mem_read: address => this.memory.read8(address),
      mem_write: (address, value) => this.memory.write8(address, value),
      io_read: port => this.ioRead(port),
      io_write: (port, value) => this.ioWrite(port, value)
    };
  }

  attachCPU() {
    if (typeof window.Z80 !== 'function') {
      throw new Error('Z80.js není načtený.');
    }
    this.cpu = new window.Z80(this.bus);
    this.cpu.reset();
  }

  reset() {
    this.vdp.reset();
    this.ctc.reset();
    this.keyboard.reset();
    this.joystick.reset();
    this.psg.reset();
    this.audio.reset();
    this.memory.resetRAM();
    this.totalCycles = 0;
    this.totalFrames = 0;
    this.interruptCount = 0;
    this.lastInterruptChannel = null;
    this.lastInterruptVector = null;
    this.ioReadCounts.fill(0);
    this.keyboardReadCounts.fill(0);
    this.joystickReadCount = 0;
    this.lastJoystickRead = null;
    this.lastKeyboardRead = null;
    this.keyboardReadTrace.length = 0;
    if (this.cpu) this.cpu.reset();
  }

  ioRead(port) {
    const fullPort = port & 0xFFFF;
    port = fullPort & 0xFF;
    if (port >= SordMachine.CTC_FIRST_PORT && port <= SordMachine.CTC_LAST_PORT) {
      return this.ctc.read(port & 3);
    }

    // SORD m.5 keyboard: ports $30-$36 are mirrored at $38-$3E
    // because address line A3 is not decoded by the keyboard hardware.
    // SORD m.5 joystick port $37 is mirrored at $3F because A3 is not decoded.
    const joystickPort = port & 0xF7;
    if (joystickPort === SordMachine.JOYSTICK_PORT) {
      const value = this.joystick.readPort();
      this.ioReadCounts[port]++;
      this.joystickReadCount++;
      let pc = null;
      if (this.cpu) pc = this.cpu.getState().pc & 0xFFFF;
      this.lastJoystickRead = { fullPort, rawPort: port, port: joystickPort, value, pc };
      return value;
    }

    const keyboardPort = port & 0xF7;
    if (keyboardPort >= SordMachine.KBD_FIRST_PORT && keyboardPort <= SordMachine.KBD_LAST_PORT) {
      const value = this.keyboard.readPort(keyboardPort);
      this.ioReadCounts[port]++;
      this.keyboardReadCounts[keyboardPort - SordMachine.KBD_FIRST_PORT]++;
      let pc = null;
      if (this.cpu) {
        const state = this.cpu.getState();
        pc = state.pc & 0xFFFF;
      }
      const entry = { fullPort, rawPort: port, port: keyboardPort, value, pc };
      this.lastKeyboardRead = entry;
      this.keyboardReadTrace.unshift(entry);
      if (this.keyboardReadTrace.length > 24) this.keyboardReadTrace.length = 24;
      return value;
    }

    switch (port) {
      case SordMachine.VDP_DATA_PORT: return this.vdp.readData();
      case SordMachine.VDP_CONTROL_PORT: return this.vdp.readStatus();
      default: return 0xFF;
    }
  }

  ioWrite(port, value) {
    port &= 0xFF;
    value &= 0xFF;

    if (port >= SordMachine.CTC_FIRST_PORT && port <= SordMachine.CTC_LAST_PORT) {
      this.ctc.write(port & 3, value);
      return;
    }

    // The SORD decodes the SN76489 across the whole $20-$2F range.
    if (port >= SordMachine.PSG_FIRST_PORT && port <= SordMachine.PSG_LAST_PORT) {
      this.psg.write(value);
      return;
    }

    switch (port) {
      case SordMachine.VDP_DATA_PORT: this.vdp.writeData(value); break;
      case SordMachine.VDP_CONTROL_PORT: this.vdp.writeControl(value); break;
    }
  }

  #serviceCtcInterrupt() {
    const pending = this.ctc.getPendingInterrupt();
    if (!pending) return;

    // DrGoldfire's CPU core exposes no accepted/rejected return value, so test
    // IFF1 before acknowledging the CTC request. A pending request remains set
    // until EI makes the CPU receptive.
    const state = this.cpu.getState();
    if (!state.iff1 || state.do_delayed_ei) return;

    this.cpu.interrupt(false, pending.vector);
    this.ctc.acknowledge(pending.channel);
    this.lastInterruptChannel = pending.channel;
    this.lastInterruptVector = pending.vector;
    this.interruptCount++;
  }

  runCpuFrame() {
    if (!this.cpu) throw new Error('CPU není připojeno.');

    const target = Math.round(SordMachine.CPU_HZ / SordMachine.FPS);
    let cycles = 0;

    while (cycles < target) {
      // Watch for RETI (ED 4D) only while a CTC interrupt is being serviced,
      // so the daisy chain learns when the ISR returns. Outside an ISR this
      // costs nothing. PC cannot change between the peek and run_instruction:
      // interrupts are only injected afterwards, in #serviceCtcInterrupt.
      let reti = false;
      if (this.ctc.anyInterruptUnderService()) {
        const pc = this.cpu.getState().pc & 0xFFFF;
        reti = this.memory.read8(pc) === 0xED &&
               this.memory.read8((pc + 1) & 0xFFFF) === 0x4D;
      }

      const instructionCycles = this.cpu.run_instruction();
      if (reti) this.ctc.returnFromInterrupt();

      cycles += instructionCycles;
      this.ctc.tick(instructionCycles);
      this.#serviceCtcInterrupt();
    }

    // Frame (VBlank) interrupt. On the SORD M5 the VDP INT line is NOT wired
    // directly to the CPU: it feeds CTC channel 3 as an external trigger
    // (MAME m5.cpp: "CK3 = VDP INT"). The monitor programs CTC3 in counter
    // mode and scans the keyboard inside the resulting IM 2 service routine.
    this.vdp.beginVBlank();
    if (this.vdp.interruptEnabled) {
      this.ctc.trigger(3);
      // Service the freshly-raised interrupt before the next frame so the
      // keyboard/cursor ISR runs every frame with minimal latency.
      this.#serviceCtcInterrupt();
    }

    this.lastFrameCycles = cycles;
    this.totalCycles += cycles;
    this.totalFrames++;
    return cycles;
  }
}

window.SordMachine = SordMachine;
