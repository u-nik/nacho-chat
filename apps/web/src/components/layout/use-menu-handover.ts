import { useCallback, useRef } from "react";

interface MenuHandover {
  // Called by an entry of the menu that takes focus elsewhere.
  handOver: () => void;
  // For the menu's content: closing then leaves focus where the entry took it.
  onCloseAutoFocus: (event: Event) => void;
}

// A menu gives focus back to its button as it closes. Where an entry takes focus elsewhere, to a form in the menu's place
// or, from a menu within the menu, to a dialog, the button would take it away from there again.
export function useMenuHandover(): MenuHandover {
  const handsOver = useRef(false);
  return {
    handOver: useCallback(() => {
      handsOver.current = true;
    }, []),
    onCloseAutoFocus: useCallback((event) => {
      if (handsOver.current) {
        handsOver.current = false;
        event.preventDefault();
      }
    }, []),
  };
}
