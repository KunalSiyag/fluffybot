import { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { runRoutine } from "../../api";
import { loadRoutineBoard, setRoutineOn, type RoutineDetail, type RoutineRunStatus, type RoutineRunSummary } from "../../api-settings";
import { BotAvatar } from "../../components/Avatar";
import { Button } from "../../components/Buttons";
import { EmptyState, Group, Row, ScreenHeader } from "../../components/List";
import { Screen } from "../../components/Screen";
import type { ScreenProps } from "../../navigation";
import { errorText, useBot, useSession } from "../../store";
import { colors } from "../../theme";
import { dateTime, relativeTime } from "../account/format";
import { InlineError, Section, SettingsScroll, useResource } from "../account/parts";
import { HOLD_REASONS, scheduleSummary } from "./schedule";

const RUN_STATUS: Record<RoutineRunStatus, string> = {
  queued: "Queued",
  running: "Running",
  waiting: "Waiting on you",
  completed: "Finished",
  failed: "Failed",
  cancelled: "Cancelled",
  missed: "Missed",
};

function needsAttention(routine: RoutineDetail, last: RoutineRunSummary | undefined): boolean {
  return Boolean(routine.warning || routine.checkTrouble || routine.heldFor || last?.status === "failed" || last?.status === "missed");
}

function rowSubtitle(routine: RoutineDetail, last: RoutineRunSummary | undefined): string {
  const parts = [scheduleSummary(routine.schedule)];
  if (!routine.enabled) parts.push("Off");
  else if (routine.nextRunAt) parts.push(`Next ${relativeTime(routine.nextRunAt)}`);
  if (needsAttention(routine, last)) parts.push("Needs attention");
  return parts.join(" · ");
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <View style={routineStyles.detailLine}>
      <Text style={routineStyles.detailLabel}>{label}</Text>
      <Text style={routineStyles.detailValue}>{value}</Text>
    </View>
  );
}

export function RoutinesScreen({ route, navigation }: ScreenProps<"Routines">) {
  const { botId } = route.params;
  const bot = useBot(botId);
  const session = useSession();
  const board = useResource(loadRoutineBoard);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [started, setStarted] = useState<string | null>(null);
  const [error, setError] = useState("");

  const routines = useMemo(
    () =>
      (board.data?.routines ?? [])
        .filter((routine) => routine.botId === botId)
        .sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity)),
    [board.data, botId],
  );

  const lastRuns = useMemo(() => {
    const latest = new Map<string, RoutineRunSummary>();
    for (const run of board.data?.runs ?? []) {
      const previous = latest.get(run.routineId);
      if (!previous || run.createdAt > previous.createdAt) latest.set(run.routineId, run);
    }
    return latest;
  }, [board.data]);

  const replace = (next: RoutineDetail) =>
    board.update((data) => ({ ...data, routines: data.routines.map((routine) => (routine.id === next.id ? next : routine)) }));

  const toggle = async (routine: RoutineDetail, enabled: boolean) => {
    if (!session) return;
    setBusy(routine.id);
    setError("");
    replace({ ...routine, enabled });
    try {
      replace(await setRoutineOn(session, routine.id, enabled));
    } catch (cause) {
      replace(routine);
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const runNow = async (routine: RoutineDetail) => {
    if (!session) return;
    setBusy(routine.id);
    setError("");
    try {
      await runRoutine(session, routine.id);
      setStarted(routine.id);
      void board.reload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const botName = bot?.name ?? "this bot";

  return (
    <Screen>
      <ScreenHeader title="Routines" />
      <SettingsScroll refreshing={board.refreshing} onRefresh={() => void board.reload(true)}>
        {bot && (
          <View style={routineStyles.owner}>
            <BotAvatar bot={bot} session={session} size={28} />
            <Text style={routineStyles.ownerName} numberOfLines={1}>{bot.name}</Text>
          </View>
        )}

        {board.loading ? (
          <Group>
            <Row title="Loading routines" loading />
          </Group>
        ) : routines.length === 0 && board.data ? (
          <View>
            <EmptyState
              icon="time-outline"
              title="No routines yet"
              body={`Ask ${botName} in chat to set one up, for example: "every weekday at 9am, brief me on…"`}
            />
            <Button label={`Open chat with ${botName}`} onPress={() => navigation.navigate("Chat", { botId })} />
          </View>
        ) : (
          <Section>
            <Group>
              {routines.map((routine) => {
                const last = lastRuns.get(routine.id);
                const open = openId === routine.id;
                return (
                  <View key={routine.id}>
                    <Row
                      title={routine.name}
                      subtitle={rowSubtitle(routine, last)}
                      toggle={{ value: routine.enabled, onChange: (on) => void toggle(routine, on), disabled: busy === routine.id }}
                      onPress={() => setOpenId(open ? null : routine.id)}
                    />
                    {open && (
                      <View style={routineStyles.details}>
                        <Text style={routineStyles.prompt} selectable>{routine.prompt}</Text>
                        <Detail label="Schedule" value={scheduleSummary(routine.schedule)} />
                        <Detail
                          label="Next run"
                          value={routine.enabled && routine.nextRunAt ? `${dateTime(routine.nextRunAt)} (${relativeTime(routine.nextRunAt)})` : "Not scheduled"}
                        />
                        {last && (
                          <Detail label="Last run" value={`${RUN_STATUS[last.status]} · ${relativeTime(last.finishedAt ?? last.startedAt ?? last.createdAt)}`} />
                        )}
                        {!!routine.weekRuns?.total && <Detail label="This week" value={`${routine.weekRuns.ok} of ${routine.weekRuns.total} runs finished`} />}
                        {!!routine.heldFor && <Text style={routineStyles.warning}>{HOLD_REASONS[routine.heldFor]}</Text>}
                        {!!routine.warning && <Text style={routineStyles.warning}>{routine.warning}</Text>}
                        {!!routine.checkTrouble && <Text style={routineStyles.warning}>{routine.checkTrouble}</Text>}
                        {last?.status === "failed" && !!last.error && <Text style={routineStyles.warning}>{last.error}</Text>}
                        <Button
                          label={started === routine.id ? "Run started" : "Run now"}
                          loading={busy === routine.id}
                          disabled={started === routine.id}
                          onPress={() => void runNow(routine)}
                          style={routineStyles.runButton}
                        />
                        {started === routine.id && <Text style={routineStyles.hint}>{`Results arrive in your chat with ${botName}.`}</Text>}
                      </View>
                    )}
                  </View>
                );
              })}
            </Group>
          </Section>
        )}
        <InlineError text={error || board.error} />
      </SettingsScroll>
    </Screen>
  );
}

const routineStyles = StyleSheet.create({
  owner: { flexDirection: "row", alignItems: "center", gap: 10, marginLeft: 6, marginBottom: 14 },
  ownerName: { flex: 1, color: colors.secondary, fontSize: 16, fontWeight: "600" },
  details: { paddingHorizontal: 18, paddingBottom: 18, gap: 10 },
  prompt: { color: colors.text, fontSize: 15, lineHeight: 21, backgroundColor: colors.raised, borderRadius: 14, padding: 14, overflow: "hidden" },
  detailLine: { flexDirection: "row", gap: 12 },
  detailLabel: { width: 82, color: colors.muted, fontSize: 14, lineHeight: 20 },
  detailValue: { flex: 1, color: colors.secondary, fontSize: 14, lineHeight: 20 },
  warning: { color: colors.warning, fontSize: 14, lineHeight: 20 },
  hint: { color: colors.muted, fontSize: 13.5, textAlign: "center" },
  runButton: { marginTop: 4 },
});
