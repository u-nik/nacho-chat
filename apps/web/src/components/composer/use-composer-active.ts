import { type FocusEvent, useEffect, useState } from "react";
import { COMPOSER_REST_MS } from "@/constants/chat";
import { composerActivity } from "@/lib/composer-activity";

// What opens next to its trigger and stays there (components/ui): a menu, a popover.
const ANCHORED = '[data-slot="dropdown-menu-content"], [data-slot="popover-content"]';

interface ComposerActive {
  active: boolean;
  // For the form of the composer. React also passes on what happens in its menus and popovers, wherever they render.
  onFocus: (event: FocusEvent) => void;
  onBlur: (event: FocusEvent) => void;
}

// Whether the person is writing: from the moment the field takes focus until focus has left the whole composer. Only
// then does the composer take more than one line (DESIGN.md). `held`: a dialog of the composer is open.
export function useComposerActive(field: () => HTMLElement | null, held: boolean): ComposerActive {
  const [active, setActive] = useState(false);
  const [activity] = useState(() =>
    composerActivity(setActive, COMPOSER_REST_MS, () => document.querySelector(ANCHORED) !== null),
  );

  useEffect(() => {
    const press = () => activity.press();
    const release = () => activity.release(document.activeElement === null || document.activeElement === document.body);
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    // Not every browser reports the end of a press that opens the system's menu or turns into a drag.
    window.addEventListener("contextmenu", release, true);
    window.addEventListener("dragstart", release, true);
    return () => {
      activity.stop();
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
      window.removeEventListener("contextmenu", release, true);
      window.removeEventListener("dragstart", release, true);
    };
  }, [activity]);

  useEffect(() => activity.hold(held), [activity, held]);

  return {
    active,
    onFocus: (event) => {
      // At rest, a button of the composer does its work without the composer growing.
      if (active || field()?.contains(event.target)) {
        activity.focus();
      }
    },
    onBlur: (event) => {
      // When the window loses focus, the element keeps it and gets it back with the window.
      if (document.activeElement !== event.target) {
        activity.blur();
      }
    },
  };
}
