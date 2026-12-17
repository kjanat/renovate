import { RE2 } from '@kjanat/re2-wasm';
import { CONFIG_VALIDATION } from '../constants/error-messages.ts';
import { regEx } from './regex.ts';

describe('util/regex', () => {
  it('uses RE2', () => {
    expect(regEx('foo')).toBeInstanceOf(RE2);
  });

  it('throws unsafe 2', () => {
    expect(() => regEx(`x++`)).toThrow(CONFIG_VALIDATION);
  });

  it('reuses flags from regex', () => {
    expect(regEx(/foo/i).flags).toBe('iu');
    expect(regEx(/foo/iu).flags).toBe('iu');
    expect(regEx(/foo/i, 'm').flags).toBe('mu');
    expect(regEx(/bar/i, '').flags).toBe('iu');
  });

  it('caches non-stateful regex', () => {
    expect(regEx('foo')).toBe(regEx('foo'));
    expect(regEx('foo', 'm')).toBe(regEx('foo', 'm'));
  });

  it('does not cache stateful regex', () => {
    expect(regEx('foo', 'g')).not.toBe(regEx('foo', 'g'));
    expect(regEx(/bar/g)).not.toBe(regEx(/bar/g));
    const pattern = regEx(/bar/g);
    expect(regEx(pattern)).not.toBe(regEx(pattern));
  });

  it('uses RegExp when RE2 is disabled', async () => {
    vi.stubEnv('RENOVATE_X_IGNORE_RE2', 'true');
    vi.resetModules();

    const regex = await import('./regex.ts');

    expect(regex.regexEngineStatus).toEqual({ type: 'ignored' });
    expect(regex.regEx('foo').flags).toBe('');
  });

  it('falls back to RegExp when WASM fails to load', async () => {
    const err = new Error('Failed to load WebAssembly');
    vi.resetModules();
    vi.doMock('@kjanat/re2-wasm', () => {
      throw err;
    });

    const regex = await import('./regex.ts');
    vi.doUnmock('@kjanat/re2-wasm');

    expect(regex.regexEngineStatus).toMatchObject({ type: 'unavailable' });
    expect(regex.regEx('foo')).toBeInstanceOf(RegExp);
  });
});
