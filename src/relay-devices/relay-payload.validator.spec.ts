import { validateRelayPayload } from './relay-payload.validator';

const good = () => ({
  aps: {
    alert: { title: 'New activity' },
    'mutable-content': 1,
    sound: 'default',
    'thread-id': 'cam-1',
    'interruption-level': 'active',
    badge: 2,
  },
  e: 'opaque-envelope',
  a: 'x',
  n: 'y',
});

describe('validateRelayPayload', () => {
  it('accepts the neutral envelope', () => {
    expect(validateRelayPayload(good())).toEqual([]);
  });

  it('accepts a neutral alert body', () => {
    const p = good();
    (p.aps.alert as Record<string, unknown>).body =
      'New notification, open the app to see it';
    expect(validateRelayPayload(p)).toEqual([]);
  });

  it('accepts an alert body of exactly the limit', () => {
    const p = good();
    (p.aps.alert as Record<string, unknown>).body = 'x'.repeat(120);
    expect(validateRelayPayload(p)).toEqual([]);
  });

  it.each([
    ['no envelope', (p: any) => delete p.e],
    ['empty envelope', (p: any) => (p.e = '')],
    ['no mutable-content', (p: any) => delete p.aps['mutable-content']],
    ['mutable-content 0', (p: any) => (p.aps['mutable-content'] = 0)],
    ['empty alert body', (p: any) => (p.aps.alert.body = '')],
    ['long alert body', (p: any) => (p.aps.alert.body = 'x'.repeat(121))],
    ['non-string alert body', (p: any) => (p.aps.alert.body = 42)],
    ['unknown alert key', (p: any) => (p.aps.alert.subtitle = 'spam')],
    ['alert as plain string', (p: any) => (p.aps.alert = 'spam')],
    ['long title', (p: any) => (p.aps.alert.title = 'x'.repeat(65))],
    ['unknown aps key', (p: any) => (p.aps['content-available'] = 1)],
    ['critical level', (p: any) => (p.aps['interruption-level'] = 'critical')],
    ['unknown root key', (p: any) => (p.tit = 'Hello')],
    ['negative badge', (p: any) => (p.aps.badge = -1)],
    ['non-string a', (p: any) => (p.a = { x: 1 })],
  ])('refuses %s', (_name, mutate) => {
    const p = good();
    mutate(p);
    expect(validateRelayPayload(p).length).toBeGreaterThan(0);
  });

  it('accepts a sealing-key fingerprint at the root', () => {
    expect(validateRelayPayload({ ...good(), f: 'ab12cd34ef56' })).toEqual([]);
  });

  it.each([
    ['non-string f', (p: any) => (p.f = 12)],
    ['empty f', (p: any) => (p.f = '')],
    ['long f', (p: any) => (p.f = 'x'.repeat(129))],
  ])('refuses %s', (_name, mutate) => {
    const p = good();
    mutate(p);
    expect(validateRelayPayload(p).length).toBeGreaterThan(0);
  });

  it('refuses a payload over 4096 bytes', () => {
    const p = good();
    p.e = 'x'.repeat(5000);
    expect(validateRelayPayload(p)).toContain('payload exceeds 4096 bytes');
  });

  it('refuses non-objects', () => {
    expect(validateRelayPayload('x')).toHaveLength(1);
    expect(validateRelayPayload(null)).toHaveLength(1);
    expect(validateRelayPayload([])).toHaveLength(1);
  });

  describe('voip pushType', () => {
    const voip = () => ({ e: 'opaque-envelope', n: 'call-1', f: 'fp-1' });

    it('accepts a call push without aps', () => {
      expect(validateRelayPayload(voip(), 'voip')).toEqual([]);
    });

    it('refuses aps on a voip push', () => {
      expect(
        validateRelayPayload({ ...voip(), aps: good().aps }, 'voip'),
      ).toEqual(expect.arrayContaining([expect.stringMatching(/aps/)]));
    });

    it.each(['e', 'n', 'f'])('refuses a voip push without %s', (key) => {
      const p: Record<string, unknown> = voip();
      delete p[key];
      expect(validateRelayPayload(p, 'voip')).not.toEqual([]);
    });

    it('keeps the size and root-key limits', () => {
      expect(
        validateRelayPayload({ ...voip(), e: 'x'.repeat(5000) }, 'voip'),
      ).not.toEqual([]);
      expect(validateRelayPayload({ ...voip(), z: 1 }, 'voip')).not.toEqual([]);
    });

    it('refuses an unknown pushType and keeps alert unchanged', () => {
      expect(validateRelayPayload(good(), 'background')).not.toEqual([]);
      expect(validateRelayPayload(good(), 'alert')).toEqual([]);
      expect(validateRelayPayload(voip(), 'alert')).not.toEqual([]);
      expect(validateRelayPayload(voip())).not.toEqual([]);
    });
  });

  describe('widgets push (planning#1443)', () => {
    const widgets = () => ({ aps: { 'content-changed': true } });

    it('accepts exactly {aps:{content-changed:true}}', () => {
      expect(validateRelayPayload(widgets(), 'widgets')).toEqual([]);
    });

    it.each([
      ['an envelope root key', (p: any) => (p.e = 'x')],
      ['an unknown root key', (p: any) => (p.z = 1)],
      ['an extra aps key', (p: any) => (p.aps['mutable-content'] = 1)],
      ['an alert', (p: any) => (p.aps.alert = { title: 'x' })],
      ['content-changed 1', (p: any) => (p.aps['content-changed'] = 1)],
      ['content-changed false', (p: any) => (p.aps['content-changed'] = false)],
      [
        'content-changed "true"',
        (p: any) => (p.aps['content-changed'] = 'true'),
      ],
      ['no content-changed', (p: any) => delete p.aps['content-changed']],
      ['no aps', (p: any) => delete p.aps],
      ['aps not an object', (p: any) => (p.aps = true)],
    ])('refuses %s', (_name, mutate) => {
      const p = widgets();
      mutate(p);
      expect(validateRelayPayload(p, 'widgets')).not.toEqual([]);
    });

    it('refuses a non-object payload, and the widgets body on the other types', () => {
      expect(validateRelayPayload(null, 'widgets')).not.toEqual([]);
      expect(validateRelayPayload(widgets())).not.toEqual([]);
      expect(validateRelayPayload(widgets(), 'alert')).not.toEqual([]);
      expect(validateRelayPayload(widgets(), 'voip')).not.toEqual([]);
    });
  });
});
