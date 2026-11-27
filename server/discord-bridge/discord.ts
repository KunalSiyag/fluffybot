// Discord wiring for the FluffyBot bridge: mentions, DMs and replies in a FluffyBot thread become FluffyBot requests; approval
// cards become buttons only owners can press; slash commands steer the conversation from a phone.
import { randomBytes } from "node:crypto";

import {
  ApplicationCommandOptionType,
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  Partials,
  REST,
  Routes,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Message,
  type MessageCreateOptions,
  type SendableChannels,
} from "discord.js";

import type { BridgeConfig } from "./config.ts";
import type { FluffyBotApi } from "./fluffybot-api.ts";
import type { AccessPolicy, Audience } from "./policy.ts";
import { followRequest, outgoingText, sendIdFor, type Outcome, type PendingCard, type Picture, type Progress, type Sink } from "./relay.ts";
import { answeredCard, cardMessage, finishedEmbed, noticeEmbed, progressEmbed, replyMessages, type ButtonAction } from "./render.ts";
import type { ComputerMode, Link, LinkStore } from "./state.ts";

const BUTTON_PREFIX = "dbx:";
const EDIT_EVERY_MS = 2_500;
const TYPING_EVERY_MS = 8_000;
/** Requests followed at once, per audience; a public user gets one at a time. */
const MAX_FOLLOWING = { owner: 8, public: 6 } as const;

export const SLASH_COMMANDS = [
  {
    name: "ask",
    description: "Ask FluffyBot to do something. Starts a new thread.",
    options: [
      { name: "prompt", description: "What should FluffyBot do?", type: ApplicationCommandOptionType.String, required: true, max_length: 1800 },
      { name: "desktop", description: "Use desktop control (accessibility tree) instead of screenshots", type: ApplicationCommandOptionType.Boolean },
    ],
  },
  { name: "new", description: "Start a fresh FluffyBot conversation in this thread." },
  { name: "stop", description: "Stop what FluffyBot is doing in this thread." },
  {
    name: "mode",
    description: "How FluffyBot controls its computer in this thread.",
    options: [{
      name: "control", description: "screen: screenshots and clicks. desktop: accessibility tree.", type: ApplicationCommandOptionType.String, required: true,
      choices: [{ name: "screen (default)", value: "pixel" }, { name: "desktop", value: "desktop" }],
    }],
  },
  { name: "screen", description: "Show what's on FluffyBot's computer right now." },
  { name: "status", description: "Which FluffyBot conversation this thread is linked to." },
] as const;

export interface BridgeDeps {
  config: BridgeConfig;
  api: FluffyBotApi;
  policy: AccessPolicy;
  links: LinkStore;
  log?: (line: string, detail?: Record<string, unknown>) => void;
}

const titleFrom = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return (line.length > 90 ? `${line.slice(0, 89)}…` : line) || "FluffyBot";
};

export function stripMention(text: string, botUserId: string): string {
  return text.replace(new RegExp(`<@!?${botUserId}>`, "g"), " ").replace(/\s+/g, " ").trim();
}

/** A Discord channel as a Sink: one progress message edited in place, cards with buttons, replies, a final state. */
class ChannelSink implements Sink {
  private progressMessage: Message | undefined;
  private pending: Progress | undefined;
  private lastEdit = 0;
  private timer: NodeJS.Timeout | undefined;
  private typing: NodeJS.Timeout | undefined;
  private readonly started = Date.now();
  private readonly channel: SendableChannels;
  private readonly mode: ComputerMode;
  private readonly registerCard: (card: PendingCard) => MessageCreateOptions;
  private readonly replyTo: Message | undefined;

  constructor(channel: SendableChannels, mode: ComputerMode, registerCard: (card: PendingCard) => MessageCreateOptions, replyTo?: Message) {
    this.channel = channel;
    this.mode = mode;
    this.registerCard = registerCard;
    this.replyTo = replyTo;
    void this.channel.sendTyping().catch(() => undefined);
    this.typing = setInterval(() => void this.channel.sendTyping().catch(() => undefined), TYPING_EVERY_MS);
  }

  async progress(progress: Progress) {
    this.pending = progress;
    const wait = this.lastEdit + EDIT_EVERY_MS - Date.now();
    if (wait <= 0) return this.flush();
    this.timer ??= setTimeout(() => void this.flush(), wait);
  }

  private async flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const progress = this.pending;
    if (!progress) return;
    this.pending = undefined;
    this.lastEdit = Date.now();
    const payload = { embeds: [progressEmbed(progress, this.mode)] };
    try {
      if (this.progressMessage) await this.progressMessage.edit(payload);
      else if (this.replyTo) this.progressMessage = await this.replyTo.reply({ ...payload, allowedMentions: { repliedUser: false } });
      else this.progressMessage = await this.channel.send(payload);
    } catch {
      // A deleted progress message is not worth failing the request over.
    }
  }

  async card(card: PendingCard) {
    await this.channel.send(this.registerCard(card));
  }

  async reply(text: string, pictures: Picture[]) {
    for (const message of replyMessages(text, pictures)) await this.channel.send(message);
  }

  async finished(outcome: Outcome, note?: string) {
    clearTimeout(this.timer);
    clearInterval(this.typing);
    this.pending = undefined;
    const payload = { embeds: [finishedEmbed(outcome, Date.now() - this.started, note, this.mode)] };
    try {
      if (this.progressMessage) await this.progressMessage.edit(payload);
      else if (outcome !== "done") await this.channel.send(payload);
    } catch {
      // As above.
    }
  }

  close() {
    clearTimeout(this.timer);
    clearInterval(this.typing);
  }
}

export function createDiscordBridge(deps: BridgeDeps) {
  const { config, api, policy, links } = deps;
  const log = deps.log ?? (() => undefined);
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.DirectMessages],
    partials: [Partials.Channel],
  });
  /** Button key -> what it does. In memory: after a restart, old buttons say to answer in FluffyBot instead. */
  const buttons = new Map<string, ButtonAction>();
  /** Discord thread id -> requests being followed, so /stop can end them. */
  const following = new Map<string, Set<AbortController>>();
  const active = { owner: 0, public: 0 };
  const publicUsersBusy = new Set<string>();

  const registerCard = (card: PendingCard): MessageCreateOptions => {
    const keys: string[] = [];
    const { payload, actions } = cardMessage(card, (index) => {
      const key = `${BUTTON_PREFIX}${randomBytes(9).toString("base64url")}`;
      keys[index] = key;
      return key;
    });
    actions.forEach((action, index) => buttons.set(keys[index]!, action));
    if (buttons.size > 5_000) for (const key of [...buttons.keys()].slice(0, 1_000)) buttons.delete(key);
    return payload;
  };

  /** Why this request can't start now, or null. Public load is bounded so mentions can't storm the server. */
  function capacityRefusal(audience: Audience, userId: string): string | null {
    if (audience === "public" && publicUsersBusy.has(userId)) return "I'm still on your last request. Ask again when it's done.";
    if (active[audience] >= MAX_FOLLOWING[audience]) return "I'm busy with other requests right now. Try again in a minute.";
    return null;
  }

  /** Sends one message into the linked conversation and follows it in `channel`. */
  async function run(discordId: string, link: Link, channel: SendableChannels, text: string, source: string, userId: string, replyTo?: Message) {
    const refused = capacityRefusal(link.audience, userId);
    if (refused) {
      await (replyTo ? replyTo.reply({ embeds: [noticeEmbed(refused, "warn")], allowedMentions: { repliedUser: false } }) : channel.send({ embeds: [noticeEmbed(refused, "warn")] }));
      return;
    }
    active[link.audience] += 1;
    if (link.audience === "public") publicUsersBusy.add(userId);
    const sendId = sendIdFor(source);
    const sink = new ChannelSink(channel, link.mode, registerCard, replyTo);
    const controller = new AbortController();
    const set = following.get(discordId) ?? new Set();
    set.add(controller);
    following.set(discordId, set);
    try {
      await api.send(link.botId, link.threadId, outgoingText(text, link.mode), sendId);
      await followRequest(api, { botId: link.botId, threadId: link.threadId, sendId }, sink, {
        pollMs: config.pollMs, followMs: config.followMs, signal: controller.signal,
      });
    } catch (error) {
      log("request failed", { error: error instanceof Error ? error.message : String(error) });
      await sink.finished("failed", error instanceof Error ? error.message : "Something went wrong talking to FluffyBot.");
    } finally {
      sink.close();
      set.delete(controller);
      if (!set.size) following.delete(discordId);
      active[link.audience] -= 1;
      if (link.audience === "public") publicUsersBusy.delete(userId);
    }
  }

  /** A new FluffyBot conversation; `keep` false answers once without linking the Discord channel to it. */
  async function newLink(discordId: string, botId: string, audience: Audience, title: string, mode: ComputerMode, createdBy: string, keep = true): Promise<Link> {
    const { threadId } = await api.createTask(botId, title);
    // Only owners steer the computer; the public bot never gets desktop control.
    const link: Link = { botId, threadId, audience, mode: audience === "owner" ? mode : "pixel", createdAt: Date.now(), createdBy };
    if (keep) links.set(discordId, link);
    return link;
  }

  async function onMessage(message: Message) {
    if (message.author.bot || !client.user) return;
    const dm = message.channel.type === ChannelType.DM;
    const existing = links.get(message.channelId);
    const mentioned = message.mentions.users.has(client.user.id);
    if (!dm && !existing && !mentioned) return;
    const admission = policy.admit({ userId: message.author.id, guildId: message.guildId, isBot: message.author.bot });
    if (!admission.ok) {
      if (admission.reason === "refused" && (mentioned || dm)) await message.reply({ embeds: [noticeEmbed(admission.message, "warn")], allowedMentions: { repliedUser: false } });
      return;
    }
    // A thread an owner's computer bot works in is the owners' alone.
    if (existing && existing.audience === "owner" && admission.audience !== "owner") return;
    const typed = stripMention(message.content, client.user.id);
    const text = admission.audience === "owner" ? typed : typed.replace(/^!desktop\b\s*/i, "");
    if (!text) {
      await message.reply({ embeds: [noticeEmbed("Tell me what to do, for example: `@FluffyBot find the cheapest flight to Goa next Friday`.")], allowedMentions: { repliedUser: false } });
      return;
    }
    // An owner DM of just "pair" mints a web-app sign-in code instead of starting a conversation.
    if (dm && admission.audience === "owner" && /^pair$/i.test(text)) {
      try {
        const pairing = await api.mintPairingCode("discord owner");
        const where = pairing.url
          ? `Open ${pairing.url} — or in the desktop app, Settings → Connect to a server.`
          : "Open your server's /pair page and type it there, or in the desktop app, Settings → Connect to a server.";
        await message.reply({ embeds: [noticeEmbed(`Web app sign-in code: \`${pairing.code}\` — single use, expires ${new Date(pairing.expiresAt).toLocaleTimeString()}. ${where}`)], allowedMentions: { repliedUser: false } });
      } catch (error) {
        await message.reply({ embeds: [noticeEmbed(`I could not mint a sign-in code: ${error instanceof Error ? error.message : String(error)}`, "warn")], allowedMentions: { repliedUser: false } });
      }
      return;
    }
    const desktop = /^!desktop\b/i.test(text);
    const mode: ComputerMode = desktop ? "desktop" : "pixel";

    const userId = message.author.id;
    if (existing) return run(message.channelId, existing, message.channel as SendableChannels, text, message.id, userId);
    if (dm) {
      const link = await newLink(message.channelId, admission.botId, admission.audience, titleFrom(text), mode, userId);
      return run(message.channelId, link, message.channel as SendableChannels, text, message.id, userId, message);
    }
    // A mention in a channel: answer in a thread of its own, like a reply under a post. Where no thread can be opened
    // (already in a thread, a forum post, no permission) answer once in place and link nothing, so the rest of that
    // channel's talk never reaches FluffyBot.
    const thread = await message.startThread({ name: titleFrom(text).slice(0, 95), autoArchiveDuration: 1440 }).catch(() => null);
    const link = await newLink(thread?.id ?? message.channelId, admission.botId, admission.audience, titleFrom(text), mode, userId, Boolean(thread));
    return run(thread?.id ?? message.channelId, link, (thread ?? message.channel) as SendableChannels, text, message.id, userId, thread ? undefined : message);
  }

  async function onButton(interaction: ButtonInteraction) {
    const action = buttons.get(interaction.customId);
    if (!action) {
      await interaction.reply({ content: "This card is no longer live here. Answer it in the FluffyBot app.", flags: MessageFlags.Ephemeral });
      return;
    }
    if (!policy.isOwner(interaction.user.id)) {
      await interaction.reply({ content: "Only FluffyBot's owners can answer this.", flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferUpdate();
    try {
      await api.respond(action.threadId, { requestId: action.requestId, behavior: action.behavior, ...(action.message ? { message: action.message } : {}) });
      for (const [key, other] of buttons) if (other.requestId === action.requestId) buttons.delete(key);
      const embed = interaction.message.embeds[0];
      if (embed) await interaction.editReply(answeredCard(embed, action.label, interaction.user.displayName));
    } catch (error) {
      await interaction.followUp({ content: `Couldn't send that: ${error instanceof Error ? error.message : "unknown error"}`, flags: MessageFlags.Ephemeral });
    }
  }

  async function onCommand(interaction: ChatInputCommandInteraction) {
    const owner = policy.isOwner(interaction.user.id);
    const here = interaction.channelId;
    const link = links.get(here);
    const say = (text: string, tone: "info" | "warn" = "info") => interaction.reply({ embeds: [noticeEmbed(text, tone)], flags: MessageFlags.Ephemeral });

    if (interaction.commandName === "ask") {
      const admission = policy.admit({ userId: interaction.user.id, guildId: interaction.guildId, isBot: false });
      if (!admission.ok) return say(admission.reason === "refused" ? admission.message : "Not here.", "warn");
      if (link && link.audience === "owner" && admission.audience !== "owner") return say("Only FluffyBot's owners can do that here.", "warn");
      const prompt = admission.audience === "owner" ? interaction.options.getString("prompt", true) : interaction.options.getString("prompt", true).replace(/^!desktop\b\s*/i, "");
      const mode: ComputerMode = interaction.options.getBoolean("desktop") && admission.audience === "owner" ? "desktop" : "pixel";
      const response = await interaction.reply({ content: `> ${prompt.slice(0, 1800)}`, allowedMentions: { parse: [] }, withResponse: true });
      const channel = interaction.channel as SendableChannels | null;
      if (!channel) return;
      // In a FluffyBot thread, /ask continues it; it never re-points a thread at another bot.
      if (link) return run(here, mode === "desktop" ? { ...link, mode } : link, channel, prompt, interaction.id, interaction.user.id);
      const opener = response.resource?.message;
      const thread = opener && interaction.channel?.type === ChannelType.GuildText
        ? await opener.startThread({ name: titleFrom(prompt).slice(0, 95), autoArchiveDuration: 1440 }).catch(() => null)
        : null;
      const created = await newLink(thread?.id ?? here, admission.botId, admission.audience, titleFrom(prompt), mode, interaction.user.id, Boolean(thread));
      return run(thread?.id ?? here, created, thread ?? channel, prompt, interaction.id, interaction.user.id);
    }
    if (!link) return say("This channel isn't a FluffyBot thread. Start one with `/ask` or by mentioning me.");
    if (link.audience === "owner" && !owner) return say("Only FluffyBot's owners can do that here.", "warn");
    // In a public thread, only an owner or the person who opened it may reset or stop it, within their rate limit.
    if (!owner && (interaction.commandName === "new" || interaction.commandName === "stop")) {
      if (link.createdBy !== interaction.user.id) return say("Only the person who started this thread can do that.", "warn");
      const admission = policy.admit({ userId: interaction.user.id, guildId: interaction.guildId, isBot: false });
      if (!admission.ok) return say(admission.reason === "refused" ? admission.message : "Not here.", "warn");
    }

    switch (interaction.commandName) {
      case "new": {
        const created = await newLink(here, link.botId, link.audience, "Fresh start from Discord", link.mode, link.createdBy ?? interaction.user.id);
        return say(`Fresh conversation started. Anything you say here now goes to it (\`${created.threadId}\`).`);
      }
      case "stop": {
        for (const controller of following.get(here) ?? []) controller.abort();
        await api.interrupt(link.botId, link.threadId).catch(() => undefined);
        return say("Stopped.");
      }
      case "mode": {
        if (!owner) return say("Only owners can change how the computer is controlled.", "warn");
        const mode = interaction.options.getString("control", true) as ComputerMode;
        links.setMode(here, mode);
        return say(mode === "desktop"
          ? "Desktop control is on for this thread: FluffyBot reads apps through their accessibility tree and still falls back to screenshots."
          : "Screen control is on for this thread: screenshots and mouse clicks.");
      }
      case "screen": {
        if (!owner) return say("Only owners can see the computer.", "warn");
        await interaction.reply({ embeds: [noticeEmbed("Taking a look…")] });
        const channel = interaction.channel as SendableChannels | null;
        if (channel) await run(here, { ...link, mode: "pixel" }, channel, "Take a screenshot of your computer right now and tell me in one line what is on screen. Don't change anything.", interaction.id, interaction.user.id);
        return;
      }
      case "status": {
        const open = config.publicAppUrl ? `\n[Open in FluffyBot](${config.publicAppUrl})` : "";
        return say(`Conversation \`${link.threadId}\` · ${link.audience === "owner" ? "owner bot" : "public bot"} · ${link.mode === "desktop" ? "desktop control" : "screen control"}${open}`);
      }
    }
  }

  client.on(Events.MessageCreate, (message) => void onMessage(message).catch((error) => log("message handler failed", { error: String(error) })));
  client.on(Events.InteractionCreate, (interaction) => {
    if (interaction.isButton() && interaction.customId.startsWith(BUTTON_PREFIX)) void onButton(interaction).catch((error) => log("button failed", { error: String(error) }));
    else if (interaction.isChatInputCommand()) void onCommand(interaction).catch((error) => log("command failed", { error: String(error) }));
  });
  client.once(Events.ClientReady, (ready) => log("connected to Discord", { as: ready.user.tag }));

  return {
    async start() {
      const rest = new REST().setToken(config.discordToken);
      const body = SLASH_COMMANDS.map((command) => ({ ...command, dm_permission: true }));
      if (config.guildIds.length) {
        for (const guildId of config.guildIds) await rest.put(Routes.applicationGuildCommands(config.discordAppId, guildId), { body });
      } else {
        await rest.put(Routes.applicationCommands(config.discordAppId), { body });
      }
      await client.login(config.discordToken);
    },
    async stop() {
      for (const set of following.values()) for (const controller of set) controller.abort();
      await client.destroy();
    },
  };
}
