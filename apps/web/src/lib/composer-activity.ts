interface ComposerActivity {
  // The field took focus, or something else in the composer while the person is writing.
  focus: () => void;
  // Focus has left the composer.
  blur: () => void;
  press: () => void;
  // `lost`: nothing on the page has focus. An element that disappears or is disabled loses it without a word.
  release: (lost: boolean) => void;
  // A dialog of the composer is open: until it closes, the composer stays as it is.
  hold: (held: boolean) => void;
  stop: () => void;
}

// When the composer grows for whoever writes in it and when it goes back to one line, `restMs` after focus has left it.
// Its height never changes under a pressed pointer, nor between the two presses of a double click, and it does not go
// back while a menu or a popover is open (`anchored`), which moves with the row it belongs to: what the person points at
// in the history above it would move away.
export function composerActivity(
  apply: (active: boolean) => void,
  restMs: number,
  anchored: () => boolean,
): ComposerActivity {
  let wanted = false;
  let pressing = false;
  let held = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const rest = () => {
    if (anchored()) {
      timer = setTimeout(rest, restMs);
    } else {
      apply(false);
    }
  };
  const settle = () => {
    clearTimeout(timer);
    if (pressing) {
      return;
    }
    if (wanted) {
      // After the click that belongs to the released pointer.
      timer = setTimeout(() => apply(true), 0);
    } else if (!held) {
      timer = setTimeout(rest, restMs);
    }
  };

  return {
    focus: () => {
      wanted = true;
      if (!pressing) {
        clearTimeout(timer);
        apply(true);
      }
    },
    blur: () => {
      wanted = false;
      settle();
    },
    press: () => {
      pressing = true;
      clearTimeout(timer);
    },
    release: (lost) => {
      pressing = false;
      wanted = wanted && !lost;
      settle();
    },
    hold: (next) => {
      held = next;
      settle();
    },
    stop: () => clearTimeout(timer),
  };
}
