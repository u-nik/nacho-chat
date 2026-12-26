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
  onStart: (kind: ClipKind) => void;
}

// Recording a clip, one button for sound and one for video. The browser asks for access only after the click. While no
// recording can begin, the name of the button says why.
export function RecordButtons({ disabled, obstacle, onStart }: RecordButtonsProps) {
  const texts = useMessages().clip;
  return clipKinds.map((kind) => {
    const Icon = ICONS[kind];
    const label = obstacle === null ? texts.record[kind] : `${texts.record[kind]} (${texts.unavailable[obstacle]})`;
    return (
      <Button
        key={kind}
        variant="ghost"
        size="iconLg"
        aria-label={label}
        title={label}
        disabled={disabled || obstacle !== null}
        onClick={() => onStart(kind)}
        data-testid={`composer-record-${kind}`}
      >
        <Icon aria-hidden="true" />
      </Button>
    );
  });
}
