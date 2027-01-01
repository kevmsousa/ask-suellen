import { DurableObject } from 'cloudflare:workers';
import { askGemini, GeminiError, synthesize, type TutorInput } from '../../shared/prompt';

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  GEMINI_API_KEY: string;
  GEMINI_MODEL?: string;
  TTS_MODEL?: string;
  TTS_VOICE?: string;
  ALLOWED_ORIGINS: string;
}
const MAX_PEERS = 5;
type Peer = { id: string; name: string };

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') ?? '';
    if (!env.ALLOWED_ORIGINS.split(',').includes(origin)) return new Response('Origin not allowed', { status: 403 });
    const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });

    const room = url.pathname.match(/^\/room\/([\w-]{4,40})$/);
    if (room && req.headers.get('Upgrade') === 'websocket') {
      return env.ROOMS.get(env.ROOMS.idFromName(room[1])).fetch(req);
    }
    if (url.pathname === '/tutor' && req.method === 'POST') {
      if (!env.GEMINI_API_KEY || env.GEMINI_API_KEY === 'COLE_SUA_CHAVE_AQUI') {
        return new Response('Missing GEMINI_API_KEY', { status: 501, headers: cors });
      }
      try {
        const b = (await req.json()) as TutorInput;
        const audio = typeof b.audio === 'string' ? b.audio : undefined;
        // ~30 s de WAV 16 kHz mono em base64
        if (audio && audio.length > 1_400_000) return new Response('Audio too long', { status: 413, headers: cors });
        const input: TutorInput = {
          mode: b.mode === 'talk' ? 'talk' : 'listen',
          text: String(b.text ?? '').slice(0, 500),
          audio,
          mustReply: b.mustReply === true,
          speaker: String(b.speaker).slice(0, 30),
          history: (b.history ?? []).slice(-12).map((h) => String(h).slice(0, 300)),
        };
        return Response.json(await askGemini(input, env.GEMINI_API_KEY, env.GEMINI_MODEL), { headers: cors });
      } catch (e) {
        console.error(e);
        const status = e instanceof GeminiError ? e.status : 502;
        return new Response('Tutor unavailable', { status, headers: cors });
      }
    }
    return new Response('Not found', { status: 404, headers: cors });
  },
};

export class Room extends DurableObject<Env> {
  async fetch(req: Request): Promise<Response> {
    const [client, server] = Object.values(new WebSocketPair());
    const others = this.ctx.getWebSockets();
    if (others.length >= MAX_PEERS) {
      server.accept();
      server.send(JSON.stringify({ type: 'full' }));
      server.close(1000);
    } else {
      const me: Peer = {
        id: crypto.randomUUID(),
        name: (new URL(req.url).searchParams.get('name') || 'Student').slice(0, 30),
      };
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment(me);
      server.send(JSON.stringify({ type: 'welcome', id: me.id, peers: others.map((w) => w.deserializeAttachment()) }));
      this.broadcast({ type: 'join', from: me.id, name: me.name }, server);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== 'string' || raw.length > 32_000) return;
    let msg: any;
    try { msg = JSON.parse(raw); } catch { return; }
    const me = ws.deserializeAttachment() as Peer;
    // O servidor define o autor: ninguém fala em nome de outra pessoa.
    msg.from = me.id;
    msg.name = me.name;
    if (msg.type === 'signal') {
      const target = this.ctx.getWebSockets().find((w) => (w.deserializeAttachment() as Peer).id === msg.to);
      target?.send(JSON.stringify(msg));
    } else if (['caption', 'correction', 'arm', 'disarm'].includes(msg.type)) {
      this.broadcast(msg);
    } else if (msg.type === 'tutor') {
      this.broadcast(msg);
      // A voz é gerada uma única vez aqui e enviada a todos da sala.
      let audio: string | null = null;
      let ttsError: string | undefined;
      const { GEMINI_API_KEY, TTS_MODEL, TTS_VOICE } = this.env;
      const text = String(msg.text).slice(0, 600);
      const models = [...new Set([TTS_MODEL || 'gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'])];
      for (const model of models) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            audio = await synthesize(text, GEMINI_API_KEY, model, TTS_VOICE);
            ttsError = undefined;
            break;
          } catch (e) {
            ttsError = e instanceof Error ? e.message : String(e);
            console.error(`TTS (${model}, attempt ${attempt + 1}) failed:`, e);
            if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
          }
        }
        if (audio) break;
      }
      this.broadcast({ type: 'voice', id: msg.id, text: msg.text, lang: msg.lang, audio, ttsError });
    }
  }

  webSocketClose(ws: WebSocket) {
    const me = ws.deserializeAttachment() as Peer;
    this.broadcast({ type: 'leave', from: me.id }, ws);
    try { ws.close(1000); } catch { /* já fechado */ }
  }

  private broadcast(msg: object, except?: WebSocket) {
    const data = JSON.stringify(msg);
    for (const w of this.ctx.getWebSockets()) {
      if (w === except) continue;
      try { w.send(data); } catch { /* conexão encerrando */ }
    }
  }
}
