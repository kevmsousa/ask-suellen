// Captura o microfone, separa cada fala pelo silêncio e entrega como WAV para o Gemini,
// que reconhece português e inglês sozinho. Também toca a voz da Suellen.

const RATE = 16000;
const FRAME = 800; // 50 ms
const PRE_ROLL = 6; // 300 ms guardados antes de a fala começar
const END_SILENCE = 10; // 500 ms de silêncio encerram a fala
const MAX_FRAMES = 500; // 25 s
const MIN_VOICED = 4; // 200 ms; menos que isso é ruído

const WORKLET = `registerProcessor('frames', class extends AudioWorkletProcessor {
  buf = new Float32Array(${FRAME}); n = 0;
  process([input]) {
    for (const s of input[0] ?? []) {
      this.buf[this.n++] = s;
      if (this.n === ${FRAME}) { this.port.postMessage(this.buf.slice()); this.n = 0; }
    }
    return true;
  }
});`;

export interface Utterance { audio: string; mustReply: boolean }

let onUtterance: (u: Utterance) => void = () => {};
let onStart: () => boolean = () => false; // devolve true se esta fala exige resposta
let onCancelArm: () => void = () => {};
let enabled = true;
let holding = false;
let recording = false;
let mustReply = false;
let frames: Float32Array[] = [];
let preRoll: Float32Array[] = [];
let voiced = 0;
let loud = 0;
let silence = 0;
let noise = 0.005;
let player: HTMLAudioElement | null = null;
let playerUrl: string | null = null;
let speaking = false;

export const isSpeaking = () => speaking;
export const hasHoldSpeech = () => holding && voiced >= MIN_VOICED;

export async function initListener(
  stream: MediaStream,
  handlers: { utterance: typeof onUtterance; start: typeof onStart; cancelArm?: typeof onCancelArm },
) {
  onUtterance = handlers.utterance;
  onStart = handlers.start;
  onCancelArm = handlers.cancelArm ?? (() => {});
  const ctx = new AudioContext({ sampleRate: RATE });
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
  await ctx.audioWorklet.addModule(url);
  URL.revokeObjectURL(url);
  const node = new AudioWorkletNode(ctx, 'frames');
  node.port.onmessage = (e) => onFrame(e.data);
  ctx.createMediaStreamSource(stream).connect(node);
  node.connect(ctx.destination); // o processador não escreve saída, então não há eco
  await ctx.resume();
}

function onFrame(frame: Float32Array) {
  // Não ouve enquanto a Suellen fala, senão o microfone capta a voz dela.
  if (!enabled || (speaking && !holding)) return;
  const level = Math.sqrt(frame.reduce((sum, s) => sum + s * s, 0) / frame.length);
  const isVoice = level > Math.max(0.015, noise * 3);
  if (!isVoice) noise = noise * 0.95 + level * 0.05;

  if (!recording) {
    preRoll.push(frame);
    if (preRoll.length > PRE_ROLL) preRoll.shift();
    loud = isVoice ? loud + 1 : 0;
    if (loud >= 2) {
      begin();
      mustReply = onStart();
    }
    return;
  }
  frames.push(frame);
  if (isVoice) { voiced++; silence = 0; }
  else silence++;
  if (frames.length >= MAX_FRAMES || (!holding && silence >= END_SILENCE)) finish();
}

function begin() {
  recording = true;
  frames = preRoll;
  preRoll = [];
  voiced = loud;
  silence = 0;
}

function finish() {
  const done = frames;
  const ok = voiced >= MIN_VOICED;
  const must = mustReply || holding; // fala longa demais com o botão segurado
  const wasArmed = mustReply && !holding;
  reset();
  if (ok) onUtterance({ audio: toWav(done), mustReply: must });
  else if (wasArmed) onCancelArm(); // ruído curto não deve gastar o "Chamar Suellen"
  return ok;
}

function reset() {
  recording = false;
  mustReply = false;
  frames = [];
  preRoll = [];
  voiced = loud = silence = 0;
}

// Botão segurado: grava tudo até soltar, mesmo com pausas.
export function startHold() {
  stopVoice();
  holding = true;
  if (!recording) begin();
}

// Devolve true se havia fala. Num clique curto, a gravação segue normalmente.
export function endHold(wasHold: boolean): boolean {
  holding = false;
  if (!wasHold) {
    if (voiced < MIN_VOICED) reset();
    return false;
  }
  mustReply = true;
  return finish();
}

export function listen(on: boolean) {
  enabled = on;
  if (!on) { holding = false; reset(); }
}

function toWav(chunks: Float32Array[]): string {
  const samples = chunks.length * FRAME;
  const view = new DataView(new ArrayBuffer(44 + samples * 2));
  const text = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples * 2, true);
  let at = 44;
  for (const chunk of chunks) {
    for (const s of chunk) { view.setInt16(at, Math.max(-1, Math.min(1, s)) * 0x7fff, true); at += 2; }
  }
  const bytes = new Uint8Array(view.buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function stopVoice() {
  player?.pause();
  player = null;
  if (playerUrl) {
    URL.revokeObjectURL(playerUrl);
    playerUrl = null;
  }
  speechSynthesis.cancel();
  speaking = false;
}

function base64ToWavUrl(base64: string): string {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
}

function pickFemaleVoice(lang: 'en' | 'pt'): SpeechSynthesisVoice | undefined {
  const prefix = lang === 'pt' ? 'pt' : 'en';
  const voices = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(prefix));
  const femaleHint = /(francisca|maria|luciana|thalita|raquel|helena|aria|jenny|zira|samantha|victoria|karen|female|natural)/i;
  return voices.find((v) => femaleHint.test(v.name)) ?? voices[0];
}

// Toca a voz do Gemini; se ela falhar (limite de uso), usa a voz do navegador.
export function speak(audio: string | null, text: string, lang: 'en' | 'pt') {
  if (holding) return; // não interrompe quem está segurando o botão; a legenda já apareceu
  stopVoice();
  reset();
  speaking = true;
  const local = () => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === 'pt' ? 'pt-BR' : 'en-US';
    const voice = pickFemaleVoice(lang);
    if (voice) u.voice = voice;
    u.onend = u.onerror = () => { speaking = false; };
    speechSynthesis.speak(u);
  };
  if (!audio) return local();
  try {
    const url = base64ToWavUrl(audio);
    playerUrl = url;
    const current = new Audio(url);
    player = current;
    const cleanup = () => {
      if (player === current) {
        speaking = false;
        player = null;
      }
      if (playerUrl === url) {
        URL.revokeObjectURL(url);
        playerUrl = null;
      }
    };
    current.onended = cleanup;
    current.onerror = (err) => {
      console.warn('Falha ao tocar áudio do Gemini, usando voz do navegador.', err);
      cleanup();
      local();
    };
    current.play().catch((err) => {
      console.warn('Reprodução bloqueada pelo navegador, usando voz local.', err);
      if (player === current) {
        cleanup();
        local();
      }
    });
  } catch (err) {
    console.warn('Áudio inválido do Gemini, usando voz do navegador.', err);
    local();
  }
}
