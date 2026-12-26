import { InputError } from '@backstage/errors';
import { inflateSync } from 'zlib';

/** What a download may hold. A repository with only settings stays far below. */
export const PACK_LIMITS = {
  /** Compressed, as it is sent. */
  downloadBytes: 10 * 1024 * 1024,
  /** All objects together, unpacked. */
  unpackedBytes: 50 * 1024 * 1024,
  objects: 20_000,
  /** One file. isomorphic-git may unpack the same one again for every delta that is based on it. */
  objectBytes: 1024 * 1024,
  /** All folders together: about 25,000 names. A name costs far more memory than its bytes. */
  treeBytes: 1024 * 1024,
  /** Copy and insert steps of all deltas together. They cost memory too. */
  deltaSteps: 200_000,
  /** Packets in one answer. Git fills them up to 64 KB. */
  packets: 50_000,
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

const TREE = 2;

const refuse = (reason: string): never => {
  throw new RepositoryRefusedError(reason);
};

/** The pack inside an answer of a Git host (side-band-64k); undefined when it has none. */
function findPack(answer: Buffer, maxPackets: number): Buffer | undefined {
  const parts: Buffer[] = [];
  let packets = 0;
  let at = 0;
  while (at + 4 <= answer.length) {
    const length = parseInt(answer.toString('latin1', at, at + 4), 16);
    if (Number.isNaN(length)) break;
    if (++packets > maxPackets) refuse('its host sends too many packets');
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

/** Walks a delta without applying it. Its sizes must be true. Returns the size of what it makes. */
function checkDelta(delta: Buffer, baseSize: number, step: () => void) {
  const base = readSize(delta, 0);
  const result = readSize(delta, base.at);
  let at = result.at;
  let made = 0;
  while (at < delta.length) {
    step();
    const op = delta[at++];
    if (op >= 128) {
      // Copy: the low bits say which bytes of the offset (4) and the size (3) follow.
      let from = 0;
      let size = 0;
      for (let bit = 0; bit < 7; bit++) {
        if (Math.floor(op / 2 ** bit) % 2 === 0) continue;
        if (at >= delta.length) refuse('it is damaged');
        const value = delta[at++];
        if (bit < 4) from += value * 256 ** bit;
        else size += value * 256 ** (bit - 4);
      }
      size = size || 0x10000;
      if (from + size > baseSize) refuse('it is damaged');
      made += size;
    } else if (op > 0) {
      at += op;
      made += op;
    } else {
      refuse('it is damaged');
    }
  }
  if (base.size !== baseSize || at !== delta.length || made !== result.size) {
    refuse('it is damaged');
  }
  return result.size;
}

/**
 * Checks a download before isomorphic-git unpacks it. A few kilobytes can unpack to gigabytes, and
 * isomorphic-git unpacks everything in this process, without a limit. Here nothing is unpacked past
 * the size that its header declares, and nothing at all once the total is too large. The other limits
 * bound what isomorphic-git does with the content: reading folders and applying deltas.
 */
export async function checkPack(answer: Buffer, limits = PACK_LIMITS) {
  const pack = findPack(answer, limits.packets);
  // A push is answered with a report in the same packets. isomorphic-git reads no pack without this.
  if (pack?.toString('latin1', 0, 4) !== 'PACK') return;
  if (pack.length < 32) refuse('it is damaged');
  const count = pack.readUInt32BE(8);
  if (count > limits.objects) refuse('it has too many files');

  /** By offset. The size is that of the object itself, not of the delta. */
  const objects = new Map<
    number,
    { type: number; size: number; depth: number }
  >();
  let total = 0;
  let treeBytes = 0;
  let steps = 0;
  const step = () => {
    if (++steps > limits.deltaSteps) refuse('its history is packed oddly');
  };
  const add = (size: number) => {
    if (size > limits.objectBytes) refuse('it has a file over 1 MB');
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
    let base: { type: number; size: number; depth: number } | undefined;
    if (type === 6) {
      let byte = pack[at++];
      let distance = byte % 128;
      while (byte >= 128) {
        byte = pack[at++];
        distance = (distance + 1) * 128 + (byte % 128);
      }
      base = objects.get(start - distance);
      if (!base) refuse('it is damaged');
      if (base!.depth >= limits.deltaDepth) {
        refuse('its history is packed too deeply');
      }
    } else if (type === 7) {
      // Only for a base outside the pack; the portal never asks for such a pack.
      refuse('its host packs it in an unsupported way');
    } else if (type < 1 || type > 4) {
      refuse('it is damaged');
    }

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
    const object = { type, size, depth: 0 };
    if (base) {
      object.type = base.type;
      object.size = checkDelta(content, base.size, step);
      object.depth = base.depth + 1;
      add(object.size);
    }
    if (object.type === TREE) {
      treeBytes += object.size;
      if (treeBytes > limits.treeBytes) refuse('it has too many files');
    }
    objects.set(start, object);
  }
}
