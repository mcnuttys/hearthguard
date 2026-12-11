import {
  BinOp, decodeChunkPacket, decodeChunkUnload, decodeEntities, decodeVillagers, encodePose,
  type ClientMessage, type EntityState, type ServerMessage, type VillagerTransform,
} from '@hearthguard/shared';

export interface NetHandlers {
  onMessage(msg: ServerMessage): void;
  onChunk(cx: number, cy: number, cz: number, data: Uint8Array): void;
  onChunkUnload(cx: number, cy: number, cz: number): void;
  onEntities(tick: number, entities: EntityState[]): void;
  onVillagers(tick: number, villagers: VillagerTransform[]): void;
  onClose(reason: string): void;
}

/** Thin wrapper over the native browser WebSocket speaking the hybrid binary/JSON protocol. */
export class Connection {
  private readonly ws: WebSocket;
  bytesIn = 0;

  constructor(room: string, name: string | null, private readonly h: NetHandlers) {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const q = new URLSearchParams({ room });
    if (name) q.set('name', name);
    this.ws = new WebSocket(`${proto}://${location.host}/ws?${q}`);
    this.ws.binaryType = 'arraybuffer';
    this.ws.onmessage = (ev) => this.receive(ev.data);
    this.ws.onclose = (ev) => h.onClose(ev.reason || 'Disconnected from server');
    this.ws.onerror = () => h.onClose('Could not reach the Hearthguard server');
  }

  get open(): boolean {
    return this.ws.readyState === WebSocket.OPEN;
  }

  private receive(data: ArrayBuffer | string): void {
    if (typeof data === 'string') {
      this.bytesIn += data.length;
      this.h.onMessage(JSON.parse(data) as ServerMessage);
      return;
    }
    this.bytesIn += data.byteLength;
    switch (new Uint8Array(data, 0, 1)[0]) {
      case BinOp.Chunk: {
        const c = decodeChunkPacket(data);
        this.h.onChunk(c.cx, c.cy, c.cz, c.data);
        break;
      }
      case BinOp.ChunkUnload: {
        const [cx, cy, cz] = decodeChunkUnload(data);
        this.h.onChunkUnload(cx, cy, cz);
        break;
      }
      case BinOp.Villagers: {
        const v = decodeVillagers(data);
        this.h.onVillagers(v.tick, v.villagers);
        break;
      }
      case BinOp.Entities: {
        const e = decodeEntities(data);
        this.h.onEntities(e.tick, e.entities);
        break;
      }
    }
  }

  send(msg: ClientMessage): void {
    if (this.open) this.ws.send(JSON.stringify(msg));
  }

  sendPose(x: number, y: number, z: number, yaw: number, state: number): void {
    if (this.open) this.ws.send(encodePose(x, y, z, yaw, state));
  }
}
