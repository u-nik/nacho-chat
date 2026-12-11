import { type CSSProperties, useMemo } from "react";
import { deriveTheme, formatShareCode, parseShareCode, THEME_TOKENS } from "@/lib/theme";
import { useMessages } from "@/messages";
import type { ThemeColors } from "@/types";

// The navigation and the content in the theme that the four colors make: the same tokens and classes as the app, set on
// this element instead of <html>.
export function ThemePreview({ colors }: { colors: ThemeColors }) {
  const texts = useMessages().members.profile.customColors;
  const code = formatShareCode(colors);
  const style = useMemo(() => {
    const parsed = parseShareCode(code);
    if (parsed === null) {
      return undefined;
    }
    const { tokens } = deriveTheme(parsed);
    return Object.fromEntries(THEME_TOKENS.map((token) => [`--${token}`, tokens[token]])) as CSSProperties;
  }, [code]);
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="text-label">{texts.preview}</figcaption>
      <div
        aria-hidden="true"
        style={style}
        className="flex h-36 overflow-hidden rounded-surface border border-border bg-background text-foreground"
        data-testid="custom-colors-preview"
      >
        <div className="nav-scope flex shrink-0">
          <div className="flex w-10 flex-col items-center gap-2 border-r border-border bg-sunken py-2">
            <span className="flex size-6 items-center justify-center rounded-control border border-foreground bg-surface text-caption">
              {texts.previewSpace.charAt(0)}
            </span>
          </div>
          <div className="flex w-28 flex-col gap-1 bg-background p-2">
            <span className="truncate px-2 text-label">{texts.previewSpace}</span>
            <span className="truncate nav-current rounded-control px-2 text-caption"># {texts.previewChannel}</span>
            <span className="truncate px-2 text-caption text-muted"># {texts.previewOther}</span>
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col justify-between gap-2 border-l border-border p-2">
          <div className="flex flex-col rounded-control border border-border bg-surface p-2">
            <span className="text-label">{texts.previewAuthor}</span>
            <span className="truncate text-caption text-muted">{texts.previewMessage}</span>
          </div>
          <span className="self-end rounded-control bg-accent px-3 text-label text-accent-foreground">
            {texts.previewAction}
          </span>
        </div>
      </div>
    </figure>
  );
}
