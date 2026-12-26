/** @jest-environment node */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { deflateSync } from 'zlib';
import { checkPack, PACK_LIMITS } from './packLimits';

/** The way git-upload-pack sends a pack: packets of at most 65515 bytes on band 1. */
function answer(pack: Buffer) {
  const packet = (data: Buffer) =>
    Buffer.concat([
      Buffer.from((data.length + 4).toString(16).padStart(4, '0')),
      data,
    ]);
  const parts = [packet(Buffer.from('NAK\n'))];
  for (let i = 0; i < pack.length; i += 65_515) {
    parts.push(
      packet(Buffer.concat([Buffer.of(1), pack.subarray(i, i + 65_515)])),
    );
  }
  return Buffer.concat([...parts, Buffer.from('0000')]);
}

/** A real pack in which Git stores the versions of a file as deltas. */
function realPack() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-'));
  const git = (args: string[], input = '') =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@test', '-C', dir, ...args],
      { input, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 1e8 },
    );
  try {
    git(['init', '-q', '-b', 'main']);
    let text = '';
    for (let i = 0; i < 400; i++) text += `line ${i} ${Math.sin(i)}\n`;
    for (let i = 0; i < 12; i++) {
      text += `more ${i}\n`;
      fs.writeFileSync(path.join(dir, 'a.txt'), text);
      git(['add', '-A']);
      git(['commit', '-q', '-m', `${i}`]);
    }
    return git(
      ['pack-objects', '--stdout', '--revs', '--delta-base-offset', '-q'],
      'main\n',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Sizes and object headers as Git writes them. */
const varint = (value: number): number[] =>
  value < 128
    ? [value]
    : [(value % 128) + 128, ...varint(Math.floor(value / 128))];
const objectHeader = (type: number, size: number) =>
  size < 16
    ? [type * 16 + size]
    : [128 + type * 16 + (size % 16), ...varint(Math.floor(size / 16))];

/** A pack with one object and, if given, a delta on it. */
function makePack(type: number, content: Buffer, delta?: Buffer) {
  const base = Buffer.concat([
    Buffer.from(objectHeader(type, content.length)),
    deflateSync(content),
  ]);
  const count = Buffer.alloc(4);
  count.writeUInt32BE(delta ? 2 : 1);
  const parts = [Buffer.from('PACK\0\0\0\x02', 'latin1'), count, base];
  if (delta) {
    // The distance back to the base, highest bits first.
    let rest = base.length;
    const distance = [rest % 128];
    for (rest = Math.floor(rest / 128); rest; rest = Math.floor(rest / 128)) {
      rest--;
      distance.unshift(128 + (rest % 128));
    }
    parts.push(
      Buffer.from([...objectHeader(6, delta.length), ...distance]),
      deflateSync(delta),
    );
  }
  return answer(Buffer.concat([...parts, Buffer.alloc(20)]));
}

describe('checkPack', () => {
  let pack: Buffer;
  beforeAll(() => {
    pack = realPack();
  });

  it('accepts a real pack with deltas, and an answer without a pack', async () => {
    for (const data of [
      answer(pack),
      Buffer.from('0008NAK\n0000'),
      Buffer.alloc(0),
    ]) {
      await expect(checkPack(data)).resolves.toBeUndefined();
    }
  });

  it.each([
    [{ unpackedBytes: 20_000 }, 'it is too large'],
    [{ objects: 5 }, 'it has too many files'],
    [{ deltaDepth: 0 }, 'packed too deeply'],
  ])('refuses a pack over %j', async (over, message) => {
    await expect(
      checkPack(answer(pack), { ...PACK_LIMITS, ...over }),
    ).rejects.toThrow(message);
  });

  it('refuses damaged packs, and an object larger than it says', async () => {
    const cut = pack.subarray(0, pack.length / 2);
    await expect(checkPack(answer(cut))).rejects.toThrow('damaged');
    await expect(checkPack(answer(Buffer.from('PACK')))).rejects.toThrow(
      'damaged',
    );
    const header = Buffer.from('PACK\0\0\0\x02\0\0\0\x01', 'latin1');
    const liar = Buffer.concat([
      header,
      Buffer.of(0x35), // a blob of 5 bytes
      deflateSync(Buffer.alloc(200 * 1024 * 1024)),
      Buffer.alloc(20),
    ]);
    await expect(checkPack(answer(liar))).rejects.toThrow('damaged');
  });

  it('refuses a folder with very many names', async () => {
    const limits = { ...PACK_LIMITS, treeBytes: 100_000 };
    const entry = Buffer.concat([Buffer.from('100644 a\0'), Buffer.alloc(20)]);
    const tree = (n: number) => Buffer.concat(Array(n).fill(entry));
    await expect(
      checkPack(makePack(2, tree(100)), limits),
    ).resolves.toBeUndefined();
    await expect(checkPack(makePack(2, tree(5_000)), limits)).rejects.toThrow(
      'too many files',
    );
    // The same folder made by a delta from a small one.
    const small = tree(2_000);
    const copies = 4;
    const delta = Buffer.from([
      ...varint(small.length),
      ...varint(small.length * copies),
      ...Array(copies)
        .fill([0xb0, small.length % 256, Math.floor(small.length / 256)])
        .flat(),
    ]);
    await expect(checkPack(makePack(2, small, delta), limits)).rejects.toThrow(
      'too many files',
    );
    await expect(
      checkPack(makePack(3, small, delta), limits),
    ).resolves.toBeUndefined();
  });

  it('refuses a delta with very many steps, or one that lies', async () => {
    const base = Buffer.from('0123456789abcdef');
    const make = (baseSize: number, size: number, steps: Buffer) =>
      makePack(
        3,
        base,
        Buffer.concat([
          Buffer.from([...varint(baseSize), ...varint(size)]),
          steps,
        ]),
      );
    const copyOne = (n: number) => Buffer.alloc(n * 2, Buffer.of(0x90, 1));
    await expect(checkPack(make(16, 10, copyOne(10)))).resolves.toBeUndefined();
    await expect(
      checkPack(make(16, 300_000, copyOne(300_000))),
    ).rejects.toThrow('packed oddly');
    for (const [size, result, steps] of [
      [16, 11, copyOne(10)], // makes less than it says
      [17, 10, copyOne(10)], // another base
      [16, 17, Buffer.of(0x90, 17)], // copies past the end
      [16, 5, Buffer.of(5, 1)], // inserts bytes it does not have
      [16, 1, Buffer.of(0)],
      [16, 1, Buffer.of(0x90)],
    ] as [number, number, Buffer][]) {
      await expect(checkPack(make(size, result, steps))).rejects.toThrow(
        'damaged',
      );
    }
  });

  it('refuses one large file, also when a delta makes it', async () => {
    const mega = 1024 * 1024;
    await expect(
      checkPack(makePack(3, Buffer.alloc(mega))),
    ).resolves.toBeUndefined();
    await expect(
      checkPack(makePack(3, Buffer.alloc(mega + 1))),
    ).rejects.toThrow('a file over 1 MB');
    // 17 copies of 64 KB.
    const delta = Buffer.from([
      ...varint(0x10000),
      ...varint(0x10000 * 17),
      ...Array(17).fill(0x80),
    ]);
    await expect(
      checkPack(makePack(3, Buffer.alloc(0x10000), delta)),
    ).rejects.toThrow('a file over 1 MB');
  });

  it('refuses an answer with very many packets', async () => {
    await expect(checkPack(Buffer.from('0000'.repeat(60_000)))).rejects.toThrow(
      'too many packets',
    );
  });
});
