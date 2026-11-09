import { useState } from "react";
import { ActivityIndicator, StyleSheet } from "react-native";
import { loadInstances, patchBot } from "../../api";
import { loadCommandAllowlist, removeCommandRule, type CommandRule } from "../../api-settings";
import { BotAvatar } from "../../components/Avatar";
import { EmptyState, Group, Note, Row, ScreenHeader } from "../../components/List";
import { Screen } from "../../components/Screen";
import type { ScreenProps } from "../../navigation";
import { errorText, mergeBot, useApp, useBot, useSession } from "../../store";
import { colors } from "../../theme";
import type { ApprovalMode } from "../../types";
import { ADMIN_ONLY, InlineError, OptionRow, Section, SettingsScroll, confirm, useClientOnly, useResource } from "../account/parts";

const APPROVAL_MODES: readonly ApprovalMode[] = ["ask", "edits", "auto", "full", "custom"];

const SHORT_LABELS: Record<ApprovalMode, string> = {
  ask: "Ask first",
  edits: "Accept edits",
  auto: "Approve for me",
  full: "Full access",
  custom: "Custom",
};

type PhoneApprovalMode = Exclude<ApprovalMode, "custom">;

const CHOICES: ReadonlyArray<{ mode: PhoneApprovalMode; title: string; detail: string }> = [
  { mode: "ask", title: "Ask for approval", detail: "Asks you before running commands or changing files." },
  { mode: "edits", title: "Auto-accept edits", detail: "Accepts file edits by itself. Other actions can still ask you first." },
  {
    mode: "auto",
    title: "Approve for me",
    detail: "Auto-review: the engine checks each action itself, approves routine ones and asks you about the rest. Web search is allowed without asking.",
  },
  { mode: "full", title: "Full access", detail: "Acts without asking, with full access to its computer. Elevated risk." },
];

const EDITS_DRIVERS = ["claudeAgent", "grokAgent", "antigravityAgent", "qwenAgent", "geminiAgent"];
const AUTO_REVIEW_DRIVERS = ["codex", "claudeAgent", "cursorAgent", "grokAgent", "qwenAgent"];

function isApprovalMode(value: unknown): value is ApprovalMode {
  return typeof value === "string" && (APPROVAL_MODES as readonly string[]).includes(value);
}

export function approvalModeOf(mode: string | undefined, autoApprove?: boolean): ApprovalMode {
  if (isApprovalMode(mode)) return mode;
  if (autoApprove) return "auto";
  return mode === undefined ? "full" : "ask";
}

export function approvalLabel(mode: string | undefined, autoApprove?: boolean): string {
  return SHORT_LABELS[approvalModeOf(mode, autoApprove)];
}

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function PermissionsScreen({ route }: ScreenProps<"Permissions">) {
  const { botId } = route.params;
  const bot = useBot(botId);
  const botsLoading = useApp((state) => state.botsLoading);
  const session = useSession();
  const clientOnly = useClientOnly();
  const instances = useResource(loadInstances, !clientOnly);
  const allowlist = useResource((current) => loadCommandAllowlist(current, botId), !clientOnly);
  const [saving, setSaving] = useState<ApprovalMode | null>(null);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [ruleError, setRuleError] = useState("");

  if (!bot) {
    return (
      <Screen>
        <ScreenHeader title="Permissions" />
        {botsLoading ? <ActivityIndicator style={permissionStyles.loading} color={colors.muted} /> : <EmptyState icon="alert-circle-outline" title="This bot is no longer here" />}
      </Screen>
    );
  }

  const current = approvalModeOf(bot.approvalMode, bot.autoApprove);
  const driver = instances.data?.find((instance) => instance.instanceId === bot.modelSelection?.instanceId)?.driverKind;
  const choices = CHOICES.filter((choice) => choice.mode !== "edits" || current === "edits" || !driver || EDITS_DRIVERS.includes(driver));
  const locked = clientOnly || current === "custom" || saving !== null;

  const choose = async (mode: PhoneApprovalMode) => {
    if (mode === current || !session) return;
    if (mode === "full" && !(await confirm(`Give ${bot.name} full access?`, "It will act without asking you first, in every conversation. Choose this only for work you trust it with.", "Allow full access"))) {
      return;
    }
    const onThisComputer = mode === "auto" && bot.computer === "local";
    if (
      onThisComputer &&
      !(await confirm(
        "Allow Approve for me on this computer?",
        `${bot.name} will click, type and run tools on your computer without asking first. Destructive and sensitive actions still stop. Continue only if you are watching.`,
        "Allow",
      ))
    ) {
      return;
    }
    setSaving(mode);
    setError("");
    try {
      const updated = await patchBot(session, bot.id, {
        approvalMode: mode,
        ...(mode === "full" ? { applyToAllThreads: true } : {}),
        ...(onThisComputer ? { acknowledgeLocalAuto: true } : {}),
      });
      mergeBot(updated);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(null);
    }
  };

  const removeRule = async (rule: CommandRule) => {
    if (!session || !(await confirm("Remove this command?", `${bot.name} will ask again before running:\n${rule.command}`, "Remove"))) return;
    setRemoving(rule.id);
    setRuleError("");
    try {
      const next = await removeCommandRule(session, bot.id, rule.id);
      allowlist.update(() => next);
    } catch (cause) {
      setRuleError(errorText(cause));
    } finally {
      setRemoving(null);
    }
  };

  const autoDetail = (detail: string) =>
    driver && !AUTO_REVIEW_DRIVERS.includes(driver) ? "This engine has no automatic review, so it asks you like Ask for approval." : detail;

  const rules = allowlist.data?.rules ?? [];
  const ruleNote = allowlist.data && !allowlist.data.supported
    ? "This engine cannot use saved commands. You can still remove existing ones."
    : `Each saved command lets ${bot.name} run that exact command in its folder without asking.`;

  return (
    <Screen>
      <ScreenHeader title="Permissions" />
      <SettingsScroll
        refreshing={allowlist.refreshing}
        onRefresh={clientOnly ? undefined : () => {
          void instances.reload(true);
          void allowlist.reload(true);
        }}
      >
        <Section>
          <Group>
            <Row leading={<BotAvatar bot={bot} session={session} size={36} />} title={bot.name} subtitle={`Currently: ${approvalLabel(bot.approvalMode, bot.autoApprove)}`} />
          </Group>
        </Section>

        <Section
          label="How should actions be approved?"
          note={clientOnly ? ADMIN_ONLY : current === "custom" ? "Custom approval comes from config.toml and can only be changed in the desktop app." : undefined}
        >
          <Group>
            {current === "custom" && <OptionRow title="Custom (config.toml)" subtitle="Uses permissions defined in config.toml." selected />}
            {choices.map((choice) => (
              <OptionRow
                key={choice.mode}
                title={choice.title}
                subtitle={choice.mode === "auto" ? autoDetail(choice.detail) : choice.detail}
                selected={(saving ?? current) === choice.mode}
                disabled={locked}
                onPress={() => void choose(choice.mode)}
              />
            ))}
          </Group>
          <InlineError text={error} />
        </Section>

        <Section label="Saved commands" note={clientOnly || allowlist.forbidden ? undefined : ruleNote}>
          {clientOnly || allowlist.forbidden ? (
            <Note>Sign in with your GMI key on this phone to manage saved commands.</Note>
          ) : allowlist.loading ? (
            <Group>
              <Row title="Loading saved commands" loading />
            </Group>
          ) : rules.length > 0 ? (
            <Group>
              {rules.map((rule) => (
                <Row
                  key={rule.id}
                  title={rule.command}
                  subtitle={`${folderName(rule.cwd)} · ${rule.providerInstanceId}`}
                  loading={removing === rule.id}
                  disabled={removing !== null}
                  chevron={false}
                  onPress={() => void removeRule(rule)}
                />
              ))}
            </Group>
          ) : (
            !allowlist.error && <Note>No commands saved yet.</Note>
          )}
          <InlineError text={ruleError || (allowlist.forbidden ? "" : allowlist.error)} />
        </Section>
      </SettingsScroll>
    </Screen>
  );
}

const permissionStyles = StyleSheet.create({
  loading: { marginTop: 48 },
});
