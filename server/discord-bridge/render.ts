// How FluffyBot looks in Discord. Pure functions that return discord.js message payloads, so the look is testable and lives
// in one place: one accent, four states, short lines, and buttons only where a person must decide.
import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, type MessageCreateOptions } from "discord.js";

import type { Outcome, PendingCard, Picture, Progress } from "./relay.ts";
import type { ComputerMode } from "./state.ts";

export const BRAND = {
  name: "FluffyBot",
  accent: 0x5b6cff,
  waiting: 0xf5a524,
  done: 0x2fbf71,
  failed: 0xe5484d,
  muted: 0x8b8d98,
} as const;

/** Discord's hard limit is 2000; leave room for a reopened code fence. */
export const MAX_CONTENT = 1900;

const seconds = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
};

const modeLabel = (mode: ComputerMode) => (mode === "desktop" ? "desktop control" : "screen control");

export function progressEmbed(progress: Progress, mode: ComputerMode): EmbedBuilder {
  const title = progress.phase === "queued" ? "Queued" : progress.phase === "waiting" ? "Waiting on you" : "Working";
  const lines = [progress.step ? `› ${progress.step}` : progress.phase === "queued" ? "› Waiting for a free slot" : "› Thinking"];
  if (progress.steps > 1) lines.push(`${progress.steps} steps so far`);
  return new EmbedBuilder()
    .setColor(progress.phase === "waiting" ? BRAND.waiting : BRAND.accent)
    .setAuthor({ name: `${BRAND.name} · ${title}` })
    .setDescription(lines.join("\n"))
    .setFooter({ text: `${seconds(progress.elapsedMs)} · ${modeLabel(mode)}` });
}

export function finishedEmbed(outcome: Outcome, elapsedMs: number, note: string | undefined, mode: ComputerMode): EmbedBuilder {
  const title = { done: "Done", failed: "Couldn't finish", stopped: "Stopped", timeout: "Still working" }[outcome];
  const color = outcome === "done" ? BRAND.done : outcome === "failed" ? BRAND.failed : outcome === "timeout" ? BRAND.waiting : BRAND.muted;
  const embed = new EmbedBuilder().setColor(color).setAuthor({ name: `${BRAND.name} · ${title}` })
    .setFooter({ text: `${seconds(elapsedMs)} · ${modeLabel(mode)}` });
  if (note) embed.setDescription(note);
  return embed;
}

/** One button press, kept server-side so a custom_id never carries thread or request ids. */
export interface ButtonAction {
  threadId: string;
  requestId: string;
  behavior: "allow" | "deny" | "answer";
  message?: string;
  label: string;
}

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** The card a person must answer, and the actions its buttons stand for (in button order). */
export function cardMessage(card: PendingCard, key: (index: number) => string): { payload: MessageCreateOptions; actions: ButtonAction[] } {
  const approval = card.kind === "approval";
  const embed = new EmbedBuilder()
    .setColor(BRAND.waiting)
    .setAuthor({ name: `${BRAND.name} · ${approval ? "Needs your approval" : card.kind === "question" ? "Has a question" : "Needs a review"}` })
    .setTitle(clip(card.title || (approval ? "Allow this action?" : "Question"), 256));
  const details = [card.subtitle?.trim(), card.tool ? `Tool: \`${clip(card.tool, 80)}\`` : ""].filter(Boolean).join("\n\n");
  if (details) embed.setDescription(clip(details, 3500));

  const actions: ButtonAction[] = approval
    ? [
        { threadId: card.threadId, requestId: card.requestId, behavior: "allow", label: "Allow" },
        { threadId: card.threadId, requestId: card.requestId, behavior: "deny", message: "Denied by the owner from Discord.", label: "Deny" },
      ]
    : card.kind === "question"
      ? card.options.slice(0, 20).map((option) => ({ threadId: card.threadId, requestId: card.requestId, behavior: "answer" as const, message: option, label: option }))
      : [];
  if (card.kind === "review") embed.setFooter({ text: "Open FluffyBot to review this one." });
  else if (card.kind === "question" && !actions.length) embed.setFooter({ text: "Reply in this thread to answer." });

  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  actions.forEach((action, index) => {
    if (index % 5 === 0) rows.push(new ActionRowBuilder<ButtonBuilder>());
    const style = action.behavior === "allow" ? ButtonStyle.Success : action.behavior === "deny" ? ButtonStyle.Danger : ButtonStyle.Secondary;
    rows.at(-1)!.addComponents(new ButtonBuilder().setCustomId(key(index)).setLabel(clip(action.label, 80)).setStyle(style));
  });
  return { payload: { embeds: [embed], components: rows }, actions };
}

/** The card after someone answered it: same card, no buttons, who answered. */
export function answeredCard(original: EmbedBuilder | { toJSON(): object }, label: string, by: string) {
  const embed = EmbedBuilder.from(original.toJSON() as never).setColor(BRAND.muted).setFooter({ text: `${label} · ${by}` });
  return { embeds: [embed], components: [] };
}

/** At most this many Discord messages for one reply; the rest stays in FluffyBot. */
export const MAX_CHUNKS = 10;

/** The fence a continued chunk reopens: three backticks and a short language tag, never the whole opening line. */
const reopenFence = (line: string) => `\`\`\`${/^```([\w+#.-]{0,16})/.exec(line)?.[1] ?? ""}`;

/** Splits a reply into Discord-sized messages on paragraph, line, then word boundaries, keeping code fences balanced.
 * Every pass consumes text, so no input can make it loop; very long replies end with a pointer to FluffyBot. */
export function chunkText(text: string, max = MAX_CONTENT): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  let openFence: string | null = null;
  while (rest.length) {
    if (chunks.length === MAX_CHUNKS - 1 && rest.length > max) {
      chunks.push(`${openFence ? `${openFence}\n…\n\`\`\`\n` : ""}…the rest is too long for Discord. Open this conversation in FluffyBot to read all of it.`);
      break;
    }
    const prefix = openFence ? `${openFence}\n` : "";
    const room = Math.max(200, max - prefix.length - 4);
    let piece: string;
    if (rest.length <= room) {
      piece = rest;
      rest = "";
    } else {
      const window = rest.slice(0, room);
      const boundary = [window.lastIndexOf("\n\n"), window.lastIndexOf("\n"), window.lastIndexOf(" ")].find((at) => at > room * 0.5);
      const cut = Math.max(1, boundary ?? room);
      piece = rest.slice(0, cut);
      rest = rest.slice(cut).replace(/^\s+/, "");
    }
    let body = prefix + piece;
    let fence: string | null = openFence;
    for (const line of piece.match(/^```[^\n]*$/gm) ?? []) fence = fence ? null : reopenFence(line);
    openFence = fence;
    if (openFence && rest.length) body += "\n```";
    chunks.push(body.length > 2000 ? `${body.slice(0, 1996)}…` : body);
  }
  return chunks;
}

export function replyMessages(text: string, pictures: Picture[]): MessageCreateOptions[] {
  const chunks = chunkText(text);
  const files = pictures.slice(0, 4).map((picture) => new AttachmentBuilder(picture.bytes, { name: picture.name }));
  return chunks.map((content, index) => ({
    content,
    allowedMentions: { parse: [] },
    ...(index === chunks.length - 1 && files.length ? { files } : {}),
  }));
}

export function noticeEmbed(text: string, tone: "info" | "warn" = "info"): EmbedBuilder {
  return new EmbedBuilder().setColor(tone === "warn" ? BRAND.waiting : BRAND.muted).setDescription(text);
}
