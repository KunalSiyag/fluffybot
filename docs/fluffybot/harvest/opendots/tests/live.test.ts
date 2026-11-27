import { afterEach, expect, it, vi } from 'vitest';
import { LiveSessions } from '../src/server/live-session.js';
import { liveRoutes } from '../src/server/live-routes.js';
import { publicWebUrl } from '../src/server/url-guard.js';
import { ComputerService } from '../src/server/computer-service.js';
import { computerTools } from '../src/server/computer-tools.js';
import { WorkspaceStore } from '../src/server/workspace.js';

const stores: WorkspaceStore[] = [];
afterEach(() => {
  stores.splice(0).forEach((store) => store.close());
});

it('issues short-lived live links that reject tampering, other keys, and expiry', () => {
  let clock = 1_000;
  const sessions = new LiveSessions('secret', () => clock);
  const token = sessions.issue('public-dot', 'member');
  expect(sessions.verify(token)).toEqual({
    dotId: 'public-dot',
    actorId: 'member',
    exp: 1_000 + 15 * 60_000,
  });
  const [body, signature] = token.split('.');
  const forged = Buffer.from(
    JSON.stringify({ dotId: 'owner-dot', actorId: 'member', exp: 9e15 }),
  ).toString('base64url');
  expect(sessions.verify(`${forged}.${signature}`)).toBeNull();
  expect(sessions.verify(`${body}.${signature}x`)).toBeNull();
  expect(sessions.verify(`${token}.extra`)).toBeNull();
  expect(new LiveSessions('other', () => clock).verify(token)).toBeNull();
  clock += 15 * 60_000;
  expect(sessions.verify(token)).toBeNull();
});

it('only lets strangers steer the computer to public web addresses', () => {
  for (const url of [
    'https://example.com/page',
    'http://8.8.8.8/',
    'https://[2606:4700::1111]/',
  ])
    expect(publicWebUrl(url).href).toBeTruthy();
  for (const url of [
    'http://localhost:4310/api/state',
    'http://app.localhost/',
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://10.0.0.5/',
    'http://172.20.1.1/',
    'http://192.168.1.1/',
    'http://100.64.0.1/',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/',
    'http://[fd00::1]/',
    'http://[fe80::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://intranet/',
    'http://printer.local/',
    'http://metadata.google.internal/',
    'http://user:pass@example.com/',
    'file:///etc/passwd',
  ])
    expect(() => publicWebUrl(url), url).toThrow();
});

function routes() {
  const sessions = new LiveSessions('secret');
  let holder: 'bot' | 'human' = 'bot';
  const computers = {
    status: vi.fn(async () => ({
      configured: true,
      state: 'running',
      permissions: {},
      audit: [],
      control: { holder, transitioning: false },
    })),
    control: vi.fn(async (_id: string, verb: 'take' | 'release') => {
      holder = verb === 'take' ? 'human' : 'bot';
    }),
    action: vi.fn(async () => ({ ok: true })),
  };
  const app = liveRoutes(computers as unknown as ComputerService, sessions);
  const call = (token: string, path: string, body?: unknown) =>
    app.request(`/${token}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return {
    computers,
    app,
    call,
    alice: sessions.issue('public-dot', 'alice'),
    bob: sessions.issue('public-dot', 'bob'),
  };
}

it('serves the live page only for valid links, with locked-down headers', async () => {
  const f = routes();
  const page = await f.app.request(`/${f.alice}`);
  expect(page.status).toBe(200);
  expect(page.headers.get('content-security-policy')).toContain(
    "frame-ancestors 'none'",
  );
  expect(page.headers.get('referrer-policy')).toBe('no-referrer');
  expect(await page.text()).toContain('shared with other people');
  expect((await f.app.request('/not-a-token')).status).toBe(404);
  expect((await f.call('bad.token', '/status')).status).toBe(401);
  const script = await f.app.request('/app.js');
  expect(script.headers.get('content-type')).toContain('javascript');
});

it('limits live links to the screen and the controls of whoever took over', async () => {
  const f = routes();
  for (const action of ['files_list', 'exec', 'navigate', 'files_write'])
    expect(
      (await f.call(f.alice, '/action', { action, input: {} })).status,
      action,
    ).toBe(403);
  expect(
    (
      await f.call(f.alice, '/action', {
        action: 'human_click',
        input: { x: 1, y: 1 },
      })
    ).status,
  ).toBe(409);
  expect((await f.call(f.alice, '/take', {})).status).toBe(200);
  expect(f.computers.control).toHaveBeenLastCalledWith(
    'public-dot',
    'take',
    'public',
  );
  expect(await (await f.call(f.alice, '/status')).json()).toMatchObject({
    holder: 'you',
  });
  expect(await (await f.call(f.bob, '/status')).json()).toMatchObject({
    holder: 'someone',
  });
  expect((await f.call(f.bob, '/take', {})).status).toBe(409);
  expect((await f.call(f.bob, '/release', {})).status).toBe(409);
  expect(
    (
      await f.call(f.bob, '/action', {
        action: 'human_type',
        input: { text: 'x' },
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await f.call(f.alice, '/action', {
        action: 'human_click',
        input: { x: 1, y: 1 },
      })
    ).status,
  ).toBe(200);
  expect(f.computers.action).toHaveBeenLastCalledWith(
    'public-dot',
    'human_click',
    { x: 1, y: 1 },
    'public',
    expect.anything(),
  );
  expect((await f.call(f.alice, '/release', {})).status).toBe(200);
  expect((await f.call(f.bob, '/take', {})).status).toBe(200);
});

it('rejects cross-site and non-JSON live requests', async () => {
  const f = routes();
  const crossSite = await f.app.request(`/${f.alice}/take`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Sec-Fetch-Site': 'cross-site',
    },
    body: '{}',
  });
  expect(crossSite.status).toBe(403);
  const form = await f.app.request(`/${f.alice}/take`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: '{}',
  });
  expect(form.status).toBe(415);
});

it('keeps the public actor browser-only even when the Dot allows files and shell', async () => {
  const workspace = new WorkspaceStore(':memory:', 'owner');
  stores.push(workspace);
  const id = workspace.dots()[0].id;
  workspace.computers.patch(id, {
    enabled: true,
    browser: true,
    files: true,
    shell: true,
  });
  const transport = vi.fn<typeof fetch>();
  const service = new ComputerService(
    workspace,
    {
      baseUrl: 'https://example.com',
      voiceName: 'voice',
      slackUsers: [],
      runtimeUrl: 'http://localhost',
      computerSupervisorUrl: 'http://127.0.0.1:4312',
      computerSupervisorToken: 'supervisor-secret',
      computerToken: 'master-secret',
    },
    () => false,
    transport,
  );
  await expect(
    service.action(id, 'files_list', { path: '' }, 'public'),
  ).rejects.toThrow('Live links only allow');
  await expect(
    service.action(id, 'exec', { command: 'id' }, 'public'),
  ).rejects.toThrow('Live links only allow');
  expect(transport).not.toHaveBeenCalled();
  expect(workspace.computers.audit(id)[0]).toMatchObject({
    actor: 'public',
    outcome: 'failed',
  });
});

it('gives public turns browser-only computer tools that refuse private addresses', async () => {
  const action = vi.fn(async () => ({ ok: true }));
  const tools = computerTools(
    { action } as unknown as ComputerService,
    'public-dot',
    () => {},
    new AbortController().signal,
    { public: true },
  );
  const names = tools.map((tool) => tool.name);
  expect(names).toContain('computer_navigate');
  expect(names).toContain('computer_click');
  expect(names.some((name) => /exec|files/.test(name))).toBe(false);
  const navigate = tools.find((tool) => tool.name === 'computer_navigate')!;
  const run = navigate.execute as (input: unknown) => Promise<unknown>;
  await expect(
    run({ url: 'http://169.254.169.254/latest/meta-data' }),
  ).rejects.toThrow('blocked');
  expect(action).not.toHaveBeenCalled();
  await run({ url: 'https://example.com/' });
  expect(action).toHaveBeenCalledWith(
    'public-dot',
    'navigate',
    { url: 'https://example.com/' },
    'agent',
    expect.anything(),
  );
});
