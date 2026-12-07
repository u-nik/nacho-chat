import { type RefObject, useLayoutEffect } from "react";

// Lässt ein Textfeld mit seinem Inhalt wachsen; die Grenze setzt `max-height` am Element, danach rollt es.
export function useAutosize(ref: RefObject<HTMLTextAreaElement | null>): void {
  // Ohne Abhängigkeiten: Die Höhe hängt am Text und an der Breite, und beides ändert sich nur mit einem Rendern.
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`;
  });
}
