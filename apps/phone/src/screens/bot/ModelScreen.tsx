import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ApiError } from "../../api";
import { loadProviderInstances, setBotModel, setThreadModel, type EffortLevel, type ModelChoice } from "../../api-providers";
import { Button, tap } from "../../components/Buttons";
import { Icon } from "../../components/Icon";
import { KeyboardAvoid } from "../../components/KeyboardAvoid";
import { EmptyState, Group, Note, Row, ScreenHeader } from "../../components/List";
import { engineReady } from "../../components/ProviderStatus";
import { Screen } from "../../components/Screen";
import type { ScreenProps } from "../../navigation";
import { errorText, mergeBot, useApp, useBot, useSession } from "../../store";
import { colors } from "../../theme";
import type { Bot, InstanceInfo } from "../../types";
import { ADMIN_ONLY, InlineError, OptionRow, Section, Segmented, SettingsScroll, useClientOnly, useResource } from "../account/parts";

export function modelLabel(selection: { instanceId: string; model: string } | undefined, instances?: InstanceInfo[]): string {
  if (!selection) return "";
  const instance = instances?.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = selection.model || instance?.models.default || "";
  const option = instance?.models.options.find((candidate) => candidate.id === model);
  return option?.label || model || instance?.displayName || selection.instanceId;
}

const EFFORT_LABELS: Record<EffortLevel, string> = {
  none: "None",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

const ACCESS_ORDER = { subscription: 0, api: 1, custom: 2 } as const;

function readChoice(value: unknown): ModelChoice | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.instanceId !== "string" || typeof record.model !== "string") return undefined;
  const effort = typeof record.effort === "string" && record.effort in EFFORT_LABELS ? (record.effort as EffortLevel) : undefined;
  return { instanceId: record.instanceId, model: record.model, ...(effort ? { effort } : {}) };
}

function threadChoice(bot: Bot, threadId: string | undefined): ModelChoice | undefined {
  const task: object | undefined = threadId ? bot.tasks?.find((candidate) => candidate.threadId === threadId) : undefined;
  const own = task && "modelSelection" in task ? readChoice(task.modelSelection) : undefined;
  return own ?? readChoice(bot.modelSelection);
}

function sameChoice(a: ModelChoice | undefined, b: ModelChoice | undefined): boolean {
  return a?.instanceId === b?.instanceId && a?.model === b?.model && a?.effort === b?.effort;
}

const folded = (text: string) => text.toLowerCase().replace(/[^a-z0-9\u00c0-\uffff]+/g, "");

/** The query in the model's name, id or provider, without case, spaces or punctuation: "gpt5" finds "GPT-5.5". */
export function matchesModelQuery(query: string, fields: ReadonlyArray<string | undefined>): boolean {
  const needle = folded(query);
  return !needle || fields.some((field) => folded(field ?? "").includes(needle));
}

function modelOptions(instance: InstanceInfo): Array<{ id: string; label: string }> {
  const options = instance.models.options.filter((option) => !option.orgBlocked);
  if (options.length === 0 && instance.models.default) return [{ id: instance.models.default, label: instance.models.default }];
  return options;
}

function modelSubtitle(option: { id: string; label: string }, instance: InstanceInfo, inUse: boolean): string | undefined {
  const notes = [
    inUse ? "Current" : "",
    option.id === instance.models.default ? "Default" : "",
    option.label !== option.id ? option.id : "",
  ].filter(Boolean);
  return notes.length ? notes.join(" · ") : undefined;
}

function pickerEngines(instances: readonly InstanceInfo[], current: string | undefined): InstanceInfo[] {
  return instances
    .filter((instance) => engineReady(instance) || instance.instanceId === current)
    .map((instance, index) => ({ instance, index }))
    .sort((a, b) => (ACCESS_ORDER[a.instance.access ?? "custom"] - ACCESS_ORDER[b.instance.access ?? "custom"]) || a.index - b.index)
    .map(({ instance }) => instance);
}

function askToReset(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      "Switch this chat to Ask?",
      "This engine can't keep the current permission level. The chat will ask you before it runs commands or changes files.",
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        { text: "Switch to Ask", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

function EffortChips({ levels, value, onChange }: { levels: readonly EffortLevel[]; value: EffortLevel | undefined; onChange: (value: EffortLevel | undefined) => void }) {
  const chips: Array<{ value: EffortLevel | undefined; label: string }> = [{ value: undefined, label: "Default" }, ...levels.map((level) => ({ value: level, label: EFFORT_LABELS[level] }))];
  return (
    <View style={modelStyles.chips} accessibilityRole="radiogroup">
      {chips.map((chip) => {
        const selected = chip.value === value;
        return (
          <Pressable
            key={chip.label}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            onPress={() => {
              tap();
              onChange(chip.value);
            }}
            style={({ pressed }) => [modelStyles.chip, selected && modelStyles.chipSelected, pressed && !selected && { backgroundColor: colors.pressed }]}
          >
            <Text style={[modelStyles.chipText, selected && modelStyles.chipTextSelected]}>{chip.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

type Scope = "chat" | "both";

export function ModelScreen({ navigation, route }: ScreenProps<"Model">) {
  const { botId, threadId } = route.params;
  const bot = useBot(botId);
  const botsLoading = useApp((state) => state.botsLoading);
  const session = useSession();
  const clientOnly = useClientOnly();
  const insets = useSafeAreaInsets();
  const fresh = useRef(false);
  const instances = useResource((current) => loadProviderInstances(current, fresh.current), false);
  const [draft, setDraft] = useState<ModelChoice | null>(null);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("chat");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const reload = instances.reload;
  useFocusEffect(
    useCallback(() => {
      if (!clientOnly) void reload();
    }, [clientOnly, reload]),
  );

  if (!bot) {
    return (
      <Screen>
        <ScreenHeader title="Model" backIcon="close" />
        {botsLoading ? <ActivityIndicator style={modelStyles.loading} color={colors.muted} /> : <EmptyState icon="alert-circle-outline" title="This bot is no longer here" />}
      </Screen>
    );
  }

  const current = threadChoice(bot, threadId);
  const botDefault = readChoice(bot.modelSelection);

  if (clientOnly || instances.forbidden) {
    return (
      <Screen>
        <ScreenHeader title="Model" backIcon="close" />
        <SettingsScroll>
          <Section note={ADMIN_ONLY}>
            <Group>
              <Row icon="hardware-chip-outline" title="Model" value={modelLabel(current)} disabled />
            </Group>
          </Section>
        </SettingsScroll>
      </Screen>
    );
  }

  const list = instances.data ?? [];
  const waiting = instances.data === undefined && !instances.error;
  const choice = draft ?? current;
  const engines = pickerEngines(list, current?.instanceId);
  const chosenEngine = list.find((instance) => instance.instanceId === choice?.instanceId);
  const effortLevels = chosenEngine?.capabilities?.effortLevels ?? [];
  const changed = !sameChoice(choice, current) || (scope === "both" && !sameChoice(choice, botDefault));
  const searching = folded(query) !== "";
  const holds = (held: ModelChoice | undefined, instance: InstanceInfo, model: string) => held?.instanceId === instance.instanceId && held.model === model;
  const matching = (instance: InstanceInfo, option: { id: string; label: string }) => matchesModelQuery(query, [option.label, option.id, instance.displayName]);
  const listed = engines
    .map((instance) => {
      const options = modelOptions(instance);
      const shown = searching
        ? options.filter((option) => holds(current, instance, option.id) || holds(choice, instance, option.id) || matching(instance, option))
        : options;
      return { instance, options: shown, ready: engineReady(instance) };
    })
    .filter((entry) => !searching || (entry.ready && entry.options.length > 0));
  const matches = listed.reduce((count, entry) => count + entry.options.filter((option) => matching(entry.instance, option)).length, 0);
  const refresh = () => {
    fresh.current = true;
    void instances.reload(true);
    fresh.current = false;
  };

  const choose = (instance: InstanceInfo, model: string) => {
    const levels = instance.capabilities?.effortLevels ?? [];
    const effort = choice?.effort && levels.includes(choice.effort) ? choice.effort : undefined;
    setDraft({ instanceId: instance.instanceId, model, ...(effort ? { effort } : {}) });
    setError("");
  };

  const setEffort = (effort: EffortLevel | undefined) => {
    if (!choice) return;
    setDraft({ instanceId: choice.instanceId, model: choice.model, ...(effort ? { effort } : {}) });
  };

  const save = async () => {
    if (!session || !choice || saving) return;
    setSaving(true);
    setError("");
    try {
      if (threadId) {
        const change = { modelSelection: choice, ...(scope === "both" ? { updateBotDefault: true as const } : {}) };
        try {
          mergeBot(await setThreadModel(session, bot.id, threadId, change));
        } catch (cause) {
          if (!(cause instanceof ApiError && cause.status === 400 && cause.message.includes("resetApprovalToAsk"))) throw cause;
          if (!(await askToReset())) return;
          mergeBot(await setThreadModel(session, bot.id, threadId, { ...change, resetApprovalToAsk: true }));
        }
      } else {
        mergeBot(await setBotModel(session, bot.id, bot.threadId, choice));
      }
      navigation.goBack();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen edges={["top", "left", "right"]}>
      <ScreenHeader title="Model" backIcon="close" />
      {engines.length > 0 && (
        <View style={modelStyles.search}>
          <Icon name="search" size={20} color={colors.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search models"
            placeholderTextColor={colors.muted}
            style={modelStyles.searchInput}
            accessibilityLabel="Search models"
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            clearButtonMode="while-editing"
          />
        </View>
      )}
      <KeyboardAvoid>
        <SettingsScroll refreshing={instances.refreshing} onRefresh={refresh}>
          {threadId && (
            <Segmented<Scope>
              value={scope}
              onChange={setScope}
              options={[
                { value: "chat", label: "This chat" },
                { value: "both", label: "Chat + bot default" },
              ]}
            />
          )}

          {effortLevels.length > 0 && (
            <Section label="Effort" note="Higher effort thinks longer and uses more of your limits.">
              <EffortChips levels={effortLevels} value={choice?.effort} onChange={setEffort} />
            </Section>
          )}

          {waiting && <ActivityIndicator style={modelStyles.loading} color={colors.muted} />}

          {searching && matches === 0 && <EmptyState icon="search-outline" title="No models match" body={`Nothing is named “${query.trim()}”. Pull down to check for new models.`} />}

          {listed.map(({ instance, options, ready }) => (
            <Section key={instance.instanceId} label={instance.displayName}>
              <Group>
                {ready && options.length > 0 ? (
                  options.map((option) => (
                    <OptionRow
                      key={option.id}
                      title={option.label}
                      subtitle={modelSubtitle(option, instance, holds(current, instance, option.id))}
                      selected={choice?.instanceId === instance.instanceId && choice.model === option.id}
                      disabled={saving}
                      onPress={() => choose(instance, option.id)}
                    />
                  ))
                ) : ready ? (
                  <Row title="No models listed" subtitle="Pull down to check again." />
                ) : (
                  <Row
                    title="Sign-in required"
                    subtitle={choice?.instanceId === instance.instanceId ? `Current: ${modelLabel(choice, list)}` : undefined}
                    value="Sign in"
                    onPress={() => navigation.navigate("Providers")}
                  />
                )}
              </Group>
            </Section>
          ))}

          {!waiting && !searching && (
            <Section note={engines.length === 0 ? "No AI is ready yet. Sign in to a plan or add an API key first." : undefined}>
              <Group>
                <Row icon="sparkles-outline" title="AI providers" subtitle="Sign in or add keys for more models" onPress={() => navigation.navigate("Providers")} />
              </Group>
            </Section>
          )}

          <InlineError text={instances.error} />
        </SettingsScroll>
        <View style={[modelStyles.footer, { paddingBottom: Math.max(insets.bottom, 12) }]}>
          <InlineError text={error} />
          <Button label="Save" primary disabled={!changed || !choice} loading={saving} onPress={() => void save()} />
          {!!threadId && scope === "chat" && <Note>Only this chat changes. New chats keep the bot's default.</Note>}
        </View>
      </KeyboardAvoid>
    </Screen>
  );
}

const modelStyles = StyleSheet.create({
  loading: { marginVertical: 32 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 4 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.edge },
  chipSelected: { backgroundColor: colors.text },
  chipText: { color: colors.secondary, fontSize: 15, fontWeight: "600" },
  chipTextSelected: { color: colors.background },
  search: { flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: 16, marginBottom: 8, paddingHorizontal: 12, borderRadius: 12, backgroundColor: colors.surface },
  searchInput: { flex: 1, color: colors.text, fontSize: 16, paddingVertical: 10 },
  footer: { paddingHorizontal: 16, paddingTop: 10, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline, backgroundColor: colors.background },
});
