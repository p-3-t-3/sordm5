'use strict';

// app.js — webové čelo emulátoru SORD m5
// Rozhraní ve stylu rodiny PMD 85 / Ondra: vlevo obrazovka, vpravo ovládací
// sloupec (cartridge → tlačítka → obraz), pod obrazovkou celá obrazovka + stav.
// Monitor ROM je jediný (vestavěný), obraz je vždy barevný; volí se jen scanlines.

const machine = new SordMachine();

const STORAGE_CARTRIDGE = 'sord-m5.cartridge-rom.v1';
const STORAGE_CARTRIDGE_NAME = 'sord-m5.cartridge-name.v1';
const STORAGE_SCANLINES = 'sord-m5.scanlines';
const STORAGE_LEGACY_MONITOR = 'sord-m5.monitor-rom.v1';

const canvas = document.getElementById('screen');
const ctx = canvas.getContext('2d', { alpha: false });
const imageData = ctx.createImageData(256, 192);
const pixels32 = new Uint32Array(imageData.data.buffer);

const statusEl = document.getElementById('status');
const statusBox = document.getElementById('status-box');
const led = document.getElementById('led');
const debugPanel = document.getElementById('debug-panel');
const debugEl = document.getElementById('debug');
const cartName = document.getElementById('cart-name');
const cartInfo = document.getElementById('cart-info');
const cartLoad = document.getElementById('cart-load');
const cartEject = document.getElementById('cart-eject');
const pauseBtn = document.getElementById('btn-pause');
const soundBtn = document.getElementById('btn-sound');
const debugBtn = document.getElementById('btn-debug');

let running = false;     // CPU je připojené a stroj zapnutý
let paused = false;      // uživatel pozastavil emulaci
let soundOn = true;      // volba uživatele
let userGestured = false;

// ----------------------------------------------------------------------------
//  Stav, pomocné funkce
// ----------------------------------------------------------------------------

function setStatus(message, error = false) {
  statusEl.textContent = message;
  statusBox.classList.toggle('error', error);
  led.classList.toggle('on', running && !paused && !error);
}

function hex(value, digits) {
  return value.toString(16).toUpperCase().padStart(digits, '0');
}

function loadPref(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function savePref(key, value) {
  try { localStorage.setItem(key, value); } catch { /* úložiště nedostupné */ }
}
function removePref(key) {
  try { localStorage.removeItem(key); } catch { /* úložiště nedostupné */ }
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// ----------------------------------------------------------------------------
//  Zvuk — Web Audio smí začít až po první interakci uživatele
// ----------------------------------------------------------------------------

function syncAudio() {
  // Skrytá záložka: prohlížeč zastaví requestAnimationFrame, CPU stojí, ale
  // zvukový výstup by dál přehrával poslední stav PSG — tón by zůstal viset.
  if (soundOn && running && !paused && userGestured && !document.hidden) {
    machine.audio.start().catch(error => console.warn('Zvuk nelze spustit:', error));
  } else {
    machine.audio.stop();
  }
}

function wakeAudio() {
  // Uspaný kontext jde spolehlivě probudit jen v gestu — zkoušet při každém.
  if (userGestured) { machine.audio.ensureRunning(); return; }
  userGestured = true;
  syncAudio();
}
document.addEventListener('visibilitychange', () => {
  resetTiming();                           // po návratu nedohánět zameškaný čas
  syncAudio();
});
window.addEventListener('pointerdown', wakeAudio);
window.addEventListener('keydown', wakeAudio);
window.addEventListener('focus', () => machine.audio.ensureRunning());

// ----------------------------------------------------------------------------
//  Běh stroje
// ----------------------------------------------------------------------------

function powerOn(message) {
  try {
    if (!machine.cpu) machine.attachCPU();
    machine.reset();
    running = true;
    paused = false;
    resetTiming();
    updatePauseButton();
    syncAudio();
    setStatus(message);
  } catch (error) {
    running = false;
    setStatus(error.message, true);
  }
}

function updatePauseButton() {
  pauseBtn.textContent = paused ? '▶ BĚŽ' : '⏸ PAUZA';
  pauseBtn.classList.toggle('on', paused);
}

function togglePause() {
  if (!running) return;
  paused = !paused;
  resetTiming();
  updatePauseButton();
  syncAudio();
  setStatus(paused ? 'pauza' : 'běží');
}

// ----------------------------------------------------------------------------
//  Cartridge
// ----------------------------------------------------------------------------

function setCartSlot(name) {
  const filled = !!name;
  cartName.textContent = filled ? name : '— prázdno —';
  cartName.classList.toggle('set', filled);
  cartName.title = name || '';
  cartLoad.title = filled ? 'Vyměnit' : 'Vložit';
  cartEject.disabled = !filled;
  document.getElementById('overlay').classList.toggle('hidden', filled);
  if (filled) {
    const info = machine.memory.getCartridgeInfo();
    const pad = info.padding ? ` (+${info.padding} B $FF)` : '';
    cartInfo.textContent = `${info.size} B${pad} · RAM od $${hex(info.ramStart, 4)}`;
  } else {
    cartInfo.textContent = '';
  }
}

function insertCartridge(bytes, name) {
  machine.memory.loadCartridge(bytes, name);
  setCartSlot(name);
}

// Vrací true, pokud se cartridge vložila a stroj běží.
async function loadCartridgeFile(file) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    insertCartridge(bytes, file.name);
    savePref(STORAGE_CARTRIDGE, bytesToBase64(bytes));
    savePref(STORAGE_CARTRIDGE_NAME, file.name);
    powerOn(`cartridge ${file.name} · běží`);
    return true;
  } catch (error) {
    setStatus(`cartridge ${file.name}: ${error.message}`, true);
    return false;
  }
}

function ejectCartridge() {
  machine.memory.ejectCartridge();
  removePref(STORAGE_CARTRIDGE);
  removePref(STORAGE_CARTRIDGE_NAME);
  setCartSlot(null);
  powerOn('cartridge vyjmuta · běží monitor');
}

function restoreCartridge() {
  const saved = loadPref(STORAGE_CARTRIDGE);
  if (!saved) return null;
  const name = loadPref(STORAGE_CARTRIDGE_NAME) || 'vložená cartridge';
  try {
    insertCartridge(base64ToBytes(saved), name);
    return name;
  } catch (error) {
    console.warn('Uloženou cartridge nelze obnovit:', error);
    removePref(STORAGE_CARTRIDGE);
    removePref(STORAGE_CARTRIDGE_NAME);
    machine.memory.ejectCartridge();
    setCartSlot(null);
    return null;
  }
}

const cartInput = document.getElementById('cart-file');
cartLoad.addEventListener('click', () => cartInput.click());
cartInput.addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';                 // týž soubor půjde vložit znovu
  if (file) loadCartridgeFile(file);
});
cartEject.addEventListener('click', ejectCartridge);

// ----------------------------------------------------------------------------
//  Snapshoty ESNAP (formát sdílený s Ondrou, viz ESNAP_FORMAT.md)
// ----------------------------------------------------------------------------

function saveSnapshot() {
  try {
    const data = SordSnapshot.create(machine, { paused });
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const url = URL.createObjectURL(new Blob([data], { type: 'application/x-emulator-snapshot' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `sord-m5-${stamp}.esnap`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus('💾 snapshot uložen');
  } catch (error) {
    alert('Snapshot se nepodařilo uložit: ' + error.message);
  }
}

async function loadSnapshotFile(file) {
  let snap;
  try {
    // parse() soubor celý ověří, ještě než se stroje dotkne.
    snap = SordSnapshot.parse(await file.arrayBuffer());
  } catch (error) {
    alert(`Snapshot ${file.name} se nepodařilo načíst: ${error.message}`);
    return;
  }
  try {
    SordSnapshot.apply(machine, snap);
  } catch (error) {
    // Sem by se ověřený snapshot dostat neměl; stroj raději čistě restartujeme.
    alert('Snapshot se nepodařilo obnovit: ' + error.message);
    powerOn('reset po chybě snapshotu');
    return;
  }

  // Cartridge ze snapshotu je teď v šachtě — po reloadu stránky má zůstat.
  if (snap.cartridge) {
    const name = snap.cartridge.name || 'vložená cartridge';
    savePref(STORAGE_CARTRIDGE, bytesToBase64(snap.cartridge.rom));
    savePref(STORAGE_CARTRIDGE_NAME, name);
    setCartSlot(name);
  } else {
    removePref(STORAGE_CARTRIDGE);
    removePref(STORAGE_CARTRIDGE_NAME);
    setCartSlot(null);
  }

  running = true;
  paused = snap.paused;
  resetTiming();
  updatePauseButton();
  syncAudio();
  present();
  if (debugPanel.classList.contains('visible')) updateDebug();
  setStatus(`📂 snapshot ${file.name} obnoven${paused ? ' — pauza' : ''}`);
}

const snapInput = document.getElementById('snapshot-file');
document.getElementById('btn-snap-save').addEventListener('click', saveSnapshot);
document.getElementById('btn-snap-load').addEventListener('click', () => snapInput.click());
snapInput.addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) loadSnapshotFile(file);
});

// ----------------------------------------------------------------------------
//  Tlačítka
// ----------------------------------------------------------------------------

document.getElementById('btn-reset').addEventListener('click', () => powerOn('reset · běží'));
pauseBtn.addEventListener('click', togglePause);

soundBtn.addEventListener('click', () => {
  soundOn = !soundOn;
  soundBtn.textContent = soundOn ? '🔊 ZVUK' : '🔇 ZVUK';
  soundBtn.setAttribute('aria-pressed', String(soundOn));
  syncAudio();
});

debugBtn.addEventListener('click', () => {
  const visible = debugPanel.classList.toggle('visible');
  debugBtn.classList.toggle('on', visible);
  debugBtn.setAttribute('aria-pressed', String(visible));
  if (visible) updateDebug();
});

const helpDialog = document.getElementById('help-dialog');
document.getElementById('btn-help').addEventListener('click', () => helpDialog.showModal());
document.getElementById('help-close').addEventListener('click', () => helpDialog.close());

// ----------------------------------------------------------------------------
//  Klávesnice a joysticky
// ----------------------------------------------------------------------------

const capturedKeys = new Set([
  'Tab', 'Space', 'Enter', 'NumpadEnter', 'Backspace', 'Quote', 'Slash',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'
]);

function keyBlocked() {
  return helpDialog.open || !running || paused;
}

window.addEventListener('keydown', event => {
  if (keyBlocked()) return;
  const joystickHandled = machine.joystick.keyDown(event);
  const keyboardHandled = machine.keyboard.keyDown(event);
  if ((joystickHandled || keyboardHandled) && capturedKeys.has(event.code)) event.preventDefault();
});

window.addEventListener('keyup', event => {
  const joystickHandled = machine.joystick.keyUp(event);
  const keyboardHandled = machine.keyboard.keyUp(event);
  if ((joystickHandled || keyboardHandled) && capturedKeys.has(event.code)) event.preventDefault();
});

window.addEventListener('blur', () => {
  machine.keyboard.reset();
  machine.joystick.reset();
});

// ----------------------------------------------------------------------------
//  Hlavní smyčka — snímky 50 Hz podle SKUTEČNĚ uplynulého času
//  requestAnimationFrame tiká rychlostí monitoru (60/120/144 Hz); kdybychom
//  na každý rAF odběhli jeden snímek SORDu, běžel by stroj příliš rychle.
// ----------------------------------------------------------------------------

const FRAME_MS = 1000 / SordMachine.FPS;
const MAX_FRAMES_PER_TICK = 3;             // strop dohánění (proti spirále smrti)
let frameAcc = 0;
let lastTs = 0;

function resetTiming() {
  frameAcc = 0;
  lastTs = 0;
}

function present() {
  pixels32.set(machine.vdp.renderFrame());
  ctx.putImageData(imageData, 0, 0);
}

// Hláška přes obrazovku: zvuk je zapnutý, ale prohlížeč ho ještě nepustil.
// Před prvním kliknutím nebo klávesou zvuk vůbec nevznikne (politika
// prohlížečů), po přepnutí aplikace ho Safari může uspat. Nápovědu lidé
// nečtou, takže to musí být vidět přímo na obrazu.
const soundHint = document.getElementById('sound-hint');
function updateSoundHint() {
  if (!soundHint) return;
  const state = machine.audio.getState().contextState;
  const blocked = soundOn && running && !paused && !document.hidden
    && (!userGestured || (state !== 'running' && state !== 'not-created'));
  if (soundHint.hidden === blocked) soundHint.hidden = !blocked;
}
// Samotné kliknutí probudí zvuk přes wakeAudio (pointerdown); tady jen vrátit
// fokus obrazovce, ať klávesy dál míří do emulátoru. Enter na štítku = gesto.
soundHint?.addEventListener('click', () => { wakeAudio(); soundHint.blur(); });

function tick(now) {
  updateSoundHint();
  if (running && !paused) {
    if (!lastTs) lastTs = now - FRAME_MS;  // první snímek hned
    frameAcc += Math.min(now - lastTs, 100);
    lastTs = now;
    let frames = 0;
    try {
      while (frameAcc >= FRAME_MS && frames < MAX_FRAMES_PER_TICK) {
        machine.runCpuFrame();
        frameAcc -= FRAME_MS;
        frames++;
      }
      if (frames === MAX_FRAMES_PER_TICK) frameAcc = 0;   // nesplatitelný dluh zahoď
    } catch (error) {
      paused = true;
      updatePauseButton();
      syncAudio();
      setStatus(`CPU chyba: ${error.message}`, true);
    }
    if (frames) {
      present();
      if (debugPanel.classList.contains('visible')) updateDebug();
    }
  }
  requestAnimationFrame(tick);
}

// ----------------------------------------------------------------------------
//  Debug
// ----------------------------------------------------------------------------

function updateDebug() {
  const mem = machine.memory;
  const state = machine.cpu ? machine.cpu.getState() : null;
  const ctc = machine.ctc.channels;
  const psg = machine.psg.getState();
  const audio = machine.audio.getState();
  const word = address => (mem.read8(address + 1) << 8) | mem.read8(address);
  debugEl.textContent = [
    state ? `PC:$${hex(state.pc, 4)}  SP:$${hex(state.sp, 4)}  I:$${hex(state.i, 2)}  IM:${state.imode}  IFF1:${state.iff1}  IFF2:${state.iff2}  HALT:${state.halted ? 1 : 0}` : 'CPU: nepřipojeno',
    `Monitor: ${mem.monitorSource} ${mem.monitorSize} B   Cartridge: ${mem.cartridgeSize ? `${mem.cartridgeSize} B → ${mem.cartridgeMappedSize} B` : '—'}   RAM: $${hex(mem.ramStart, 4)}–$${hex(mem.ramEnd - 1, 4)}`,
    `SMEMTA:$${hex(word(0x7010), 4)}  SMEMEA:$${hex(word(0x7012), 4)}  SUMMTA:$${hex(word(0x7014), 4)}  SUMMEA:$${hex(word(0x7016), 4)}`,
    `VDP režim: ${machine.vdp.mode}  R0-R7: ${Array.from(machine.vdp.registers).map(v => hex(v, 2)).join(' ')}  sprity: ${machine.vdp.sprites.length}`,
    `Joystick $37: $${hex(machine.joystick.snapshot(), 2)}  čtení:${machine.joystickReadCount}  poslední: ${machine.joystick.lastHostEvent}`,
    `Klávesnice: ${machine.keyboard.lastHostEvent}`,
    `CTC base:$${hex(machine.ctc.vectorBase, 2)}  poslední IRQ: ${machine.lastInterruptChannel === null ? '-' : `CTC${machine.lastInterruptChannel} / $${hex(machine.lastInterruptVector, 2)}`}  celkem: ${machine.interruptCount}`,
    ...ctc.map((ch, i) => `CTC${i}: ${ch.running ? 'RUN ' : 'STOP'}  ${ch.counterMode ? 'COUNTER ' : `TIMER /${ch.prescaler}`}  TC:${ch.timeConstant || '-'}  P:${ch.interruptPending ? 1 : 0}  GEN:${ch.interruptGeneratedCount}  ACK:${ch.interruptAcceptedCount}`),
    `PSG A:${psg.toneFrequencies[0].toFixed(1)} Hz/${psg.volumes[0]}  B:${psg.toneFrequencies[1].toFixed(1)} Hz/${psg.volumes[1]}  C:${psg.toneFrequencies[2].toFixed(1)} Hz/${psg.volumes[2]}  N:${psg.noiseMode}/${psg.volumes[3]}`,
    `Audio: ${audio.enabled ? 'ON' : 'OFF'}  WebAudio:${audio.contextState}${audio.sampleRate ? `  ${audio.sampleRate} Hz` : ''}`
  ].join('\n');
}

// ----------------------------------------------------------------------------
//  Celá obrazovka a přetažení souboru na obrazovku
// ----------------------------------------------------------------------------

const stage = document.getElementById('stage');
const fsBtn = document.getElementById('fullscreen');
function toggleFullscreen() {
  if (!document.fullscreenElement) stage.requestFullscreen?.();
  else document.exitFullscreen?.();
}
fsBtn.addEventListener('click', toggleFullscreen);
canvas.addEventListener('dblclick', toggleFullscreen);
document.addEventListener('fullscreenchange', () => {
  fsBtn.textContent = document.fullscreenElement ? '⛶ Zpět z celé obrazovky' : '⛶ Celá obrazovka';
});

['dragenter', 'dragover'].forEach(ev =>
  stage.addEventListener(ev, e => { e.preventDefault(); stage.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev =>
  stage.addEventListener(ev, e => { e.preventDefault(); stage.classList.remove('drag'); }));
stage.addEventListener('drop', e => {
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  wakeAudio();
  if (file.name.toLowerCase().endsWith('.esnap')) loadSnapshotFile(file);
  else loadCartridgeFile(file);
});

// ----------------------------------------------------------------------------
//  Měřítko obrazovky a scanlines v FYZICKÝCH pixelech
//  Celé k (device px na pixel VDP), CSS velikost se dopočítá jako k / dpr,
//  takže scanlines nedělají zázněj při škálování Windows ani zoomu.
// ----------------------------------------------------------------------------

const SRC_W = 256, SRC_H = 192;          // nativní rozlišení TMS9918A
const DESK_MAX_CSS_W = 768;              // široké okno: strop šířky v CSS px
const NARROW_MQ = matchMedia('(max-width: 1140px)');

const crtEl = document.getElementById('crt');
const tube = document.getElementById('tube');
const scanCanvas = document.getElementById('scanlines');
const scanCtx = scanCanvas.getContext('2d');
let crtK = 0, crtDpr = 0;

function chooseScale(dpr) {
  const fs = document.fullscreenElement === stage;
  if (!fs && !NARROW_MQ.matches) {
    return Math.max(1, Math.floor(DESK_MAX_CSS_W * dpr / SRC_W));
  }
  let w, h;
  if (fs) {
    w = window.innerWidth;
    h = window.innerHeight;
  } else {
    const cs = getComputedStyle(crtEl);
    w = crtEl.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
      - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
    h = Infinity;
  }
  return Math.max(1, Math.floor(Math.min(w * dpr / SRC_W, h * dpr / SRC_H)));
}

function drawScanlines() {
  const H = scanCanvas.height;
  scanCtx.clearRect(0, 0, scanCanvas.width, H);
  if (crtK < 2) return;                  // pod 2 device px na řádek se linka nevejde
  const dark = Math.floor(crtK / 2);     // k=2→1, k=3→1, k=4→2 …
  scanCtx.fillStyle = 'rgba(0,0,0,.65)';
  for (let y = crtK - dark; y < H; y += crtK) scanCtx.fillRect(0, y, scanCanvas.width, dark);
}

function fitCrt() {
  const dpr = window.devicePixelRatio || 1;
  const k = chooseScale(dpr);
  tube.style.width = (SRC_W * k / dpr) + 'px';
  tube.style.height = (SRC_H * k / dpr) + 'px';
  if (k !== crtK || dpr !== crtDpr) {
    crtK = k;
    crtDpr = dpr;
    scanCanvas.height = SRC_H * k;       // šířka 1 px stačí, vodorovně se jen roztáhne
    drawScanlines();
  }
}

let crtFitPending = false;
function requestFitCrt() {
  if (crtFitPending) return;
  crtFitPending = true;
  requestAnimationFrame(() => { crtFitPending = false; fitCrt(); });
}

function watchDpr() {
  const mq = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
  mq.addEventListener('change', () => { requestFitCrt(); watchDpr(); }, { once: true });
}

window.addEventListener('resize', requestFitCrt);
document.addEventListener('fullscreenchange', requestFitCrt);
NARROW_MQ.addEventListener('change', requestFitCrt);
watchDpr();
fitCrt();

// ----------------------------------------------------------------------------
//  Obraz — scanlines zap/vyp, volba se pamatuje
// ----------------------------------------------------------------------------

const scanBtn = document.getElementById('btn-scanlines');
function applyScanlines(on) {
  crtEl.classList.toggle('no-scanlines', !on);
  scanBtn.classList.toggle('on', on);
  scanBtn.setAttribute('aria-pressed', String(on));
}
scanBtn.addEventListener('click', () => {
  const on = crtEl.classList.contains('no-scanlines');
  applyScanlines(on);
  savePref(STORAGE_SCANLINES, on ? '1' : '0');
});
applyScanlines(loadPref(STORAGE_SCANLINES) !== '0');

// ----------------------------------------------------------------------------
//  Spuštění s parametrem URL:  index.html?CART=jmeno
//    CART — obraz cartridge v adresáři carts/ (přípona .rom se doplní, pokud
//           chybí). Vloží se jako běžná cartridge a stroj se hned spustí.
//  Název parametru nerozlišuje velikost písmen (jako u Ondry).
// ----------------------------------------------------------------------------

function getUrlParam(name) {
  for (const [key, value] of new URLSearchParams(location.search)) {
    if (key.toLowerCase() === name.toLowerCase()) return value.trim();
  }
  return null;
}

// Povolit jen prosté názvy souborů — žádné cesty mimo carts/.
function isSafeFileName(name) {
  return /^[A-Za-z0-9_.\-]+$/.test(name) && !name.startsWith('.');
}

async function fetchCartridge(name) {
  if (!isSafeFileName(name)) throw new Error(`Neplatný název cartridge: ${name}`);
  const file = /\.[A-Za-z0-9]+$/.test(name) ? name : `${name}.rom`;
  const url = `carts/${file}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Nelze načíst ${url} (${response.status})`);
  return new File([await response.arrayBuffer()], file);
}

// ----------------------------------------------------------------------------
//  Start: vestavěný monitor + cartridge (z URL, nebo uložená), rovnou běží
// ----------------------------------------------------------------------------

async function startUp() {
  removePref(STORAGE_LEGACY_MONITOR);      // vlastní monitor už UI nenabízí
  machine.memory.loadMonitor(base64ToBytes(window.SORD_DEFAULT_MONITOR_ROM_BASE64), 'vestavěný');
  const restored = restoreCartridge();
  if (!restored) setCartSlot(null);

  const cartParam = getUrlParam('CART');
  if (cartParam) {
    setStatus(`načítám cartridge ${cartParam}…`);
    try {
      const file = await fetchCartridge(cartParam);
      if (await loadCartridgeFile(file)) return;
      alert(`Cartridge ${file.name} nelze vložit — ${statusEl.textContent}`);
    } catch (error) {
      alert('Chyba spuštění z parametru URL: ' + error.message);
    }
  }
  powerOn(restored ? `cartridge ${restored} · běží` : 'monitor · běží — vložte cartridge');
}

startUp().catch(error => setStatus(error.message, true));
requestAnimationFrame(tick);
