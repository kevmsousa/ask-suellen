import type { TutorResult } from '../shared/prompt';

export const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

function el(tag: string, className = '', text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text; // textContent: nada vindo de outras pessoas vira HTML
  return node;
}

export function tile(id: string, name: string, stream?: MediaStream, local = false) {
  let box = document.getElementById(`peer-${id}`);
  if (!box) {
    box = el('figure', local ? 'tile local' : 'tile');
    box.id = `peer-${id}`;
    const video = document.createElement('video');
    video.autoplay = video.playsInline = true;
    video.muted = local;
    box.append(video, el('figcaption', '', name));
    $('#grid').append(box);
  }
  if (stream) box.querySelector('video')!.srcObject = stream;
}

export const removeTile = (id: string) => document.getElementById(`peer-${id}`)?.remove();

export function addCaption(id: string, name: string, text: string) {
  const existing = document.getElementById(`cap-${id}`);
  if (existing) {
    existing.querySelector('p')!.textContent = text;
    existing.scrollIntoView({ block: 'nearest' });
    return;
  }
  const item = el('li');
  item.id = `cap-${id}`;
  item.append(el('strong', '', name), el('p', '', text));
  $('#captions').append(item);
  item.scrollIntoView({ block: 'nearest' });
}

export const removeCaption = (id: string) => document.getElementById(`cap-${id}`)?.remove();

export function markCorrection(id: string, c: TutorResult) {
  const p = document.querySelector(`#cap-${CSS.escape(id)} p`);
  if (!p || !c.wrong) return;
  const text = p.textContent ?? '';
  const at = text.toLowerCase().indexOf(c.wrong.toLowerCase());
  if (at >= 0) {
    p.replaceChildren(text.slice(0, at), el('mark', '', text.slice(at, at + c.wrong.length)), text.slice(at + c.wrong.length));
  }
  const note = el('div', 'fix');
  note.append(el('b', '', c.fixed), el('span', '', c.reason));
  p.after(note);
  note.scrollIntoView({ block: 'nearest' });
}

export const status = (text: string) => { $('#status').textContent = text; };
