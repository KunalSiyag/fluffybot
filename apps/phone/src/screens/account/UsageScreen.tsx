import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { loadPlans, loadUsage, type PlanRow, type PlanWindow, type UsageGroup, type UsageReport } from "../../api-settings";
import { BotAvatar } from "../../components/Avatar";
import { Icon } from "../../components/Icon";
import { Group, Note, Row, ScreenHeader } from "../../components/List";
import { Screen } from "../../components/Screen";
import type { ScreenProps } from "../../navigation";
import { useApp, useSession } from "../../store";
import { colors } from "../../theme";
import type { Bot } from "../../types";
import { botUsage, formatMoney, formatTokens, groupCost, plural, relativeTime, sumUsage, usageHeadline, type UsageTotals } from "./format";
import { InlineError, Meter, Section, Segmented, SettingsScroll, partStyles, useClientOnly, useResource } from "./parts";

type Breakdown = "bot" | "model";

const BREAKDOWNS = [
  { value: "bot", label: "Bots" },
  { value: "model", label: "Models" },
] as const;

function periodLabel(report: UsageReport): string {
  const format = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${format(report.from)} – ${format(report.to)}`;
}

function tokenLine(item: { input: number; output: number; turns: number }): string {
  return `${formatTokens(item.input)} in · ${formatTokens(item.output)} out · ${plural(item.turns, "turn")}`;
}

function TotalCard({ headline, caption }: { headline: string; caption: string }) {
  return (
    <View style={partStyles.card}>
      <Text style={[partStyles.bigNumber, partStyles.mono]}>{headline || "None yet"}</Text>
      <Text style={partStyles.caption}>{caption}</Text>
    </View>
  );
}

function MonthTotal({ report }: { report: UsageReport }) {
  const { total, billing } = report;
  const cost = groupCost(total, billing?.currency);
  return (
    <Section label={`This month · ${periodLabel(report)}`}>
      <Group>
        <TotalCard headline={usageHeadline(cost, total.input + total.output)} caption={cost ? tokenLine(total) : plural(total.turns, "turn")} />
        <Row title="Tokens in" value={formatTokens(total.input)} />
        <Row title="Tokens out" value={formatTokens(total.output)} />
        {total.cachedInput > 0 && <Row title="Cached tokens" value={formatTokens(total.cachedInput)} />}
        <Row title="Turns" value={total.turns.toLocaleString("en-US")} />
        {billing && total.billableUsd !== null && total.costUsd !== null && <Row title="Engine cost" value={formatMoney(total.costUsd)} />}
      </Group>
      {!!total.estimatedUsd && <Note>{`Includes ${formatMoney(total.estimatedUsd)} estimated from token counts.`}</Note>}
      {total.unpriced > 0 && <Note>{`${plural(total.unpriced, "turn")} had no price, so only their tokens are counted.`}</Note>}
    </Section>
  );
}

function Budget({ report }: { report: UsageReport }) {
  const budget = report.budget;
  if (!budget) return null;
  const tone = budget.exceeded ? "danger" : budget.warn ? "warn" : "normal";
  return (
    <Section label="Monthly budget">
      <Group>
        <View style={partStyles.card}>
          <View style={usageStyles.meterHead}>
            <Text style={usageStyles.meterTitle}>{`${formatMoney(budget.spentUsd)} of ${formatMoney(budget.monthlyUsd)}`}</Text>
            <Text style={[usageStyles.meterValue, tone !== "normal" && { color: tone === "danger" ? colors.danger : colors.warning }]}>{`${Math.round(budget.percent)}%`}</Text>
          </View>
          <Meter percent={budget.percent} tone={tone} />
          <Text style={partStyles.caption}>
            {budget.exceeded ? "The budget is used up for this month." : `You are warned at ${Math.round(budget.warnAtPercent)}%.`}
          </Text>
        </View>
      </Group>
    </Section>
  );
}

function botFor(bots: Bot[], key: string): Bot | undefined {
  const botId = key.startsWith("bot:") ? key.slice(4) : key;
  return bots.find((bot) => bot.id === botId);
}

function BreakdownRows({ groups, by, currency }: { groups: UsageGroup[]; by: Breakdown; currency: string | undefined }) {
  const bots = useApp((state) => state.bots);
  const session = useSession();
  if (groups.length === 0) return <Note>Nothing used yet this month.</Note>;
  const sorted = [...groups].sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0) || b.input + b.output - (a.input + a.output));
  return (
    <Group>
      {sorted.map((group) => {
        const bot = by === "bot" ? botFor(bots, group.key) : undefined;
        return (
          <Row
            key={group.key}
            leading={bot ? <BotAvatar bot={bot} session={session} size={32} /> : <Icon name={by === "bot" ? "person-circle-outline" : "cube-outline"} size={26} color={colors.muted} />}
            title={bot?.name ?? group.label}
            subtitle={tokenLine(group)}
            value={groupCost(group, currency) ?? undefined}
          />
        );
      })}
    </Group>
  );
}

function windowCaption(window: Pick<PlanWindow, "usedPercent" | "resetsAt">): string {
  const used = `${Math.round(window.usedPercent ?? 0)}% used`;
  const reset = window.resetsAt ? Date.parse(window.resetsAt) : NaN;
  return Number.isFinite(reset) ? `${used} · resets ${relativeTime(reset)}` : used;
}

function PlanWindowRow({ label, percent, caption }: { label: string; percent: number; caption: string }) {
  const tone = percent >= 90 ? "danger" : percent >= 75 ? "warn" : "normal";
  return (
    <View style={partStyles.card}>
      <View style={usageStyles.meterHead}>
        <Text style={usageStyles.meterTitle}>{label}</Text>
        <Text style={usageStyles.meterValue}>{caption}</Text>
      </View>
      <Meter percent={percent} tone={tone} />
    </View>
  );
}

function Plan({ plan }: { plan: PlanRow }) {
  const windows = [
    { label: "5-hour window", window: plan.fiveHour },
    { label: "Weekly", window: plan.weekly },
  ].filter((entry) => entry.window.available && entry.window.usedPercent !== null);
  return (
    <Section label={plan.plan ? `${plan.name} · ${plan.plan}` : plan.name}>
      <Group>
        {windows.map((entry) => (
          <PlanWindowRow key={entry.label} label={entry.label} percent={entry.window.usedPercent ?? 0} caption={windowCaption(entry.window)} />
        ))}
        {plan.extra.map((extra) => (
          <PlanWindowRow key={`extra:${extra.label}`} label={extra.label} percent={extra.usedPercent} caption={windowCaption(extra)} />
        ))}
        {windows.length === 0 && plan.extra.length === 0 && <Row title="No limits reported" />}
      </Group>
    </Section>
  );
}

function Plans({ plans }: { plans: PlanRow[] }) {
  const ready = plans.filter((plan) => plan.ok);
  const signedOut = plans.filter((plan) => !plan.ok && plan.error);
  if (ready.length === 0 && signedOut.length === 0) return null;
  return (
    <>
      {ready.map((plan) => <Plan key={plan.id} plan={plan} />)}
      {signedOut.length > 0 && (
        <Section label={ready.length ? undefined : "Plans"}>
          {signedOut.map((plan) => <Note key={plan.id}>{`${plan.name}: ${plan.error}`}</Note>)}
        </Section>
      )}
    </>
  );
}

function ConversationUsage({ totals }: { totals: UsageTotals }) {
  return (
    <Section label="Across your conversations" note="Sign in with your GMI key on this phone to see this month's spend, budget and plan limits.">
      <Group>
        <TotalCard
          headline={usageHeadline(totals.costUsd === null ? null : formatMoney(totals.costUsd), totals.input + totals.output)}
          caption={tokenLine(totals)}
        />
      </Group>
    </Section>
  );
}

export function UsageScreen(_props: ScreenProps<"Usage">) {
  const clientOnly = useClientOnly();
  const bots = useApp((state) => state.bots);
  const session = useSession();
  const [by, setBy] = useState<Breakdown>("bot");
  const byBot = useResource((current) => loadUsage(current, "bot"), !clientOnly);
  const byModel = useResource((current) => loadUsage(current, "model"), !clientOnly && by === "model");
  const plans = useResource(loadPlans, !clientOnly);
  const breakdown = by === "bot" ? byBot : byModel;
  const report = byBot.data;
  const fallback = clientOnly || byBot.forbidden;
  const perBot = fallback
    ? bots
      .map((bot) => ({ bot, totals: botUsage(bot) }))
      .filter((entry) => entry.totals.turns > 0)
      .sort((a, b) => (b.totals.costUsd ?? 0) - (a.totals.costUsd ?? 0) || b.totals.input - a.totals.input)
    : [];

  const refresh = () => {
    void byBot.reload(true);
    void plans.reload(true);
    if (by === "model") void byModel.reload(true);
  };

  return (
    <Screen>
      <ScreenHeader title="Usage" />
      <SettingsScroll refreshing={byBot.refreshing || plans.refreshing} onRefresh={fallback ? undefined : refresh}>
        {fallback ? (
          <>
            <ConversationUsage totals={sumUsage(bots.map(botUsage))} />
            <Section label="By bot">
              {perBot.length > 0 ? (
                <Group>
                  {perBot.map(({ bot, totals }) => (
                    <Row
                      key={bot.id}
                      leading={<BotAvatar bot={bot} session={session} size={32} />}
                      title={bot.name}
                      subtitle={tokenLine(totals)}
                      value={totals.costUsd === null ? undefined : formatMoney(totals.costUsd)}
                    />
                  ))}
                </Group>
              ) : (
                <Note>No usage yet.</Note>
              )}
            </Section>
          </>
        ) : (
          <>
            {report ? (
              <>
                <MonthTotal report={report} />
                <Budget report={report} />
              </>
            ) : (
              <Section>
                <Group>
                  <Row title="This month" loading={byBot.loading} />
                </Group>
                <InlineError text={byBot.error} />
              </Section>
            )}
            <Section label="Breakdown">
              <Segmented value={by} options={BREAKDOWNS} onChange={setBy} />
              {breakdown.data ? (
                <BreakdownRows groups={breakdown.data.groups} by={by} currency={breakdown.data.billing?.currency} />
              ) : (
                breakdown.loading && (
                  <Group>
                    <Row title="Loading" loading />
                  </Group>
                )
              )}
              <InlineError text={breakdown.error} />
            </Section>
            {plans.data && <Plans plans={plans.data} />}
            <InlineError text={plans.forbidden ? "" : plans.error} />
          </>
        )}
      </SettingsScroll>
    </Screen>
  );
}

const usageStyles = StyleSheet.create({
  meterHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 },
  meterTitle: { color: colors.text, fontSize: 17, flexShrink: 1 },
  meterValue: { color: colors.muted, fontSize: 14 },
});
