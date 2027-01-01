// Usado só pelo Worker: a chave do Gemini nunca vai para o navegador.
export type Lang = 'en' | 'pt';
export interface TutorInput {
  mode: 'listen' | 'talk';
  speaker: string;
  history: string[];
  text?: string; // frase digitada ou pedido de um botão
  audio?: string; // WAV em base64 (só no modo listen)
  mustReply?: boolean; // botão "Chamar Suellen"
}
export interface TutorResult { heard?: string; wrong?: string; fixed?: string; reason?: string; reply?: string; lang?: Lang }

export const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_TTS_MODEL = 'gemini-3.8-flash-tts';
export const DEFAULT_VOICE = 'Aoede';

const SYSTEM = {
  listen: `You are Suellen, a warm English tutor in a group call with Brazilian learners. You get ONE thing said (audio) or typed by a student.
The speaker may use English, Portuguese, or mix both (code-switching). Detect the language(s) automatically from the audio or text — never ask which language they are speaking and never translate.
Return JSON {"heard":"","wrong":"","fixed":"","reason":"","reply":"","lang":"en"}.
- "heard": exact verbatim transcript in the exact language(s) actually spoken (Portuguese in Portuguese, English in English, mixed in the same mix), with normal punctuation. Keep the learner's mistakes. Always spell your name "Suellen". If there is no intelligible speech (noise, silence, music), use "" and leave everything else empty. Never invent words.
- "wrong"/"fixed"/"reason": ONLY for a real grammar or word-choice mistake in ENGLISH words/phrases. NEVER flag Portuguese words or Portuguese phrases as an error — if the mistake is in Portuguese (or the sentence is in Portuguese), leave "wrong", "fixed", and "reason" as "". "wrong" must be an exact substring of the English part of "heard"; "reason" should be short and in the language the student mainly used (Portuguese if they spoke Portuguese or mixed, English if they spoke English).
- "reply": write one whenever MUST_REPLY is yes, OR whenever your name (Suellen) is mentioned or called in the sentence — always reply when called by name. Otherwise "". At most 3 short, natural sentences that keep the students talking. Reply in the language the student just used (Portuguese -> natural Brazilian Portuguese; English -> natural English; mixed -> match the language of their question or main clause), unless they ask for another.
- "lang": main language of "reply": "en" or "pt".`,
  talk: `You are Suellen, a warm English tutor in a group call with Brazilian learners. Reply in at most 3 short, natural sentences and keep the students talking.
Detect the language automatically: reply in natural Brazilian Portuguese if the latest message is in Portuguese, or English if it is in English; if it is a stage direction in parentheses, use the language the students used most recently.
Return JSON {"reply":"...","lang":"en" or "pt"}.`,
};

const API = 'https://generativelanguage.googleapis.com/v1beta/models';

export class GeminiError extends Error {
  constructor(public status: number, detail: string) { super(`Gemini ${status}: ${detail}`); }
}

async function generateRaw(model: string, key: string, body: unknown) {
  const res = await fetch(`${API}/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new GeminiError(res.status, (await res.text()).slice(0, 300));
  const data = (await res.json()) as any;
  const parts = data.candidates?.[0]?.content?.parts;
  if (!parts?.length) throw new GeminiError(502, 'resposta vazia');
  return parts as any[];
}

async function generate(model: string, key: string, body: unknown) {
  return (await generateRaw(model, key, body))[0];
}

export async function askGemini(i: TutorInput, key: string, model = DEFAULT_MODEL): Promise<TutorResult> {
  const context = `Conversation so far:\n${i.history.join('\n')}\n\nStudent: ${i.speaker}`;
  const parts: object[] = i.mode === 'talk'
    ? [{ text: `${context}\nLatest: ${i.text}` }]
    : [
        { text: `${context}\nMUST_REPLY: ${i.mustReply ? 'yes' : 'no'}\n${i.audio ? 'The student said (audio):' : `The student typed: ${i.text}`}` },
        ...(i.audio ? [{ inlineData: { mimeType: 'audio/wav', data: i.audio } }] : []),
      ];
  const part = await generate(model, key, {
    systemInstruction: { parts: [{ text: SYSTEM[i.mode] }] },
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseMimeType: 'application/json',
      thinkingConfig: { thinkingLevel: 'minimal' },
      maxOutputTokens: i.mode === 'talk' ? 180 : 300,
    },
  });
  return JSON.parse(part.text);
}

function pcmBase64ToWavBase64(pcmBase64: string, sampleRate = 24000): string {
  const raw = atob(pcmBase64);
  if (raw.startsWith('RIFF')) return pcmBase64;
  const pcmLen = raw.length;
  const wav = new Uint8Array(44 + pcmLen);
  const view = new DataView(wav.buffer);
  const writeStr = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + pcmLen, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, pcmLen, true);
  for (let i = 0; i < pcmLen; i++) wav[44 + i] = raw.charCodeAt(i);
  let binary = '';
  for (let i = 0; i < wav.length; i += 0x8000) {
    binary += String.fromCharCode(...wav.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

// Voz do Gemini. Devolve um WAV em base64.
export async function synthesize(text: string, key: string, model = DEFAULT_TTS_MODEL, voice = DEFAULT_VOICE): Promise<string> {
  const parts = await generateRaw(model, key, {
    contents: [{ role: 'user', parts: [{ text }] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
    },
  });
  const part = parts.find((p) => p.inlineData?.data);
  const data = part?.inlineData?.data as string | undefined;
  if (!data) throw new GeminiError(502, 'áudio vazio');
  const mime = String(part.inlineData?.mimeType ?? '');
  const rateMatch = mime.match(/rate=(\d+)/i);
  const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
  return pcmBase64ToWavBase64(data, sampleRate);
}
