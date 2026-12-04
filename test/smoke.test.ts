import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { runSmoke } from '../src/smoke.js';
import {
  PASSWORD,
  SESSION_ID,
  apiError,
  loginOk,
  scriptedServer,
  silentLogger,
} from './helpers.js';

let passwordFile: string;

beforeEach(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'conscribo-smoke-'));
  passwordFile = path.join(dir, 'password');
  await writeFile(passwordFile, `${PASSWORD}\n`, { mode: 0o600 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const env = () => ({
  CONSCRIBO_ACCOUNT: 'testvereniging',
  CONSCRIBO_USERNAME: 'api',
  CONSCRIBO_PASSWORD_FILE: passwordFile,
});

describe('smoke', () => {
  it('logs in, calls GET sessions/ and prints only status and counts', async () => {
    const srv = scriptedServer((r) =>
      r.path === 'sessions/' && r.method === 'POST'
        ? loginOk()
        : {
            status: 200,
            body: { userDisplayName: 'Jan Testpersoon', secsToLogout: 1800, status: 200 },
          },
    );
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });

    const app = createApp({ env: env(), fetchImpl: srv.fetchImpl, logger: silentLogger });
    const code = await runSmoke(app);

    expect(code).toBe(0);
    expect(srv.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST sessions/',
      'GET sessions/',
    ]);
    expect(srv.requests[0]?.body).toEqual({ userName: 'api', passPhrase: PASSWORD });
    const out = lines.join('\n');
    expect(out).toContain('secsToLogout=1800');
    expect(out).not.toContain('Jan Testpersoon');
    expect(out).not.toContain(PASSWORD);
    expect(out).not.toContain(SESSION_ID);
  });

  it('stops after an AUTH error and returns exit code 1', async () => {
    const srv = scriptedServer(() => apiError('AUTH/INVALID_USER_PASS'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createApp({ env: env(), fetchImpl: srv.fetchImpl, logger: silentLogger });
    expect(await runSmoke(app)).toBe(1);
    expect(srv.requests).toHaveLength(1);
  });
});
