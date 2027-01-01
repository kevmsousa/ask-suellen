import './style.css';
import { Mesh } from './webrtc';
import { endHold, hasHoldSpeech, initListener, isSpeaking, listen, speak, startHold, type Utterance } from './speech';
import { askTutor, WORKER_URL } from './tutorEngine';
import { $, addCaption, markCorrection, removeCaption, removeTile, status, tile } from './ui';

const params = new URLSearchParams(location.search);
const initialRoom = params.get('sala')?.replace(/[^\w-]/g, '') ?? '';
let room = initialRoom.length >= 4 ? initialRoom.slice(0, 40) : '';
if (room) $<HTMLInputElement>('#room-code').value = room;

const WAKE = /\b(su+[\s-]?[eé]l+e[nm]|swell?en|sue[\s-]?ellen|so[\s-]?ellen)\b/i;
const context: string[] = [];
const ids = new Set<string>();
let ws: WebSocket;
let myId = '';
let myName = '';
let lastSentence = '';
let lastActivity = Date.now();
let nudged = false;
let armed = false; // "Chamar Suellen": a próxima fala da sala exige resposta
let queue = Promise.resolve();
localStorage.removeItem('gemini_key'); // versão antiga guardava a chave no navegador

const send = (msg: object) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));

function problem(e: unknown) {
  const code = e instanceof Error ? e.message : '';
  if (code === '429') status('Limite de uso do Gemini atingido. Espere um minuto.');
  else if (['400', '401', '403', '501'].includes(code)) status('Confira a chave do Gemini no servidor (worker/.dev.vars).');
  else status('A Suellen não respondeu. Tente de novo.');
}

const reply = (text: string, lang?: string) => send({ type: 'tutor', id: crypto.randomUUID(), text, lang });

async function talk(text: string) {
  status('Suellen está pensando…');
  try {
    const r = await askTutor({ mode: 'talk', text, speaker: myName, history: context.slice(-12) });
    if (r.reply) reply(r.reply, r.lang);
    status('');
  } catch (e) {
    problem(e);
  }
}

// Uma fala (áudio) ou frase digitada: vira legenda, correção e, se for o caso, resposta.
async function process(input: { audio?: string; text?: string; mustReply: boolean }) {
  const id = crypto.randomUUID();
  if (input.audio) addCaption(id, myName, '…');
  if (input.mustReply) status('Suellen está pensando…');
  try {
    const r = await askTutor({ mode: 'listen', ...input, speaker: myName, history: context.slice(-12) });
    const heard = (input.text ?? r.heard ?? '').trim();
    if (!heard) {
      if (input.audio) removeCaption(id);
      if (input.mustReply) status('Não entendi. Aperte o botão e fale de novo.');
      return;
    }
    lastSentence = heard;
    addCaption(id, myName, heard);
    send({ type: 'caption', id, text: heard });
    if (r.wrong) send({ type: 'correction', id, wrong: r.wrong, fixed: r.fixed, reason: r.reason });
    // Sem o botão, só responde se o nome dela foi dito.
    const calledByName = WAKE.test(heard);
    if (input.mustReply || calledByName) {
      if (r.reply) reply(r.reply, r.lang);
      else if (calledByName) talk(heard);
    }
    status('');
  } catch (e) {
    if (input.audio) removeCaption(id);
    problem(e);
  }
}

// Uma fala por vez, para as legendas saírem na ordem.
const enqueue = (input: Parameters<typeof process>[0]) => { queue = queue.then(() => process(input)); };

// Chamado quando alguém começa a falar: consome o "Chamar Suellen".
function consumeArm() {
  if (!armed) return false;
  setArmed(false);
  send({ type: 'disarm' });
  return true;
}

function setArmed(on: boolean) {
  armed = on;
  $('#call-suellen').classList.toggle('armed', on);
  status(on ? 'Suellen está esperando a próxima frase…' : '');
}

function onMessage(m: any, mesh: Mesh) {
  if (m.type === 'welcome') {
    myId = m.id;
    for (const p of m.peers) { ids.add(p.id); tile(p.id, p.name); mesh.call(p.id); }
  } else if (m.type === 'join') { ids.add(m.from); tile(m.from, m.name); }
  else if (m.type === 'leave') { ids.delete(m.from); mesh.drop(m.from); removeTile(m.from); }
  else if (m.type === 'signal') mesh.handle(m.from, m.data);
  else if (m.type === 'arm') setArmed(true);
  else if (m.type === 'disarm') { if (armed) setArmed(false); }
  else if (m.type === 'caption') {
    addCaption(m.id, m.name, m.text);
    context.push(`${m.name}: ${m.text}`);
    lastActivity = Date.now();
    nudged = false;
  } else if (m.type === 'correction') markCorrection(m.id, m);
  else if (m.type === 'tutor') {
    addCaption(m.id, 'Suellen', m.text);
    context.push(`Suellen: ${m.text}`);
    lastActivity = Date.now();
  } else if (m.type === 'voice') {
    if (m.ttsError) console.warn('Gemini TTS fallback:', m.ttsError);
    speak(m.audio, m.text, m.lang);
  }
  else if (m.type === 'full') status('Esta sala já tem 5 pessoas.');
}

async function getMedia() {
  for (const c of [{ audio: true, video: true }, { audio: true }]) {
    try { return await navigator.mediaDevices.getUserMedia(c); } catch { /* tenta a próxima opção */ }
  }
  status('Sem acesso à câmera e ao microfone. Você pode digitar suas frases.');
  return new MediaStream();
}

async function join() {
  myName = $<HTMLInputElement>('#name').value.trim() || 'Student';
  const rawCode = $<HTMLInputElement>('#room-code').value.trim().replace(/[^\w-]/g, '');
  if (rawCode && rawCode.length < 4) {
    status('');
    alert('O código da sala precisa ter pelo menos 4 letras ou números.');
    return;
  }
  room = rawCode ? rawCode.slice(0, 40) : crypto.randomUUID().slice(0, 8);
  params.set('sala', room);
  history.replaceState(null, '', `?${params}`);
  $('#room-label').textContent = room;

  $('#lobby').hidden = true;
  $('#call').hidden = false;
  const stream = await getMedia();
  tile('me', `${myName} (você)`, stream, true);

  const mesh = new Mesh(stream, (to, data) => send({ type: 'signal', to, data }), (id, s) => {
    const label = document.querySelector(`#peer-${id} figcaption`)?.textContent ?? '';
    tile(id, label, s);
  });
  ws = new WebSocket(`${WORKER_URL.replace(/^http/, 'ws')}/room/${room}?name=${encodeURIComponent(myName)}`);
  ws.onmessage = (e) => onMessage(JSON.parse(e.data), mesh);
  ws.onclose = () => status($('#status').textContent || 'Você saiu da sala ou a conexão caiu. Recarregue para voltar.');

  let hasMic = false;
  if (stream.getAudioTracks().length) {
    try {
      await initListener(stream, {
        utterance: (u: Utterance) => enqueue(u),
        start: consumeArm,
        cancelArm: () => {
          setArmed(true);
          send({ type: 'arm' });
        },
      });
      hasMic = true;
    } catch {
      status('Não consegui ouvir o microfone. Use Chrome ou Edge, ou digite.');
    }
  }
  holdToTalk($('#call-suellen'), () => hasMic && $('#mic').getAttribute('aria-pressed') === 'true');

  const toggle = (button: string, tracks: MediaStreamTrack[], after?: (on: boolean) => void) => {
    $(button).onclick = () => {
      const on = $(button).getAttribute('aria-pressed') !== 'true';
      $(button).setAttribute('aria-pressed', String(on));
      tracks.forEach((t) => (t.enabled = on));
      after?.(on);
    };
  };
  toggle('#mic', stream.getAudioTracks(), listen);
  toggle('#cam', stream.getVideoTracks());

  // Só um navegador (o de menor id) puxa assunto após 60 s de silêncio.
  setInterval(() => {
    const host = [...ids].every((id) => myId < id);
    if (host && !nudged && context.length && !isSpeaking() && Date.now() - lastActivity > 60_000) {
      nudged = true;
      talk('(The group has been silent for a while. Suggest a new topic with one question.)');
    }
  }, 5000);
}

// Segurar: responde ao que for dito até soltar. Clique curto: responde a próxima frase da sala.
function holdToTalk(button: HTMLElement, micActive: () => boolean) {
  let since = 0;
  let holdingMic = false;
  const down = () => {
    if (since) return;
    since = Date.now();
    holdingMic = micActive();
    if (holdingMic) {
      startHold();
      button.classList.add('holding');
      status('Ouvindo… solte quando terminar.');
    }
  };
  const up = () => {
    if (!since) return;
    const held = Date.now() - since > 400 || hasHoldSpeech();
    since = 0;
    button.classList.remove('holding');
    if (held) {
      if (!holdingMic) {
        endHold(false);
        return status('Ligue o microfone para segurar e falar com a Suellen.');
      }
      if (armed) { setArmed(false); send({ type: 'disarm' }); }
      status(endHold(true) ? 'Suellen está pensando…' : 'Não ouvi nada. Segure o botão e fale.');
    } else {
      endHold(false);
      setArmed(true);
      send({ type: 'arm' });
    }
    holdingMic = false;
  };
  button.onpointerdown = (e) => { button.setPointerCapture(e.pointerId); down(); };
  button.onpointerup = button.onpointercancel = up;
  button.onkeydown = (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); down(); } };
  button.onkeyup = (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); up(); } };
  button.oncontextmenu = (e) => e.preventDefault(); // toque longo no celular
}

$('#lobby').onsubmit = (e) => { e.preventDefault(); join(); };
$('#copy').onclick = async () => {
  await navigator.clipboard.writeText(location.href);
  status('Link copiado.');
};
$('#copy-code').onclick = async () => {
  await navigator.clipboard.writeText(room);
  status(`Código "${room}" copiado.`);
};
$('#doubt').onclick = () =>
  talk(lastSentence ? `Suellen, explica em português se há algo a melhorar em: "${lastSentence}"` : 'Suellen, I have a question.');
$('#leave').onclick = () => location.reload();
$('#typed').onsubmit = (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('#sentence');
  if (input.value.trim() && myId) enqueue({ text: input.value.trim(), mustReply: consumeArm() });
  input.value = '';
};
