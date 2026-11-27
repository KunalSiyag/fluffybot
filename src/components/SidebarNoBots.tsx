import { t } from "@/lib/i18n";
import { useChiefStepOpen } from "@/lib/default-bot";
import { useStore } from "@/state/store";

/** The sidebar while the first run's Chief step is open over an app with no bots of the person's own yet. */
export function SidebarNoBots() {
  const { state } = useStore();
  const chiefStep = useChiefStepOpen();
  if (!chiefStep || state.bots.some((bot) => !bot.hidden && !bot.defaultBot)) return null;
  return <p data-sidebar-empty="" className="px-5 pt-4 text-[13px] leading-[18px] text-ink-tertiary">{t("onboarding.shell.noBots")}</p>;
}
