import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import {
  PUBLIC_COMPUTER_ACTIONS,
  type ComputerService,
} from './computer-service.js';
import type { LiveSessions } from './live-session.js';
import type { ComputerAction } from '../shared/computer-types.js';
// Public, token-scoped view of the shared Discord computer. Mounted outside /api,
// so owner auth never applies; every request must carry a valid live token.
const csp =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
function secure(c: Context) {
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Content-Security-Policy', csp);
}
export function liveRoutes(
  computers: ComputerService,
  sessions: LiveSessions,
  now: () => number = Date.now,
) {
  const app = new Hono();
  // Which live-link holder took human control of each computer. OpenBot only
  // knows "human", so this keeps one Discord member from steering another's turn.
  const holders = new Map<string, { actorId: string; exp: number }>();
  app.use('*', async (c, next) => {
    secure(c);
    await next();
    secure(c);
  });
  app.use(
    '*',
    bodyLimit({
      maxSize: 32_000,
      onError: (c) => c.json({ error: 'Request is too large.' }, 413),
    }),
  );
  app.onError((error, c) =>
    c.json(
      {
        error:
          error instanceof z.ZodError
            ? 'Invalid request.'
            : error.message || 'Request failed.',
      },
      400,
    ),
  );
  app.get('/app.js', (c) =>
    c.body(liveScript, 200, {
      'Content-Type': 'text/javascript; charset=utf-8',
    }),
  );
  app.get('/:token', (c) =>
    sessions.verify(c.req.param('token'))
      ? c.html(livePage)
      : c.html(expiredPage, 404),
  );
  app.use('/:token/*', async (c, next) => {
    if (c.req.header('sec-fetch-site') === 'cross-site')
      return c.json({ error: 'Cross-site requests are not allowed.' }, 403);
    if (
      c.req.method === 'POST' &&
      !c.req.header('content-type')?.includes('application/json')
    )
      return c.json({ error: 'Use application/json.' }, 415);
    const session = sessions.verify(c.req.param('token') ?? '');
    if (!session)
      return c.json({ error: 'This live link has expired. Ask again.' }, 401);
    c.set('live' as never, session as never);
    await next();
  });
  const live = (c: Context) =>
    c.get('live' as never) as { dotId: string; actorId: string; exp: number };
  const dot = (c: Context) => live(c).dotId;
  const mine = (c: Context) => {
    const held = holders.get(dot(c));
    return !!held && held.actorId === live(c).actorId;
  };
  const busyElsewhere = (c: Context, humanHeld: boolean) => {
    const held = holders.get(dot(c));
    if (mine(c)) return false;
    // Owner takeover from the app, or another member's still-valid link.
    return humanHeld && (!held || held.exp > now());
  };
  app.get('/:token/status', async (c) => {
    const status = await computers.status(dot(c));
    const human = status.control?.holder === 'human';
    if (!human) holders.delete(dot(c));
    return c.json({
      state: status.state,
      holder: human
        ? mine(c)
          ? 'you'
          : 'someone'
        : status.control
          ? 'bot'
          : null,
      transitioning: status.control?.transitioning ?? false,
      expiresAt: live(c).exp,
    });
  });
  app.post('/:token/screenshot', async (c) =>
    c.json(
      await computers.action(
        dot(c),
        'screenshot',
        {},
        'public',
        c.req.raw.signal,
      ),
    ),
  );
  app.post('/:token/take', async (c) => {
    const status = await computers.status(dot(c));
    if (busyElsewhere(c, status.control?.holder === 'human'))
      return c.json({ error: 'Someone else has control right now.' }, 409);
    await computers.control(dot(c), 'take', 'public');
    holders.set(dot(c), { actorId: live(c).actorId, exp: live(c).exp });
    return c.json({ ok: true });
  });
  app.post('/:token/release', async (c) => {
    if (!mine(c))
      return c.json({ error: 'You don’t have control right now.' }, 409);
    await computers.control(dot(c), 'release', 'public');
    holders.delete(dot(c));
    return c.json({ ok: true });
  });
  app.post('/:token/action', async (c) => {
    const body = z
      .object({ action: z.string(), input: z.unknown() })
      .strict()
      .parse(await c.req.json());
    if (!PUBLIC_COMPUTER_ACTIONS.has(body.action as ComputerAction))
      return c.json({ error: 'That action is not available here.' }, 403);
    if (body.action.startsWith('human_') && !mine(c))
      return c.json({ error: 'Take control first.' }, 409);
    return c.json(
      await computers.action(
        dot(c),
        body.action as ComputerAction,
        body.input,
        'public',
        c.req.raw.signal,
      ),
    );
  });
  return app;
}
const style = `
:root{color-scheme:light dark;--bg:#f6f6f4;--fg:#1d1d1b;--muted:#6b6b66;--panel:#fff;--line:#deded8;--accent:#4f46e5;--accent-fg:#fff;--warn:#9a3412}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--fg:#ececea;--muted:#a3a39e;--panel:#1e1e1d;--line:#333331;--accent:#818cf8;--accent-fg:#111;--warn:#fdba74}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,sans-serif}
main{max-width:1100px;margin:0 auto;padding:16px}
header{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;justify-content:space-between;margin-bottom:12px}
h1{font-size:18px;margin:0}#state{color:var(--muted)}
.warn{color:var(--warn);font-size:13px;margin:0 0 12px}
#screen{display:block;width:100%;padding:0;border:1px solid var(--line);border-radius:8px;background:var(--panel);cursor:not-allowed;min-height:160px}
#screen.live{cursor:crosshair;outline:2px solid var(--accent)}#screen img{display:block;width:100%;height:auto;border-radius:7px}
.row{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
button,input{font:inherit;border-radius:6px;border:1px solid var(--line);background:var(--panel);color:var(--fg);padding:8px 12px}
button.primary{background:var(--accent);color:var(--accent-fg);border-color:var(--accent)}button:disabled{opacity:.5}
input{flex:1;min-width:0}#error{color:var(--warn);min-height:1.4em;margin:8px 0 0}`;
const livePage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Live Computer</title><style>${style}</style></head><body><main>
<header><h1>Live computer</h1><span id="state" role="status">Connecting…</span></header>
<p class="warn">This computer is shared with other people in the server. Don’t sign in or type passwords, payment details, or anything personal.</p>
<button id="screen" type="button" aria-label="Computer screen. Take control, then click to interact." disabled><img id="shot" alt="Live browser screen"></button>
<div class="row"><button id="take" class="primary" type="button">Take control</button><button id="up" type="button">Scroll up</button><button id="down" type="button">Scroll down</button>
<button data-key="Enter" type="button">Enter</button><button data-key="Tab" type="button">Tab</button><button data-key="Escape" type="button">Esc</button><button data-key="Backspace" type="button">Backspace</button></div>
<form id="typer" class="row"><input id="text" autocomplete="off" maxlength="2000" placeholder="Type into the focused field" aria-label="Text to type"><button type="submit">Type</button></form>
<p id="error" role="alert"></p></main><script src="/live/app.js"></script></body></html>`;
const expiredPage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link Expired</title><style>${style}</style></head><body><main><h1>This live link has expired</h1><p>Ask the bot in Discord for a new one.</p></main></body></html>`;
const liveScript = `(() => {
const token = location.pathname.split('/').filter(Boolean)[1];
const api = (path, body) => fetch('/live/' + token + '/' + path, body === undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(async (r) => { const v = await r.json().catch(() => ({})); if (!r.ok) throw new Error(v.error || 'Request failed.'); return v; });
const $ = (id) => document.getElementById(id);
let mine = false, screen, busy = false, expired = false;
const fail = (e) => { $('error').textContent = e instanceof Error ? e.message : String(e); if (/expired/.test($('error').textContent)) expired = true; };
const run = async (fn) => { if (busy) return; busy = true; $('error').textContent = ''; try { await fn(); await refresh(); } catch (e) { fail(e); } finally { busy = false; } };
async function refresh() {
  const s = await api('status');
  mine = s.holder === 'you';
  const left = Math.max(0, Math.round((s.expiresAt - Date.now()) / 60000));
  $('state').textContent = s.state !== 'running' ? 'Computer is offline' : (s.transitioning ? 'Switching control…' : mine ? 'You have control' : s.holder === 'someone' ? 'Someone else has control' : 'The bot has control') + ' · link expires in ' + left + ' min';
  $('take').textContent = mine ? 'Give control back' : 'Take control';
  $('take').disabled = s.state !== 'running' || s.holder === 'someone';
  $('screen').disabled = !mine; $('screen').classList.toggle('live', mine);
  if (s.state === 'running') { screen = await api('screenshot', {}); $('shot').src = 'data:image/png;base64,' + screen.base64; }
}
$('take').onclick = () => run(() => api(mine ? 'release' : 'take', {}));
$('screen').onclick = (ev) => { if (!mine || !screen) return; const r = ev.currentTarget.getBoundingClientRect();
  const x = Math.min(screen.width - 1, Math.max(0, Math.floor(((ev.clientX - r.left) / r.width) * screen.width)));
  const y = Math.min(screen.height - 1, Math.max(0, Math.floor(((ev.clientY - r.top) / r.height) * screen.height)));
  run(() => api('action', {action:'human_click', input:{x, y}})); };
$('up').onclick = () => run(() => api('action', {action:'human_scroll', input:{deltaY:-500}}));
$('down').onclick = () => run(() => api('action', {action:'human_scroll', input:{deltaY:500}}));
document.querySelectorAll('[data-key]').forEach((b) => { b.onclick = () => run(() => api('action', {action:'human_key', input:{key:b.dataset.key}})); });
$('typer').onsubmit = (ev) => { ev.preventDefault(); const text = $('text').value; if (!text) return; $('text').value = ''; run(() => api('action', {action:'human_type', input:{text}})); };
const loop = async () => { if (!document.hidden && !busy && !expired) { try { await refresh(); } catch (e) { fail(e); } } if (!expired) setTimeout(loop, 1500); };
loop();
})();`;
