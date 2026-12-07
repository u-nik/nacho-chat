import { type ReactNode, useId } from "react";

interface SectionProps {
  title: string;
  description?: string;
  children: ReactNode;
  testId?: string;
}

// A section within a view, with its own heading.
export function Section({ title, description, children, testId }: SectionProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4" data-testid={testId}>
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-heading">
          {title}
        </h2>
        {description !== undefined && <p className="text-caption text-muted">{description}</p>}
      </div>
      {children}
    </section>
  );
}
