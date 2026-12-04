import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const BASE = 'https://www.conscribo.nl/APIDocs/OpenApi/';
const ROOT_FILE = 'ConscriboAPI.yaml';
const SPEC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'spec');
const TIMEOUT_MS = 30_000;

/** Collect every $ref string that points at a relative file (not a local `#` ref). */
function collectRefs(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, out);
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') {
        if (!value.startsWith('#')) out.add(value.split('#')[0] ?? '');
      } else {
        collectRefs(value, out);
      }
    }
  }
}

function assertAllowed(url: URL): void {
  if (url.protocol !== 'https:' || !url.href.startsWith(BASE)) {
    throw new Error(`Refusing URL outside ${BASE}: ${url.href}`);
  }
}

function localPath(url: URL): string {
  const rel = decodeURIComponent(url.href.slice(BASE.length));
  const target = path.resolve(SPEC_DIR, rel);
  if (rel === '' || !target.startsWith(SPEC_DIR + path.sep)) {
    throw new Error(`Refusing path escaping spec/: ${rel}`);
  }
  return target;
}

async function download(url: URL): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status !== 200) {
    throw new Error(`GET ${url.href} failed: HTTP ${String(res.status)}`);
  }
  return res.text();
}

async function main(): Promise<void> {
  const queue: URL[] = [new URL(ROOT_FILE, BASE)];
  const seen = new Set<string>();
  const written: string[] = [];

  while (queue.length > 0) {
    const url = queue.shift();
    if (url === undefined || seen.has(url.href)) continue;
    seen.add(url.href);
    assertAllowed(url);
    const target = localPath(url);

    const text = await download(url);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text, 'utf8');
    written.push(path.relative(SPEC_DIR, target));

    const refs = new Set<string>();
    collectRefs(parse(text), refs);
    for (const ref of refs) {
      if (ref === '') continue;
      const next = new URL(ref, url);
      next.hash = '';
      assertAllowed(next);
      queue.push(next);
    }
  }

  console.error(`Wrote ${String(written.length)} files under spec/:`);
  for (const f of written.sort()) console.error(`  ${f}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
