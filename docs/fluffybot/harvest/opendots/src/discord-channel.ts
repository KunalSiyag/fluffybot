import {
  createChannel,
  type ChannelIdentityContext,
  type IncomingMessage,
  type Thread,
} from '@copilotkit/channels';
import { discord } from '@copilotkit/channels/discord';
import type { PlatformConfig } from './platform-config.js';
import { reportChannelFailure, safeFailure } from './slack-channel.js';

type DiscordConfig = Pick<
  PlatformConfig,
  'discordGuilds' | 'discordOwners' | 'discordRateLimit'
>;
type Report = (operation: string, errors: string[]) => void;
type Turn = {
  thread: Pick<Thread, 'runAgent' | 'post'>;
  message: IncomingMessage;
};
const RATE_WINDOW_MS = 10 * 60_000;
// Public mentions run as the workspace owner's conversation store, like Slack, but
// only in allowlisted servers. DMs (tenant "direct") are owner-only.
export function discordIdentity(
  context: ChannelIdentityContext,
  config: DiscordConfig,
  ownerId: string,
) {
  if (context.provider !== 'discord' || context.actor.kind !== 'human')
    return null;
  const direct = context.tenant.id === 'direct';
  const guilds = config.discordGuilds ?? [];
  if (direct && !(config.discordOwners ?? []).includes(context.actor.id))
    return null;
  if (!direct && guilds.length && !guilds.includes(context.tenant.id))
    return null;
  return { id: ownerId, name: 'OpenDots owner' };
}
export function discordHandlers(options: {
  config: DiscordConfig;
  ownerId: string;
  paused: () => boolean;
  report?: Report;
  now?: () => number;
}) {
  const report = options.report ?? reportChannelFailure;
  const now = options.now ?? Date.now;
  const recent = new Map<string, number[]>();
  const eligible = ({ message }: Turn) =>
    message.platform === 'discord' &&
    message.user?.id === options.ownerId &&
    message.actor.kind === 'human' &&
    (message.operation?.kind ?? 'created') === 'created';
  const owner = (message: IncomingMessage) =>
    (options.config.discordOwners ?? []).includes(message.actor.id);
  // Per-person sliding window so one member can't drain GMI credits for a server.
  function limited(actorId: string) {
    const limit = options.config.discordRateLimit;
    if (!limit) return false;
    const since = now() - RATE_WINDOW_MS;
    const hits = (recent.get(actorId) ?? []).filter((at) => at > since);
    if (hits.length >= limit) {
      recent.set(actorId, hits);
      return true;
    }
    hits.push(now());
    recent.set(actorId, hits);
    return false;
  }
  async function run(turn: Turn) {
    if (options.paused()) {
      await post(turn.thread, 'I’m paused right now. Try again later.');
      return;
    }
    if (!owner(turn.message) && limited(turn.message.actor.id)) {
      await post(
        turn.thread,
        `You’ve hit my limit of ${options.config.discordRateLimit} questions per 10 minutes. Try again shortly.`,
      );
      return;
    }
    try {
      await turn.thread.runAgent();
    } catch (error) {
      const runError = safeFailure(error);
      report('Discord agent run failed', [runError]);
      await post(
        turn.thread,
        'I couldn’t complete that one. Please try again in a moment.',
      );
    }
  }
  async function post(thread: Turn['thread'], text: string) {
    try {
      await thread.post(text);
    } catch (error) {
      report('Discord reply failed', [safeFailure(error)]);
    }
  }
  return {
    async mention(turn: Turn) {
      if (!eligible(turn)) return;
      await run(turn);
    },
    // Unmentioned guild chatter is ignored, Grok-style; only owner DMs reach here.
    async message(turn: Turn) {
      if (!eligible(turn) || !owner(turn.message)) return;
      await run(turn);
    },
  };
}
export function createDiscordChannel(options: {
  botToken: string;
  appId: string;
  agent: NonNullable<Parameters<typeof createChannel>[0]['agent']>;
  config: DiscordConfig;
  ownerId: string;
  paused: () => boolean;
}) {
  const channel = createChannel({
    name: 'discord',
    adapters: [discord({ botToken: options.botToken, appId: options.appId })],
    agent: options.agent,
    identifyUser: (context) =>
      discordIdentity(context, options.config, options.ownerId),
    store: { concurrency: 'serial' },
  });
  const handlers = discordHandlers(options);
  channel.onMention(handlers.mention);
  channel.onMessage(handlers.message);
  return channel;
}
