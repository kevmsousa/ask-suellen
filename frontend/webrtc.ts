// Malha WebRTC: quem entra liga para quem já está; quem já está só responde.
export class Mesh {
  private peers = new Map<string, { pc: RTCPeerConnection; queue: Promise<void>; ice: RTCIceCandidateInit[] }>();

  constructor(
    private stream: MediaStream,
    private signal: (to: string, data: unknown) => void,
    private onStream: (id: string, stream: MediaStream) => void,
  ) {}

  private peer(id: string) {
    let p = this.peers.get(id);
    if (p) return p;
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });
    this.stream.getTracks().forEach((t) => pc.addTrack(t, this.stream));
    pc.onicecandidate = (e) => e.candidate && this.signal(id, { candidate: e.candidate });
    pc.ontrack = (e) => this.onStream(id, e.streams[0]);
    p = { pc, queue: Promise.resolve(), ice: [] };
    this.peers.set(id, p);
    return p;
  }

  async call(id: string) {
    const { pc } = this.peer(id);
    // Garante áudio e vídeo dos outros mesmo se eu não tiver microfone ou câmera.
    for (const kind of ['audio', 'video']) {
      if (!this.stream.getTracks().some((t) => t.kind === kind)) pc.addTransceiver(kind, { direction: 'recvonly' });
    }
    await pc.setLocalDescription(await pc.createOffer());
    this.signal(id, { description: pc.localDescription });
  }

  handle(id: string, data: { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }) {
    const p = this.peer(id);
    // Processa os sinais de cada par em ordem.
    p.queue = p.queue.then(async () => {
      if (data.description) {
        await p.pc.setRemoteDescription(data.description);
        if (data.description.type === 'offer') {
          await p.pc.setLocalDescription(await p.pc.createAnswer());
          this.signal(id, { description: p.pc.localDescription });
        }
        for (const c of p.ice.splice(0)) await p.pc.addIceCandidate(c);
      } else if (data.candidate) {
        if (p.pc.remoteDescription) await p.pc.addIceCandidate(data.candidate);
        else p.ice.push(data.candidate);
      }
    }).catch((e) => console.error('WebRTC', e));
  }

  drop(id: string) {
    this.peers.get(id)?.pc.close();
    this.peers.delete(id);
  }
}
