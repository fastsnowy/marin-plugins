/** Discord's IPC opcodes. */
export const Op = { Handshake: 0, Frame: 1, Close: 2, Ping: 3, Pong: 4 } as const;

export interface Frame {
  op: number;
  data: unknown;
}

const HEADER = 8;

/** A frame as Discord reads it: the opcode and the JSON's length as little-endian u32, then the JSON. */
export function encode(op: number, data: unknown): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(data));
  const frame = new Uint8Array(HEADER + body.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, op, true);
  view.setUint32(4, body.length, true);
  frame.set(body, HEADER);
  return frame;
}

/** Reassembles frames from the chunks a socket reads, however they are split. */
export class Decoder {
  private buffer = new Uint8Array(0);

  push(chunk: Uint8Array): Frame[] {
    const joined = new Uint8Array(this.buffer.length + chunk.length);
    joined.set(this.buffer);
    joined.set(chunk, this.buffer.length);
    const frames: Frame[] = [];
    let offset = 0;
    while (joined.length - offset >= HEADER) {
      const view = new DataView(joined.buffer, offset, HEADER);
      const op = view.getUint32(0, true);
      const length = view.getUint32(4, true);
      if (joined.length - offset - HEADER < length) break;
      const body = joined.subarray(offset + HEADER, offset + HEADER + length);
      frames.push({ op, data: JSON.parse(new TextDecoder().decode(body)) });
      offset += HEADER + length;
    }
    this.buffer = joined.slice(offset);
    return frames;
  }
}
