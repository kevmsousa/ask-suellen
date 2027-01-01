import type { TutorInput, TutorResult } from '../shared/prompt';

export const WORKER_URL: string = (import.meta.env.VITE_WORKER_URL || 'http://localhost:8787').replace(/\/$/, '');

// Tudo passa pelo Worker, que guarda a chave do Gemini.
export async function askTutor(input: TutorInput): Promise<TutorResult> {
  const res = await fetch(`${WORKER_URL}/tutor`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}
