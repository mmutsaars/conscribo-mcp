import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Secret, readPassword } from '../src/secrets.js';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'secrets-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function write(name: string, content: string): Promise<string> {
  const p = join(dir, name);
  await writeFile(p, content);
  return p;
}

describe('readPassword', () => {
  it('strips exactly one trailing newline', async () => {
    expect(await readPassword(await write('a', 'correct-horse-test\n'))).toBe('correct-horse-test');
    expect(await readPassword(await write('b', 'correct-horse-test\r\n'))).toBe(
      'correct-horse-test',
    );
    expect(await readPassword(await write('c', 'pw\n\n'))).toBe('pw\n');
  });

  it('keeps spaces', async () => {
    expect(await readPassword(await write('d', '  pass word  \n'))).toBe('  pass word  ');
  });

  it('error for missing file contains path', async () => {
    const p = join(dir, 'missing');
    await expect(readPassword(p)).rejects.toThrow(p);
  });

  it('error for empty file contains path but no content', async () => {
    const p = await write('empty', '\n');
    await expect(readPassword(p)).rejects.toThrow(/empty/);
    await expect(readPassword(p)).rejects.toThrow(p);
  });
});

describe('Secret', () => {
  const s = new Secret('correct-horse-test');
  it('reveals value only via reveal()', () => {
    expect(s.reveal()).toBe('correct-horse-test');
  });
  it('never leaks', () => {
    const outputs = [
      String(s),
      JSON.stringify(s),
      JSON.stringify({ s }),
      inspect(s),
      inspect({ nested: { s } }),
      // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
      `${s}`,
      '' + (s as unknown as string),
    ];
    for (const o of outputs) expect(o).not.toContain('correct-horse-test');
    expect(String(s)).toBe('[REDACTED]');
  });
});
