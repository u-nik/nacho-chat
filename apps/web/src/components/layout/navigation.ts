import { createContext } from "react";

// The app shell has a navigation drawer: the window is narrow, and the Space rail and the sidebar are in it. Views put
// the button that opens it into their header.
export const NavigationContext = createContext(false);
