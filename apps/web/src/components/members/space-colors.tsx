import { Check, Palette } from "lucide-react";
import { useId, useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { NACHO_COLORS, THEME_PRESETS, type ThemePresetId } from "@/constants/themes";
import { asShown, sameColors } from "@/lib/theme";
import { useMessages } from "@/messages";
import type { Space, ThemeColors } from "@/types";
import { ColorSwatch } from "./color-swatch";
import { CustomColorsForm } from "./custom-colors-form";
import { useSpaceColors } from "./use-space-colors";

const TILE =
  "flex h-full w-full flex-col gap-2 rounded-control border border-border bg-surface p-2 text-left text-label transition-colors hover:bg-surface-raised aria-pressed:border-control aria-pressed:bg-surface-raised data-[selected=true]:border-control data-[selected=true]:bg-surface-raised";

type Current = "nacho" | ThemePresetId | "custom";

function currentOf(colors: ThemeColors | null): Current {
  if (colors === null) {
    return "nacho";
  }
  return THEME_PRESETS.find((preset) => sameColors(preset.colors, colors))?.id ?? "custom";
}

interface TileProps {
  label: string;
  colors: ThemeColors;
  pressed: boolean;
  onPress: () => void;
  preset: Current;
  autoFocus: boolean;
}

function Tile({ label, colors, pressed, onPress, preset, autoFocus }: TileProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onPress}
      className={TILE}
      data-autofocus={autoFocus || undefined}
      data-testid="space-colors-tile"
      data-preset={preset}
    >
      <ColorSwatch colors={colors} />
      <span className="flex items-center gap-1">
        <span className="truncate">{label}</span>
        {pressed && <Check aria-hidden="true" className="size-4 shrink-0" />}
      </span>
    </button>
  );
}

// "Colors" in "Your profile in this space": Nacho's own, the presets, and the person's own four. A tile applies and
// saves at once; "Custom colors …" opens the dialog for four of one's own. With `autoFocus`, the dialog's focus starts
// at the tile in use.
export function SpaceColors({ space, autoFocus }: { space: Space; autoFocus: boolean }) {
  const texts = useMessages().members.profile.colors;
  const headingId = useId();
  const { colors, choose, pending } = useSpaceColors(space);
  const [custom, setCustom] = useState(false);
  const current = currentOf(colors);
  const pick = (next: ThemeColors | null) => {
    if (next === null ? colors !== null : colors === null || !sameColors(next, colors)) {
      choose(next);
    }
  };
  return (
    <section
      aria-labelledby={headingId}
      aria-busy={pending}
      className="flex flex-col gap-3"
      data-testid="space-colors"
      data-current={current}
    >
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="text-label">
          {texts.title}
        </h3>
        <p className="text-caption text-muted">{texts.text}</p>
      </div>
      <ul className="grid grid-cols-2 gap-2 min-[400px]:grid-cols-3">
        <li>
          <Tile
            label={texts.nacho}
            colors={NACHO_COLORS}
            pressed={current === "nacho"}
            onPress={() => pick(null)}
            preset="nacho"
            autoFocus={autoFocus && current === "nacho"}
          />
        </li>
        {THEME_PRESETS.map((preset) => (
          <li key={preset.id}>
            <Tile
              label={texts.presets[preset.id]}
              colors={preset.colors}
              pressed={current === preset.id}
              onPress={() => pick(preset.colors)}
              preset={preset.id}
              autoFocus={autoFocus && current === preset.id}
            />
          </li>
        ))}
        <li>
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={() => setCustom(true)}
            className={TILE}
            data-selected={current === "custom"}
            data-autofocus={(autoFocus && current === "custom") || undefined}
            data-testid="space-colors-custom"
          >
            {colors !== null && current === "custom" ? (
              <ColorSwatch colors={colors} />
            ) : (
              <span className="flex h-12 items-center justify-center rounded-control border border-dashed border-border">
                <Palette aria-hidden="true" className="size-4 text-muted" />
              </span>
            )}
            <span className="flex items-center gap-1">
              <span className="truncate">{texts.custom}</span>
              {current === "custom" && (
                <>
                  <Check aria-hidden="true" className="size-4 shrink-0" />
                  <span className="sr-only">{texts.selected}</span>
                </>
              )}
            </span>
          </button>
        </li>
      </ul>
      {/* What is drawn: saving without a change then stores what the person saw. */}
      <CustomColorsDialog
        open={custom}
        onOpenChange={setCustom}
        space={space}
        initial={asShown(colors ?? NACHO_COLORS)}
      />
    </section>
  );
}

interface CustomColorsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  space: Space;
  initial: ThemeColors;
}

function CustomColorsDialog({ open, onOpenChange, space, initial }: CustomColorsDialogProps) {
  const texts = useMessages().members.profile.customColors;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title}
      description={texts.description}
      size="xl"
      testId="custom-colors-dialog"
    >
      <CustomColorsForm space={space} initial={initial} />
    </FormDialog>
  );
}
