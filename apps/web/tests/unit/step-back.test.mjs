import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { afterStepBack, heldNavigations, stepBack, steppingBack } from "../../src/lib/step-back.ts";

// A history as the router has it, whose browser carries out a step back only when `arrive` is called.
function lateHistory() {
  const subscribers = new Set();
  const history = {
    location: { state: { __TSR_index: 1 } },
    steps: [],
    subscribe: (subscriber) => {
      subscribers.add(subscriber);
      return () => subscribers.delete(subscriber);
    },
    back: (options) => history.steps.push(options),
    report: (type, index) => {
      history.location = { state: { __TSR_index: index } };
      for (const subscriber of [...subscribers]) {
        subscriber({ location: history.location, action: { type } });
      }
    },
    arrive: () => history.report("BACK", 0),
    listening: () => subscribers.size,
  };
  return history;
}

function recorded() {
  const went = [];
  const navigate = afterStepBack(async ({ to }) => {
    went.push(to);
    if (to === "/broken") {
      throw new Error("broken");
    }
  });
  return { went, navigate };
}

const held = () => heldNavigations.getState().waiting.length;

const settled = () => new Promise((resolve) => setImmediate(resolve));

test("without a step on its way, a navigation goes at once", async () => {
  const { went, navigate } = recorded();
  const done = navigate({ to: "/roles" });
  assert.deepEqual(went, ["/roles"]);
  assert.equal(held(), 0);
  await done;
});

test("a navigation waits until the step back has arrived, and keeps its order and its outcome", async () => {
  const history = lateHistory();
  const { went, navigate } = recorded();
  const step = stepBack(history);
  assert.deepEqual(history.steps, [{ ignoreBlocker: true }]);
  const first = navigate({ to: "/roles" });
  const second = navigate({ to: "/broken" });
  await settled();
  assert.deepEqual(went, []);
  assert.equal(held(), 2);

  // Whoever listens to the history as well still recognizes the client's own step.
  let own = null;
  history.subscribe(() => {
    own = steppingBack();
  });
  history.arrive();
  assert.equal(own, true);
  // At once, before the router loads the page the step led to.
  assert.deepEqual(went, ["/roles", "/broken"]);
  assert.equal(held(), 0);
  await step;
  assert.equal(steppingBack(), false);
  await first;
  await assert.rejects(second, /broken/);
  assert.deepEqual(went, ["/roles", "/broken"]);
  assert.equal(held(), 0);
  assert.equal(history.listening(), 1);

  void navigate({ to: "/members" });
  assert.equal(went.at(-1), "/members");
});

test("a navigation that another one starts as it goes is not lost", async () => {
  const history = lateHistory();
  const went = [];
  const navigate = afterStepBack(async ({ to }) => {
    went.push(to);
    if (to === "/") {
      await navigate({ to: "/roles" });
    }
  });
  const step = stepBack(history);
  const done = navigate({ to: "/" });
  history.arrive();
  await step;
  await done;
  assert.deepEqual(went, ["/", "/roles"]);
  assert.equal(held(), 0);
});

test("only a step that leads to another entry is an arrival", async () => {
  const history = lateHistory();
  const { went, navigate } = recorded();
  const step = stepBack(history);
  void navigate({ to: "/roles" });
  history.report("REPLACE", 1);
  history.report("PUSH", 2);
  history.report("BACK", 1);
  await settled();
  assert.deepEqual(went, []);
  assert.equal(steppingBack(), true);
  history.arrive();
  await step;
  assert.deepEqual(went, ["/roles"]);
});

test("a step that never arrives holds a navigation up for a second, not forever", async (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const history = lateHistory();
  const { went, navigate } = recorded();
  const step = stepBack(history);
  void navigate({ to: "/roles" });
  mock.timers.tick(999);
  await settled();
  assert.deepEqual(went, []);
  mock.timers.tick(1);
  await step;
  assert.deepEqual(went, ["/roles"]);
  assert.equal(history.listening(), 0);
});
