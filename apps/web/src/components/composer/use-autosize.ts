import { type RefObject, useLayoutEffect } from "react";

// Lets a text field grow with its content; `max-height` on the element sets the limit, after which it scrolls.
export function useAutosize(ref: RefObject<HTMLTextAreaElement | null>): void {
  // Without dependencies: the height depends on the text and the width, and both change only with a render.
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`;
  });
}
