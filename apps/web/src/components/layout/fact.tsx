import type { ReactNode } from "react";

interface FactProps {
  term: string;
  children: ReactNode;
  testId: string;
}

// One entry of a `dl` that shows what a decision is about: who asks, which account.
export function Fact({ term, children, testId }: FactProps) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-caption text-muted">{term}</dt>
      <dd className="text-label wrap-anywhere" data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}
