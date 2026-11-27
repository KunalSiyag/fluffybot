import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { loadCloudComputers, loadComputerCounts, sleepCloudComputer, type CloudComputer } from "../../api-settings";
import { BotAvatar } from "../../components/Avatar";
import { tap } from "../../components/Buttons";
import { Icon } from "../../components/Icon";
import { EmptyState, Group, Note, Row, ScreenHeader, listStyles } from "../../components/List";
import { Screen } from "../../components/Screen";
import type { ScreenProps } from "../../navigation";
import { errorText, useApp, useSession } from "../../store";
import { colors } from "../../theme";
import { ADMIN_ONLY, InlineError, Section, SettingsScroll, confirm, useClientOnly, useResource } from "./parts";

type Phase = "running" | "asleep" | "starting" | "error" | "removing" | "other";

function phaseOf(state: string): Phase {
  if (["ready", "idle", "running"].includes(state)) return "running";
  if (["archived", "archiving"].includes(state)) return "asleep";
  if (["init", "provisioning", "provisioned", "cloning"].includes(state)) return "starting";
  if (["error", "cancelled"].includes(state)) return "error";
  if (state === "removing") return "removing";
  return "other";
}

const PHASE_LABELS: Record<Phase, string> = {
  running: "Running",
  asleep: "Asleep",
  starting: "Starting",
  error: "Error",
  removing: "Removing",
  other: "Unknown",
};

function ComputerRow({
  computer,
  onOpen,
  onSleep,
  sleeping,
}: {
  computer: CloudComputer;
  onOpen?: () => void;
  onSleep?: () => void;
  sleeping: boolean;
}) {
  const session = useSession();
  const bot = useApp((state) => state.bots.find((item) => item.id === computer.ownerBotId));
  const phase = phaseOf(computer.state);
  const subtitle = [
    PHASE_LABELS[phase],
    computer.inUse ? "In use" : "",
    computer.orphaned ? "No bot" : "",
    bot ? computer.name : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Pressable
      accessibilityRole={onOpen ? "button" : undefined}
      disabled={!onOpen}
      onPress={onOpen}
      style={({ pressed }) => [listStyles.row, pressed && !!onOpen && { backgroundColor: colors.pressed }]}
    >
      {bot ? <BotAvatar bot={bot} session={session} size={36} /> : <Icon name="cloud-outline" size={26} color={colors.muted} />}
      <View style={listStyles.rowText}>
        <Text style={listStyles.rowTitle} numberOfLines={1}>{bot?.name ?? computer.ownerName ?? computer.name}</Text>
        <Text style={[listStyles.rowSubtitle, phase === "error" && { color: colors.danger }]} numberOfLines={2}>{subtitle}</Text>
      </View>
      {sleeping ? (
        <ActivityIndicator size="small" color={colors.muted} />
      ) : (
        onSleep && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Put ${bot?.name ?? computer.name} to sleep`}
            hitSlop={8}
            onPress={() => {
              tap();
              onSleep();
            }}
            style={({ pressed }) => [computerStyles.chip, pressed && { backgroundColor: colors.pressed }]}
          >
            <Icon name="moon-outline" size={15} color={colors.secondary} />
            <Text style={computerStyles.chipText}>Sleep</Text>
          </Pressable>
        )
      )}
      {!!onOpen && <Icon name="chevron-forward" size={20} color={colors.muted} />}
    </Pressable>
  );
}

export function ComputersScreen({ navigation }: ScreenProps<"Computers">) {
  const session = useSession();
  const bots = useApp((state) => state.bots);
  const clientOnly = useClientOnly();
  const inventory = useResource(loadCloudComputers, !clientOnly);
  const counts = useResource(loadComputerCounts, !clientOnly);
  const [sleeping, setSleeping] = useState<string | null>(null);
  const [error, setError] = useState("");

  if (clientOnly || inventory.forbidden) {
    return (
      <Screen>
        <ScreenHeader title="Bot computers" />
        <SettingsScroll>
          <Section note={ADMIN_ONLY}>
            <Group>
              <Row icon="cloud-outline" title="Cloud computers" disabled />
            </Group>
          </Section>
        </SettingsScroll>
      </Screen>
    );
  }

  const sleep = async (computer: CloudComputer) => {
    if (!session) return;
    const name = bots.find((bot) => bot.id === computer.ownerBotId)?.name ?? computer.name;
    if (!(await confirm(`Put ${name}'s computer to sleep?`, "Anything running on it stops. It wakes up the next time the bot needs it.", "Sleep"))) return;
    setSleeping(computer.boxId);
    setError("");
    try {
      await sleepCloudComputer(session, computer.boxId);
      await inventory.reload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSleeping(null);
    }
  };

  const data = inventory.data;
  const computers = data?.instances ?? [];
  const teamComputers = counts.data?.teamComputers ?? 0;

  return (
    <Screen>
      <ScreenHeader title="Bot computers" />
      <SettingsScroll
        refreshing={inventory.refreshing}
        onRefresh={() => {
          void inventory.reload(true);
          void counts.reload(true);
        }}
      >
        {inventory.loading ? (
          <Section>
            <Group>
              <Row title="Loading computers" loading />
            </Group>
          </Section>
        ) : data && !data.configured ? (
          <EmptyState icon="cloud-outline" title="No cloud computers" body="Cloud computers are not set up on this server. Your bots work on the server itself." />
        ) : (
          <Section
            label="Cloud computers"
            note={computers.length > 0 ? "A computer that is asleep wakes up the next time its bot needs it." : undefined}
          >
            {computers.length > 0 ? (
              <Group>
                {computers.map((computer) => {
                  const bot = bots.find((item) => item.id === computer.ownerBotId);
                  return (
                    <ComputerRow
                      key={computer.boxId}
                      computer={computer}
                      sleeping={sleeping === computer.boxId}
                      onOpen={bot ? () => navigation.navigate("Computer", { botId: bot.id }) : undefined}
                      onSleep={phaseOf(computer.state) === "running" && sleeping === null ? () => void sleep(computer) : undefined}
                    />
                  );
                })}
              </Group>
            ) : (
              data?.available !== false && <Note>No cloud computers right now. One starts when a bot first needs it.</Note>
            )}
            <InlineError text={error || inventory.error || (data && !data.available ? data.problem ?? "Cloud computers could not be listed right now." : "")} />
          </Section>
        )}
        {teamComputers > 0 && <Note>{`Shared team computers: ${teamComputers}. Manage them in FluffyBot on your computer.`}</Note>}
      </SettingsScroll>
    </Screen>
  );
}

const computerStyles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 16,
    backgroundColor: colors.raised,
  },
  chipText: { color: colors.secondary, fontSize: 14, fontWeight: "600" },
});
