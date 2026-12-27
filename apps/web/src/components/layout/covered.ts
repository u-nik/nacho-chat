import { createContext } from "react";

// A layer of the page lies over this area: in a narrow window, the thread over its conversation. The area stays
// mounted, but nobody sees it: its history reads nothing, its composer records nothing, and it does not set the window
// title.
export const CoveredContext = createContext(false);
