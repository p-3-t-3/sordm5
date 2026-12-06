'use strict';

/*
 * Z80 CTC for SORD M5.
 *
 * Implemented:
 * - four channels on ports $00-$03
 * - interrupt vector write (channel 0)
 * - timer mode with /16 and /256 prescalers, time constant (0 = 256)
 * - automatic or trigger-started timer mode
 * - counter mode driven by external trigger edges
 * - external trigger inputs, exposed via trigger(channel)
 * - pending IM 2 interrupt vectors
 * - full daisy-chain priority: Interrupt-Under-Service (IUS) state with
 *   RETI handshake and nesting
 *
 * Performance: the machine polls getPendingInterrupt() and
 * anyInterruptUnderService() once per instruction. Both are gated by integer
 * counters (pendingCount / underServiceCount) so the common no-interrupt path
 * is a single compare, not a channel scan. The counters are only ever mutated
 * at the handful of well-defined transition points below; a randomized
 * consistency check accompanies this file in the test suite.
 *
 * SORD M5 wiring (see MAME src/mame/sord/m5.cpp):
 *   CK0 = EXINT, CK1 = GND, CK2 = TCK, CK3 = VDP INT
 *   Daisy chain: { "ctc" }. Channel 0 highest priority, channel 3 lowest.
 *   The VDP frame interrupt feeds CTC channel 3 as an external trigger; the
 *   monitor programs channel 3 in counter mode and scans the keyboard in the
 *   resulting IM 2 service routine, which ends in RETI.
 *
 * Not modelled (irrelevant to the current machine): ZC/TO outputs (channel 2
 * baud clock for the i8251 SIO), external CK inputs, trigger edge polarity.
 */
class Z80CTCChannel {
  constructor(index, owner) {
    this.index = index;
    this.owner = owner;
    this.reset();
  }

  reset() {
    this.interruptEnabled = false;
    this.counterMode = false;
    this.prescaler = 16;
    this.risingEdge = false;
    this.externalTrigger = false;
    this.waitingForConstant = false;
    this.timeConstant = 0;
    this.periodCycles = 0;
    this.remainingCycles = 0;
    this.running = false;               // timer: counting CPU cycles; counter: armed for edges
    this.interruptPending = false;      // requested, not yet accepted
    this.interruptUnderService = false; // vector fetched, ISR running, awaiting RETI
    this.interruptGeneratedCount = 0;
    this.interruptAcceptedCount = 0;
  }

  writeControl(value) {
    value &= 0xFF;

    this.interruptEnabled = (value & 0x80) !== 0;
    this.counterMode = (value & 0x40) !== 0;
    this.prescaler = (value & 0x20) !== 0 ? 256 : 16;
    this.risingEdge = (value & 0x10) !== 0;
    this.externalTrigger = (value & 0x08) !== 0;
    this.waitingForConstant = (value & 0x04) !== 0;

    if ((value & 0x02) !== 0) {         // software reset bit
      this.running = false;
      this.remainingCycles = 0;
      this.owner._clearPending(this);       // keeps pendingCount in step
      this.owner._clearService(this);       // defensive: reprogramming drops service state
    }
  }

  writeTimeConstant(value) {
    this.timeConstant = (value & 0xFF) || 256;
    this.waitingForConstant = false;

    if (this.counterMode) {
      this.periodCycles = this.timeConstant;
      this.remainingCycles = this.timeConstant;
      this.running = true;              // armed: subsequent trigger() edges count down
      return;
    }

    this.periodCycles = this.prescaler * this.timeConstant;
    this.remainingCycles = this.periodCycles;
    this.running = !this.externalTrigger;   // starts now, or on first trigger edge
  }

  // CPU-clock advance. Timer mode only; counter mode ignores CPU cycles.
  tick(cycles) {
    if (!this.running || this.counterMode || this.periodCycles <= 0) return;

    this.remainingCycles -= cycles;
    while (this.remainingCycles <= 0) {
      this.remainingCycles += this.periodCycles;
      if (this.interruptEnabled) this.owner._raise(this);
    }
  }

  // External trigger edge on this channel's TRG input (e.g. VDP INT on CTC3).
  trigger() {
    if (this.counterMode) {
      if (this.timeConstant <= 0 || !this.running) return;   // not yet armed
      if (this.remainingCycles <= 0) this.remainingCycles = this.periodCycles;
      if (--this.remainingCycles <= 0) {
        this.remainingCycles = this.periodCycles;
        if (this.interruptEnabled) this.owner._raise(this);
      }
      return;
    }

    if (this.externalTrigger && !this.running && this.periodCycles > 0) {
      this.running = true;
      this.remainingCycles = this.periodCycles;
    }
  }
}

class Z80CTC {
  constructor() {
    this.channels = [0, 1, 2, 3].map(i => new Z80CTCChannel(i, this));
    this.reset();
  }

  reset() {
    this.vectorBase = 0;
    this.pendingCount = 0;
    this.underServiceCount = 0;
    for (const channel of this.channels) channel.reset();
  }

  // --- counter-consistent transition helpers (the ONLY mutators of the counts) ---
  _raise(channel) {
    if (!channel.interruptPending) {
      channel.interruptPending = true;
      this.pendingCount++;
    }
    channel.interruptGeneratedCount++;
  }
  _clearPending(channel) {
    if (channel.interruptPending) {
      channel.interruptPending = false;
      this.pendingCount--;
    }
  }
  _enterService(channel) {
    if (!channel.interruptUnderService) {
      channel.interruptUnderService = true;
      this.underServiceCount++;
    }
  }
  _clearService(channel) {
    if (channel.interruptUnderService) {
      channel.interruptUnderService = false;
      this.underServiceCount--;
    }
  }

  write(channelIndex, value) {
    const channel = this.channels[channelIndex & 3];
    value &= 0xFF;

    if (channel.waitingForConstant) {
      channel.writeTimeConstant(value);
      return;
    }

    if ((value & 0x01) === 0) {
      if ((channelIndex & 3) === 0) this.vectorBase = value & 0xF8;   // vector via channel 0
      return;
    }

    channel.writeControl(value);        // reset bit handled through owner helpers
  }

  read(channelIndex) {
    const channel = this.channels[channelIndex & 3];
    if (channel.periodCycles <= 0) return 0;

    if (channel.counterMode) return channel.remainingCycles & 0xFF;   // 256 reads as 0
    if (!channel.running) return 0;
    return Math.max(1, Math.ceil(channel.remainingCycles / channel.prescaler)) & 0xFF;
  }

  tick(cycles) {
    for (const channel of this.channels) channel.tick(cycles);
  }

  // External trigger edge (SORD M5: VDP INT -> channel 3).
  trigger(channelIndex) {
    this.channels[channelIndex & 3].trigger();
  }

  // Single integer compare on the per-instruction hot path.
  anyInterruptUnderService() {
    return this.underServiceCount > 0;
  }

  // Highest-priority pending interrupt the daisy chain currently allows.
  // Fast-out when nothing is pending; otherwise honour priority/nesting.
  getPendingInterrupt() {
    if (this.pendingCount === 0) return null;

    let top = 4;
    if (this.underServiceCount > 0) {
      for (let i = 0; i < 4; i++) {
        if (this.channels[i].interruptUnderService) { top = i; break; }
      }
    }
    for (let i = 0; i < top; i++) {
      if (this.channels[i].interruptPending) {
        return { channel: i, vector: (this.vectorBase & 0xF8) | ((i & 3) << 1) };
      }
    }
    return null;
  }

  // CPU accepted the interrupt and fetched the vector.
  acknowledge(channelIndex) {
    const channel = this.channels[channelIndex & 3];
    this._clearPending(channel);
    this._enterService(channel);
    channel.interruptAcceptedCount++;
  }

  // RETI executed: end the highest-priority service in progress.
  returnFromInterrupt() {
    if (this.underServiceCount === 0) return;
    for (let i = 0; i < 4; i++) {
      if (this.channels[i].interruptUnderService) { this._clearService(this.channels[i]); return; }
    }
  }
}

window.Z80CTC = Z80CTC;
