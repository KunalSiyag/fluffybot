import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import type { Bot } from "@/state/store";
import type { MascotFaceColor } from "../../shared/bot-avatar";
import { fluffyCoat, type FluffyCoat } from "../../shared/fluffy";
import type { AvatarPatch } from "./avatar-editing";
import { Segmented } from "./bot-panel/rows";

const COATS: ReadonlyArray<{ value: FluffyCoat; label: LocaleKey; stored: MascotFaceColor | null }> = [
  { value: "snow", label: "botIdentity.faceColor.white", stored: null },
  { value: "night", label: "botIdentity.faceColor.black", stored: "black" },
];

export function MascotFaceColorPicker({ bot, disabled, onPatch }: {
  bot: Bot;
  disabled: boolean;
  onPatch: (patch: AvatarPatch) => void;
}) {
  return (
    <div className="mt-3">
      <div className="mb-1.5 text-[12px] text-ink-secondary">{t("botIdentity.faceColor")}</div>
      <Segmented
        attr="data-avatar-face-color"
        label={t("botIdentity.faceColor")}
        value={fluffyCoat(bot.mascotFaceColor)}
        onChange={(coat) => onPatch({ mascotFaceColor: COATS.find((choice) => choice.value === coat)?.stored ?? null })}
        options={COATS.map(({ value, label }) => ({ value, label: t(label), disabled }))}
      />
    </div>
  );
}
