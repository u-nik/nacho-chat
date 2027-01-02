import { createElement, type ReactNode } from "react";
import type { FormulaElement } from "@/lib/formula-tree";

// The elements of a formula, made one by one: what the worker answers never becomes HTML by itself.
function drawn({ name, attributes, style, children }: FormulaElement, key?: number): ReactNode {
  return createElement(
    name,
    { ...attributes, style, key },
    ...children.map((child, index) => (typeof child === "string" ? child : drawn(child, index))),
  );
}

export function FormulaDrawing({ formula }: { formula: FormulaElement }) {
  return drawn(formula);
}
