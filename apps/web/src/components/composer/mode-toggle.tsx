import { type LucideIcon, Type } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { ComposerModeSetting } from "./use-composer-mode";
import type { RichField } from "./use-rich-field";

interface ModeToggleProps {
  setting: ComposerModeSetting;
  // The field of this composer or edit field: the one that shows after the switch takes focus.
  field: RichField;
  size: "icon" | "iconLg";
  // Another icon where the usual one already stands for something else.
  icon?: LucideIcon;
  testId: string;
}

// The switch between the rich-text field and the text field with Markdown (specification 3.7). It holds for the
// account, in every composer and edit field.
export function ModeToggle({ setting, field, size, icon: Icon = Type, testId }: ModeToggleProps) {
  const texts = useMessages().composer.format;
  const { mode } = setting;
  return (
    <Button
      variant="ghost"
      size={size}
      aria-label={texts.rich}
      aria-pressed={mode === "rich"}
      title={
        field.failed && mode === "rich"
          ? texts.richUnavailable
          : setting.unknown
            ? texts.modeUnknown
            : mode === "rich"
              ? texts.toMarkdown
              : texts.toRich
      }
      disabled={mode === null || !setting.changeable}
      className="border border-transparent aria-pressed:border-control aria-pressed:bg-surface-raised"
      onClick={() => {
        if (setting.change(mode === "rich" ? "markdown" : "rich")) {
          field.focusAfterSwitch();
        }
      }}
      data-testid={testId}
      data-mode={mode ?? "pending"}
      data-unavailable={field.failed && mode === "rich" ? "" : undefined}
    >
      <Icon aria-hidden="true" />
    </Button>
  );
}
