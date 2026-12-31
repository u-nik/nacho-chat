import { Mic, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { clipKinds } from "@/lib/clip-recorder";
import type { ClipKind } from "@/lib/clips";
import { useMessages } from "@/messages";
import type { ClipObstacle } from "./use-clip";

const ICONS = { audio: Mic, video: Video } satisfies Record<ClipKind, unknown>;

interface RecordButtonsProps {
  disabled: boolean;
  obstacle: ClipObstacle | null;
  // Why the next message takes no clip at all.
  reason: string | null;
  onStart: (kind: ClipKind) => void;
}

// Recording a clip, one button for sound and one for video. The browser asks for access only after the click. While no
// recording can begin, the name of the button says why.
export function RecordButtons({ disabled, obstacle, reason, onStart }: RecordButtonsProps) {
  const texts = useMessages().clip;
  const why = reason ?? (obstacle === null ? null : texts.unavailable[obstacle]);
  return clipKinds.map((kind) => {
    const Icon = ICONS[kind];
    const label = why === null ? texts.record[kind] : `${texts.record[kind]} (${why})`;
    return (
      <Button
        key={kind}
        variant="ghost"
        size="iconLg"
        aria-label={label}
        title={label}
        disabled={disabled || why !== null}
        onClick={() => onStart(kind)}
        data-testid={`composer-record-${kind}`}
      >
        <Icon aria-hidden="true" />
      </Button>
    );
  });
}
