import { memo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { colors } from "../theme";
import type { Bot, Group, Session } from "../types";
import { FLUFFY_TILE_RADIUS } from "../mascot/fluffy.generated";
import { BotAvatar } from "./Avatar";

const RING = 2;

export const GroupAvatar = memo(function GroupAvatar({
  group,
  bots,
  session,
  size = 54,
}: {
  group: Pick<Group, "memberIds">;
  bots: Bot[];
  session: Session | null;
  size?: number;
}) {
  const members = group.memberIds.map((id) => bots.find((bot) => bot.id === id)).filter((bot): bot is Bot => Boolean(bot));
  const first = members[0];
  const second = members[1];
  const small = Math.round(size * 0.66);
  if (!first) return <View style={{ width: size, height: size }} />;
  if (!second) return <BotAvatar bot={first} session={session} size={size} />;
  return (
    <View style={{ width: size, height: size }}>
      <View style={[groupStyles.back, { width: small, height: small }]}>
        <BotAvatar bot={first} session={session} size={small} />
      </View>
      <View style={[groupStyles.front, { width: small + RING * 2, height: small + RING * 2, borderRadius: (small * FLUFFY_TILE_RADIUS) / 100 + RING }]}>
        <BotAvatar bot={second} session={session} size={small} />
      </View>
      {members.length > 2 && (
        <View style={[groupStyles.more, { minWidth: size * 0.38, height: size * 0.38, borderRadius: size * 0.19 }]}>
          <Text style={groupStyles.moreText}>+{members.length - 2}</Text>
        </View>
      )}
    </View>
  );
});

const groupStyles = StyleSheet.create({
  back: { position: "absolute", left: 0, top: 0 },
  front: { position: "absolute", right: -RING, bottom: -RING, borderWidth: RING, borderColor: colors.background, backgroundColor: colors.background },
  more: { position: "absolute", left: 0, bottom: 0, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center", paddingHorizontal: 4, borderWidth: 2, borderColor: colors.background },
  moreText: { color: colors.text, fontSize: 11, fontWeight: "700" },
});
