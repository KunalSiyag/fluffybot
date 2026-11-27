import { useState } from "react";
import { analyticsEnabled, setAnalyticsEnabled } from "@/lib/analytics";
import { t } from "@/lib/i18n";
import { SettingRow, Switch } from "./SettingsPrimitives";

/** analytics.ts has no project token to send to, so FluffyBot offers no switch and analytics stay off. */
export const ANALYTICS_OFFERED = false;

export function AnalyticsRow({ simple = false }: { simple?: boolean }) {
  return ANALYTICS_OFFERED ? <AnalyticsSwitchRow simple={simple} /> : null;
}

function AnalyticsSwitchRow({ simple }: { simple: boolean }) {
  const [on, setOn] = useState(analyticsEnabled);
  return (
    <SettingRow title={t("settings.analytics.title")} subtitle={t(simple ? "settings.simple.analytics" : "settings.analytics.subtitle")}>
      <Switch
        checked={on}
        aria-label={t("settings.analytics.aria")}
        onClick={() => {
          const next = !on;
          setAnalyticsEnabled(next);
          setOn(next);
        }}
      />
    </SettingRow>
  );
}
