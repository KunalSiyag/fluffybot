// Dev-only gallery of Fluffy, served at /fluffy-preview.html; not in the packaged app.
// ?skin=midnight|daylight|…&still=1
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { FluffyAvatar } from "@/components/FluffyAvatar";
import { SKIN_IDS, type SkinId } from "@/lib/skins";
import { FLUFFY_COLORS, FLUFFY_LOOKS, FLUFFY_POSES, type FluffyMood } from "../shared/fluffy";
import "./styles.css";

const query = new URLSearchParams(window.location.search);
const skin = (SKIN_IDS as readonly string[]).includes(query.get("skin") ?? "") ? (query.get("skin") as SkinId) : "midnight";
const animated = query.get("still") !== "1";
document.documentElement.dataset.skin = skin;

const COLORS = Object.keys(FLUFFY_COLORS);
const LOOKS = Object.entries(FLUFFY_LOOKS);
const MOODS = Object.keys(FLUFFY_POSES) as FluffyMood[];
const SIZES = [16, 20, 24, 28, 36, 44, 64];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-[13px] font-medium uppercase tracking-wide text-ink-tertiary">{title}</h2>
      <div className="flex flex-wrap items-end gap-5">{children}</div>
    </section>
  );
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <figure className="flex flex-col items-center gap-1.5">
      {children}
      <figcaption className="text-[11px] text-ink-secondary">{label}</figcaption>
    </figure>
  );
}

function Gallery() {
  return (
    <main className="flex min-h-screen flex-col gap-8 bg-app p-8 text-ink">
      <Section title="Moods">
        {MOODS.map((mood, index) => (
          <Labelled key={mood} label={mood}>
            <FluffyAvatar size={112} color={COLORS[index % COLORS.length]} mood={mood} animated={animated} trackPointer />
          </Labelled>
        ))}
      </Section>
      <Section title="Moods on a tile">
        {MOODS.map((mood, index) => (
          <Labelled key={mood} label={mood}>
            <FluffyAvatar size={56} color={COLORS[index % COLORS.length]} mood={mood} animated={animated} />
          </Labelled>
        ))}
      </Section>
      <Section title="Colours">
        {COLORS.map((color) => (
          <Labelled key={color} label={color}>
            <FluffyAvatar size={56} color={color} animated={false} />
          </Labelled>
        ))}
      </Section>
      <Section title="Looks">
        {LOOKS.map(([id, look], index) => (
          <Labelled key={id} label={look.name}>
            <FluffyAvatar size={96} color={COLORS[(index + 2) % COLORS.length]} look={look} coat={index % 4 === 3 ? "night" : "snow"} animated={animated} />
          </Labelled>
        ))}
      </Section>
      <Section title="Sizes">
        {SIZES.map((size) => (
          <Labelled key={size} label={`${size}`}>
            <FluffyAvatar size={size} color="chrome" animated={false} />
          </Labelled>
        ))}
        {SIZES.map((size) => (
          <Labelled key={`night-${size}`} label={`${size}`}>
            <FluffyAvatar size={size} color="orange" coat="night" look={FLUFFY_LOOKS.hexagon} animated={false} />
          </Labelled>
        ))}
      </Section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><Gallery /></StrictMode>);
