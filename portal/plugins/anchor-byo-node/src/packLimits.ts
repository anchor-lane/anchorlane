import { InputError } from '@backstage/errors';
import { inflateSync } from 'zlib';

/** What a download may hold. A repository with only settings stays far below. */
export const PACK_LIMITS = {
  /** Compressed, as it is sent. */
  downloadBytes: 10 * 1024 * 1024,
  /** All objects together, unpacked. */
  unpackedBytes: 50 * 1024 * 1024,
  objects: 20_000,
  /** Git makes chains of at most 50 by default. */
  deltaDepth: 100,
};

/** The repository may not be read until it changes; trying again does not help. */
export class RepositoryRefusedError extends InputError {
  constructor(reason: string) {
    super(
      `The GitOps repository cannot be read: ${reason}. Keep only settings in it.`,
    );
  }
}

const refuse = (reason: string): never => {
  throw new RepositoryRefusedError(reason);
};

/** The pack inside an answer to git-upload-pack (side-band-64k); undefined when it has none. */
function findPack(answer: Buffer): Buffer | undefined {
  const parts: Buffer[] = [];
  let at = 0;
  while (at + 4 <= answer.length) {
    const length = parseInt(answer.toString('latin1', at, at + 4), 16);
    if (Number.isNaN(length)) break;
    if (length <= 4) {
      at += 4; // flush and the other packets without content
      continue;
    }
    if (answer[at + 4] === 1) parts.push(answer.subarray(at + 5, at + length));
    at += length;
  }
  return parts.length > 0 ? Buffer.concat(parts) : undefined;
}

/** Reads a size as Git writes it: seven bits per byte, the lowest first. */
function readSize(data: Buffer, start: number) {
  let at = start;
  let size = 0;
  let factor = 1;
  let byte: number;
  do {
    if (at >= data.length || at - start > 6) refuse('it is damaged');
    byte = data[at++];
    size += (byte % 128) * factor;
    factor *= 128;
  } while (byte >= 128);
  return { size, at };
}

/**
 * Checks a download before isomorphic-git unpacks it. A few kilobytes can unpack to gigabytes, and
 * isomorphic-git unpacks everything in this process, without a limit. Here nothing is unpacked past
 * the size that its header declares, and nothing at all once the total is too large.
 */
export async function checkPack(answer: Buffer, limits = PACK_LIMITS) {
  const pack = findPack(answer);
  if (!pack) return;
  if (pack.length < 32 || pack.toString('latin1', 0, 4) !== 'PACK') {
    refuse('it is damaged');
  }
  const count = pack.readUInt32BE(8);
  if (count > limits.objects) refuse('it has too many files');

  const depths = new Map<number, number>();
  let total = 0;
  const add = (size: number) => {
    total += size;
    if (total > limits.unpackedBytes) refuse('it is too large');
  };
  let at = 12;
  for (let i = 0; i < count; i++) {
    // Other requests get their turn.
    if (i % 500 === 499) await new Promise(resolve => setImmediate(resolve));
    const start = at;
    if (at >= pack.length) refuse('it is damaged');
    const first = pack[at++];
    const type = Math.floor(first / 16) % 8;
    let size = first % 16;
    if (first >= 128) {
      const more = readSize(pack, at);
      size += more.size * 16;
      at = more.at;
    }
    add(size);
    let depth = 0;
    if (type === 6) {
      let byte = pack[at++];
      let distance = byte % 128;
      while (byte >= 128) {
        byte = pack[at++];
        distance = (distance + 1) * 128 + (byte % 128);
      }
      const base = depths.get(start - distance);
      if (base === undefined) refuse('it is damaged');
      depth = base! + 1;
      if (depth > limits.deltaDepth) refuse('its history is packed too deeply');
    } else if (type === 7) {
      // Only for a base outside the pack; the portal never asks for such a pack.
      refuse('its host packs it in an unsupported way');
    } else if (type < 1 || type > 4) {
      refuse('it is damaged');
    }
    depths.set(start, depth);

    let content: Buffer = Buffer.alloc(0);
    try {
      const { buffer, engine } = inflateSync(pack.subarray(at), {
        maxOutputLength: Math.max(size, 1),
        info: true,
      }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
      content = buffer;
      at += engine.bytesWritten;
    } catch {
      refuse('it is damaged');
    }
    if (content.length !== size) refuse('it is damaged');
    // The size of what a delta makes is in the delta.
    if (type === 6) add(readSize(content, readSize(content, 0).at).size);
  }
}
