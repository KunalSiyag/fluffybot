import type { ReactNode } from "react";
import { View } from "react-native";
import { ApprovalCard } from "../components/ApprovalCard";
import type { Session } from "../types";
import { BotBubble, DividerRow, GoalCard, NoticeRow, SpeakerLabel, StreamingBubble, ThoughtRow, UserBubble, WorkGroup } from "./ChatRows";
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

export function renderChatItem(item: ChatItem, session: Session, threadId: string) {
  switch (item.kind) {
    case "user":
      return <UserBubble session={session} text={item.text} attached={item.attached} senderName={item.senderName} />;
    case "bot":
      return withSpeaker(item.speaker, <BotBubble session={session} message={item.message} />);
    case "card":
      return withSpeaker(item.speaker, <ApprovalCard session={session} threadId={threadId} message={item.message} />);
    case "work":
      return withSpeaker(item.speaker, <WorkGroup steps={item.steps} running={item.running} durationMs={item.durationMs} />);
    case "goal":
      return <GoalCard message={item.message} />;
    case "notice":
      return <NoticeRow tone={item.tone} text={item.text} />;
    case "thought":
      return <ThoughtRow thought={item.thought} thinking={item.thinking} />;
    case "streaming":
      return withSpeaker(item.speaker, <StreamingBubble text={item.text} />);
    case "divider":
      return <DividerRow text={item.text} />;
  }
}
