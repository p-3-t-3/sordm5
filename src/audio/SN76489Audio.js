'use strict';

/**
 * Web Audio output for SN76489 phase 3.0.3c.
 * Generates and mixes tone channels A, B, C and the programmable noise channel.
 */
class SN76489Audio {
  // Zisk jednoho kanálu PSG — MUSÍ být stejný jako zisk Melodiku (SN76489)
  // ve webulátoru Ondra SPO 186 (ondra.js, MELODIK_CHANNEL_GAIN), aby obě
  // emulace hrály stejně hlasitě. 0.25: tři tóny naplno = 0.75, bez ořezu.
  static CHANNEL_GAIN = 0.25;

  constructor(psg) {
    this.psg = psg;
    this.context = null;
    this.processor = null;
    this.gainNode = null;
    this.enabled = false;
  }

  async start() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error('Tento prohlížeč nepodporuje Web Audio API.');

    if (!this.context) {
      this.context = new AudioContextClass({ latencyHint: 'interactive' });
      // Prohlížeč může kontext na pozadí uspat nebo přerušit (Safari při
      // přepnutí aplikace) — jakmile má zvuk hrát, zkusíme ho probudit.
      this.context.onstatechange = () => this.ensureRunning();

      // ScriptProcessorNode remains intentional for the incremental PSG bring-up.
      // It keeps the emulator self-contained and gives deterministic PCM buffers.
      this.processor = this.context.createScriptProcessor(1024, 0, 1);
      this.gainNode = this.context.createGain();
      this.gainNode.gain.value = 1;

      this.processor.onaudioprocess = event => {
        const output = event.outputBuffer.getChannelData(0);
        if (!this.enabled) {
          output.fill(0);
          return;
        }
        this.psg.renderChannels(output, event.outputBuffer.sampleRate, SN76489Audio.CHANNEL_GAIN);
      };

      this.processor.connect(this.gainNode);
      this.gainNode.connect(this.context.destination);
    }

    // Povolit hned: probuzení mimo gesto může viset až do dalšího kliknutí,
    // a pozdější stop() tak zůstane platný (nepřepíše ho dokončený resume).
    this.enabled = true;
    if (this.context.state !== 'running') await this.context.resume();
  }

  // Bezpečné volat z jakéhokoli gesta: probudí kontext, který prohlížeč uspal.
  ensureRunning() {
    const context = this.context;
    if (!this.enabled || !context || context.state === 'running' || context.state === 'closed') return;
    context.resume().catch(() => { /* Zkusí se znovu při dalším gestu nebo změně stavu. */ });
  }

  stop() {
    this.enabled = false;
  }

  reset() {
    this.enabled = false;
  }

  getState() {
    return {
      available: Boolean(window.AudioContext || window.webkitAudioContext),
      created: Boolean(this.context),
      contextState: this.context ? this.context.state : 'not-created',
      enabled: this.enabled,
      sampleRate: this.context ? this.context.sampleRate : null,
      activeToneChannels: 3,
      activeNoiseChannels: 1
    };
  }
}

window.SN76489Audio = SN76489Audio;
