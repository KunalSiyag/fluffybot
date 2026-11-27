import type { ReactNode } from "react";
import { View } from "react-native";
import { ApprovalCard } from "../components/ApprovalCard";
import { ConnectorRequestCard, SecretRequestCard, SignInRequestCard } from "../components/ConnectCards";
import type { Message, Session } from "../types";
import { BotBubble, DividerRow, GoalCard, NoticeRow, SpeakerLabel, StreamingBubble, ThoughtRow, UserBubble, WorkGroup } from "./ChatRows";
import { RecoveryRow } from "./RecoveryRow";
import type { ChatItem, Speaker } from "./transcript";

function withSpeaker(speaker: Speaker | undefined, body: ReactNode) {
  if (!speaker) return body;
  return (
    <View style={{ gap: 8 }}>
      <SpeakerLabel speaker={speaker} />
      {body}
    </View>
  );
}

function RequestCard({ session, threadId, botId, message }: { session: Session; threadId: string; botId: string | undefined; message: Message }) {
  const owner = message.from?.botId ?? botId;
  if (message.kind === "options" || !owner) return <ApprovalCard session={session} threadId={threadId} message={message} />;
  const props = { session, botId: owner, threadId, message };
  if (message.kind === "connector") return <ConnectorRequestCard {...props} />;
  if (message.kind === "secret") return <SecretRequestCard {...props} />;
  return <SignInRequestCard {...props} />;
}

/** `botId`: the conversation's own bot; a group conversation names each card's bot on the message. */
export function renderChatItem(item: ChatItem, session: Session, threadId: string, botId?: string) {
  switch (item.kind) {
    case "user":
      return <UserBubble session={session} threadId={threadId} messageId={item.message.id} text={item.text} attached={item.attached} senderName={item.senderName} />;
    case "bot":
      return withSpeaker(item.speaker, <BotBubble session={session} threadId={threadId} message={item.message} />);
    case "card":
      return withSpeaker(item.speaker, <RequestCard session={session} threadId={threadId} botId={botId} message={item.message} />);
    case "work":
      return withSpeaker(item.speaker, <WorkGroup steps={item.steps} running={item.running} durationMs={item.durationMs} />);
    case "goal":
      return <GoalCard message={item.message} />;
    case "notice":
      return item.recovery
        ? <RecoveryRow session={session} threadId={threadId} botId={botId} text={item.text} recovery={item.recovery} />
        : <NoticeRow tone={item.tone} text={item.text} />;
    case "thought":
      return <ThoughtRow thought={item.thought} thinking={item.thinking} />;
    case "streaming":
      return withSpeaker(item.speaker, <StreamingBubble text={item.text} />);
    case "divider":
      return <DividerRow text={item.text} />;
  }
}
