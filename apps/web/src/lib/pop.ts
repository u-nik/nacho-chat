// A counter pops when what it shows changes, not when it first shows (DESIGN.md, Focus and motion): neither while its
// data is still loading nor at the first value it has. What it shows is its text: past "99+" nothing changes anymore.
export interface PopState {
  shown: string;
  // Changes pop: the data is there, and nothing else shows the change already.
  active: boolean;
  // How often what it shows changed with a pop.
  pops: number;
  // The last change popped: a counter that appears with it pops too, one that appears with any other does not.
  popping: boolean;
}

export function nextPop(seen: PopState, shown: string, active: boolean): PopState {
  if (seen.shown === shown) {
    return seen.active === active ? seen : { ...seen, active };
  }
  const popping = seen.active && active;
  return { shown, active, pops: popping ? seen.pops + 1 : seen.pops, popping };
}

// The key of the counter: above 0 it pops, and as a new key it starts the animation again.
export function popKey(state: PopState): number {
  return state.popping ? state.pops : 0;
}
