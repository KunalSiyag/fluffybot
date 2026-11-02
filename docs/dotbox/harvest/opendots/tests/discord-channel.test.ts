import { afterEach, expect, it, vi } from 'vitest';
import type { RunAgentInput } from '@ag-ui/core';
import type {
  ChannelIdentityContext,
  IncomingMessage,
  Thread,
} from '@copilotkit/channels';
import { lastValueFrom, toArray } from 'rxjs';
import {
  discordHandlers,
  discordIdentity,
} from '../src/server/discord-channel.js';
import { DotAgent } from '../src/server/dot-agent.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { completion } from './fixtures/model-stream.js';

const config = {
  discordGuilds: ['guild'],
  discordOwners: ['boss'],
  discordRateLimit: 2,
};
const identity: ChannelIdentityContext = {
  provider: 'discord',
  tenant: { id: 'guild' },
  installation: { id: 'install' },
  actor: { id: 'stranger', kind: 'human' },
  conversation: { id: 'channel' },
  trigger: 'message',
  event: { id: 'event' },
  raw: null,
};
function message(actor: string, mentioned = true): IncomingMessage {
  return {
    text: 'Is this true?',
    user: { id: 'owner', name: 'Owner' },
    actor: { id: actor, kind: 'human' },
    ref: { id: 'message' },
    platform: 'discord',
    operation: {
      kind: 'created',
      mentioned,
      logicalMessageId: 'message',
      revisionId: '1',
    },
  };
}
function handlerFixture(paused = false) {
  let clock = 0;
  const thread = {
    runAgent: vi.fn<Thread['runAgent']>(async () => undefined),
    post: vi.fn<Thread['post']>(async () => ({ id: 'reply' })),
  };
  return {
    thread,
    advance: (ms: number) => (clock += ms),
    handlers: discordHandlers({
      config,
      ownerId: 'owner',
      paused: () => paused,
      report: vi.fn(),
      now: () => clock,
    }),
  };
}

it('answers anyone in allowlisted servers but only owners in DMs', () => {
  expect(discordIdentity(identity, config, 'owner')?.id).toBe('owner');
  expect(
    discordIdentity({ ...identity, tenant: { id: 'other' } }, config, 'owner'),
  ).toBeNull();
  expect(
    discordIdentity({ ...identity, tenant: { id: 'direct' } }, config, 'owner'),
  ).toBeNull();
  expect(
    discordIdentity(
      {
        ...identity,
        tenant: { id: 'direct' },
        actor: { id: 'boss', kind: 'human' },
      },
      config,
      'owner',
    )?.id,
  ).toBe('owner');
  expect(
    discordIdentity(
      { ...identity, actor: { id: 'bot', kind: 'bot' } },
      config,
      'owner',
    ),
  ).toBeNull();
});

it('runs public mentions, ignores unmentioned non-owner messages, and rate-limits per person', async () => {
  const f = handlerFixture();
  await f.handlers.message({ thread: f.thread, message: message('stranger') });
  expect(f.thread.runAgent).not.toHaveBeenCalled();
  await f.handlers.mention({ thread: f.thread, message: message('stranger') });
  await f.handlers.mention({ thread: f.thread, message: message('stranger') });
  await f.handlers.mention({ thread: f.thread, message: message('stranger') });
  expect(f.thread.runAgent).toHaveBeenCalledTimes(2);
  expect(f.thread.post).toHaveBeenLastCalledWith(
    expect.stringContaining('limit of 2 questions'),
  );
  await f.handlers.mention({ thread: f.thread, message: message('boss') });
  await f.handlers.mention({ thread: f.thread, message: message('boss') });
  await f.handlers.mention({ thread: f.thread, message: message('boss') });
  expect(f.thread.runAgent).toHaveBeenCalledTimes(5);
  f.advance(10 * 60_000 + 1);
  await f.handlers.mention({ thread: f.thread, message: message('stranger') });
  expect(f.thread.runAgent).toHaveBeenCalledTimes(6);
  await f.handlers.message({ thread: f.thread, message: message('boss') });
  expect(f.thread.runAgent).toHaveBeenCalledTimes(7);
});

it('replies without running the agent while paused', async () => {
  const f = handlerFixture(true);
  await f.handlers.mention({ thread: f.thread, message: message('stranger') });
  expect(f.thread.runAgent).not.toHaveBeenCalled();
  expect(f.thread.post).toHaveBeenCalledWith(expect.stringContaining('paused'));
});

const databases: Array<{ close(): void }> = [];
afterEach(() => {
  vi.restoreAllMocks();
  databases.splice(0).forEach((db) => db.close());
});
async function requestFor(actor: string, sharedComputer = false) {
  const store = new Store(':memory:');
  const workspace = new WorkspaceStore(':memory:', 'owner');
  databases.push(store, workspace);
  const dot = workspace.dots()[0];
  const agent = new DotAgent(
    store,
    workspace,
    {
      intelligenceKey: 'fixture',
      apiKey: 'fixture',
      model: 'custom-model',
      baseUrl: 'https://unused.invalid/v1',
      runtimeUrl: '',
      voiceName: 'marin',
      slackUsers: [],
      ...(sharedComputer
        ? {
            computerSupervisorUrl: 'http://127.0.0.1:4312',
            computerSupervisorToken: 'supervisor-secret',
            computerToken: 'master-secret',
          }
        : {}),
    },
    dot.id,
    true,
    undefined,
    {
      platform: 'discord',
      owners: ['boss'],
      ...(sharedComputer
        ? {
            computer: {
              dotId: 'public-dot',
              link: (id: string) => `https://bot.example/live/${id}`,
            },
          }
        : {}),
    },
  );
  const network = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(completion({ role: 'assistant', content: 'Nope.' }));
  const input: RunAgentInput = {
    threadId: '123456789',
    runId: 'run',
    state: {},
    context: [],
    messages: [{ id: 'user', role: 'user', content: 'Is this true?' }],
    tools: [],
    forwardedProps: {
      channelActor: { id: actor, kind: 'human', platform: 'discord' },
    },
  };
  await lastValueFrom(agent.run(input).pipe(toArray()));
  expect(workspace.requireThread('123456789').title).toBe(
    'Discord conversation',
  );
  const request = JSON.parse(String(network.mock.lastCall?.[1]?.body));
  return {
    prompt: JSON.stringify(request.messages),
    tools: ((request.tools ?? []) as Array<{ function: { name: string } }>).map(
      (tool) => tool.function.name,
    ),
  };
}

it('gives public Discord members a research-only reply bot and owners full tools', async () => {
  const stranger = await requestFor('stranger');
  expect(stranger.prompt).toContain('public Discord server');
  expect(stranger.tools).not.toContain('create_space_page');
  expect(stranger.tools.some((name) => name.startsWith('computer'))).toBe(
    false,
  );
  const boss = await requestFor('boss');
  expect(boss.prompt).not.toContain('public Discord server');
  expect(boss.tools).toContain('create_space_page');
});

it('lets public members use the shared computer and request a live link when configured', async () => {
  const stranger = await requestFor('stranger', true);
  expect(stranger.tools).toEqual(
    expect.arrayContaining([
      'computer_navigate',
      'computer_snapshot',
      'share_live_screen',
    ]),
  );
  expect(stranger.tools).not.toContain('computer_exec');
  expect(stranger.tools.some((name) => name.startsWith('computer_files'))).toBe(
    false,
  );
  expect(stranger.prompt).toContain('shared with the whole server');
  const boss = await requestFor('boss', true);
  expect(boss.tools).not.toContain('share_live_screen');
  expect(boss.tools).toContain('computer_exec');
});
