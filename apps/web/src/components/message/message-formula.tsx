import type { ComponentProps } from "react";
import type { ExtraProps } from "react-markdown";
import { formulaOf } from "@/lib/markdown";
import { Formula, PassingFormula } from "./formula";

// A formula in a message's text (drawFormulas in src/lib/markdown.ts).
export function MessageFormula({ node }: ComponentProps<"var"> & ExtraProps) {
  return <Formula {...formulaOf(node)} />;
}

// The same in a text that must not outlast the component that shows it.
export function PassingMessageFormula({ node }: ComponentProps<"var"> & ExtraProps) {
  return <PassingFormula {...formulaOf(node)} />;
}
