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
});
