interface ImportProgressProps {
  label: string;
  percent: number;
  // The percentage in words, below the bar.
  text: string;
}

// How far an upload or an import is.
export function ImportProgress({ label, percent, text }: ImportProgressProps) {
  return (
    <div className="flex flex-col gap-1">
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={text}
        className="h-2 overflow-hidden rounded-full border border-border bg-surface-raised"
        data-testid="import-progress"
        data-percent={percent}
      >
        <div
          className="h-full rounded-full bg-accent transition-[width] motion-reduce:transition-none"
          style={{ width: `${percent}%` }}
        />
      </div>
      <p aria-hidden="true" className="text-caption text-muted tabular-nums">
        {text}
      </p>
    </div>
  );
}
