import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

const base = { CONSCRIBO_ACCOUNT: 'testvereniging', CONSCRIBO_USERNAME: 'api' };

describe('loadConfig', () => {
  it('applies defaults and is frozen', () => {
    const c = loadConfig(base);
    expect(c).toEqual({
      account: 'testvereniging',
      username: 'api',
      passwordFile: '/run/secrets/conscribo_password',
      enableWrites: false,
      enablePersonalData: false,
      apiVersion: '1.20260414',
      logLevel: 'info',
      baseUrl: 'https://api.secure.conscribo.nl/testvereniging/',
    });
    expect(Object.isFrozen(c)).toBe(true);
  });

  it.each(['true', 'TRUE', ' true '])('enables flag with %j', (v) => {
    const c = loadConfig({
      ...base,
      CONSCRIBO_ENABLE_WRITES: v,
      CONSCRIBO_ENABLE_PERSONAL_DATA: v,
    });
    expect(c.enableWrites).toBe(true);
    expect(c.enablePersonalData).toBe(true);
  });

  it.each(['false', '', ' FALSE '])('disables flag with %j', (v) => {
    expect(loadConfig({ ...base, CONSCRIBO_ENABLE_WRITES: v }).enableWrites).toBe(false);
  });

  it.each(['1', 'yes', 'ture', 'on'])('rejects flag value %j', (v) => {
    expect(() => loadConfig({ ...base, CONSCRIBO_ENABLE_WRITES: v })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, CONSCRIBO_ENABLE_PERSONAL_DATA: v })).toThrow(
      /"true" or "false"/,
    );
  });

  it.each(['../x', 'a/b', 'a.b', 'evil.com#', '', 'a'.repeat(64), '-abc', 'a b'])(
    'rejects account %j',
    (a) => {
      expect(() => loadConfig({ ...base, CONSCRIBO_ACCOUNT: a })).toThrow(ConfigError);
    },
  );

  it('accepts a 63 char account and names with - and _', () => {
    expect(loadConfig({ ...base, CONSCRIBO_ACCOUNT: 'a'.repeat(63) }).account).toHaveLength(63);
    expect(loadConfig({ ...base, CONSCRIBO_ACCOUNT: 'my_club-1' }).baseUrl).toBe(
      'https://api.secure.conscribo.nl/my_club-1/',
    );
  });

  it('lists all problems', () => {
    try {
      loadConfig({ CONSCRIBO_ENABLE_WRITES: 'yes', LOG_LEVEL: 'loud' });
      expect.unreachable();
    } catch (e) {
      const m = (e as Error).message;
      expect(m).toContain('CONSCRIBO_ACCOUNT');
      expect(m).toContain('CONSCRIBO_USERNAME');
      expect(m).toContain('CONSCRIBO_ENABLE_WRITES');
      expect(m).toContain('LOG_LEVEL');
    }
  });

  it('validates api version, username and log level', () => {
    expect(() => loadConfig({ ...base, CONSCRIBO_API_VERSION: '1.2026' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, CONSCRIBO_USERNAME: 'x'.repeat(201) })).toThrow(ConfigError);
    expect(loadConfig({ ...base, LOG_LEVEL: 'debug' }).logLevel).toBe('debug');
    expect(loadConfig({ ...base, CONSCRIBO_API_VERSION: '1.20300101' }).apiVersion).toBe(
      '1.20300101',
    );
  });
});
