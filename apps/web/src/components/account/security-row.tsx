import type { ReactNode, Ref } from "react";

interface SecurityRowProps {
  title: string;
  // What holds now: the address, when the password changed, whether one-time codes are on.
  children: ReactNode;
  actions: ReactNode;
  // Below both, over the whole width: the passkeys.
  details?: ReactNode;
  testId: string;
  // Where focus goes when a dialog closes whose button is gone by then (FormDialog's `fallbackFocus`): to a button of
  // the row or, where it has none left, to the row itself.
  ref?: Ref<HTMLLIElement>;
}

// One part of the sign-in in the account's settings, with what changes it.
export function SecurityRow({ title, children, actions, details, testId, ref }: SecurityRowProps) {
  return (
    <li
      ref={ref}
      tabIndex={ref === undefined ? undefined : -1}
      className="flex flex-wrap items-center justify-between gap-4 p-4"
      data-testid={testId}
    >
      <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
        <h3 className="text-label">{title}</h3>
        <div className="text-caption text-muted">{children}</div>
      </div>
      <div className="flex flex-wrap gap-2">{actions}</div>
      {details !== undefined && <div className="w-full">{details}</div>}
    </li>
  );
}
