import { Fragment } from "react";

// The parts of a line with a dot between them, "@design · 2 members": the dot is for the eye, screen readers read the
// parts one after the other.
export function Dotted({ parts }: { parts: readonly string[] }) {
  return parts.map((part, index) => (
    <Fragment key={part}>
      {index > 0 && (
        <>
          {" "}
          <span aria-hidden="true">·</span>{" "}
        </>
      )}
      {part}
    </Fragment>
  ));
}
