import { leftOutOf } from "@/lib/imports";
import { useLocale, useMessages } from "@/messages";
import type { SpaceImportContents } from "@/types";

// What an import brings, in numbers, and what stays behind; before it starts and in the report.
export function ImportContents({ contents }: { contents: SpaceImportContents }) {
  const texts = useMessages().imports.contents;
  const format = new Intl.NumberFormat(useLocale());
  const leftOut = leftOutOf(contents);
  return (
    <div className="flex flex-col gap-4" data-testid="import-contents">
      <dl className="flex flex-wrap gap-4">
        {(["channels", "messages", "members", "standIns"] as const).map((key) => (
          <div
            key={key}
            className="flex min-w-40 flex-1 flex-col gap-1 rounded-surface border border-border p-4"
            data-testid={`import-${key}`}
            data-count={contents[key]}
          >
            <dt className="text-caption text-muted">{texts[key]}</dt>
            <dd className="text-heading">{format.format(contents[key])}</dd>
          </div>
        ))}
      </dl>
      {leftOut.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="text-label">{texts.leftOut}</h3>
          <ul className="flex list-disc flex-col gap-1 pl-6 text-muted" data-testid="import-left-out">
            {leftOut.map(({ kind, count }) => (
              <li key={kind} data-kind={kind} data-count={count}>
                {texts.kinds[kind]({ count })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
