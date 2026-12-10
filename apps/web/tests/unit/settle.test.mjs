import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { settler } from "../../src/lib/settle.ts";

// A clock that only moves when the test says so.
function withClock(run) {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    run((ms) => mock.timers.tick(ms));
  } finally {
    mock.timers.reset();
  }
}

test("a burst of typing is passed on once, after the typing has rested", () => {
  withClock((tick) => {
    const asked = [];
    const search = settler("", 150, (value) => asked.push(value));
    for (const typed of ["a", "ad", "ada"]) {
      search.type(typed);
      tick(100);
    }
    assert.deepEqual(asked, [], "nothing goes out while the typing goes on");
    tick(49);
    assert.deepEqual(asked, []);
    tick(1);
    assert.deepEqual(asked, ["ada"]);
    tick(1000);
    assert.deepEqual(asked, ["ada"], "and only once");
  });
});

test("a value that is typed again does not start the wait over", () => {
  withClock((tick) => {
    const asked = [];
    const search = settler("", 150, (value) => asked.push(value));
    search.type("ada");
    tick(100);
    // A render without a keystroke reports the same text again.
    search.type("ada");
    tick(50);
    assert.deepEqual(asked, ["ada"]);
  });
});

test("whoever types back to what was asked last waits for nothing and asks nothing", () => {
  withClock((tick) => {
    const asked = [];
    const search = settler("ada", 150, (value) => asked.push(value));
    search.type("adam");
    tick(100);
    search.type("ada");
    tick(1000);
    assert.deepEqual(asked, []);
    search.type("adam");
    tick(150);
    search.type("ada");
    tick(150);
    assert.deepEqual(asked, ["adam", "ada"], "once passed on, the earlier value is a new one again");
  });
});

test("stopping ends the wait: whoever closes the field asks nothing more", () => {
  withClock((tick) => {
    const asked = [];
    const search = settler("", 150, (value) => asked.push(value));
    search.type("ada");
    tick(100);
    search.stop();
    tick(1000);
    assert.deepEqual(asked, []);
  });
});

test("a value is compared by identity: the composer passes on what it searches as one memoized object", () => {
  withClock((tick) => {
    const asked = [];
    const members = { kind: "member", query: "ada" };
    const search = settler(null, 150, (value) => asked.push(value));
    search.type(members);
    tick(150);
    search.type(members);
    tick(150);
    assert.deepEqual(asked, [members]);
    search.type(null);
    tick(150);
    assert.deepEqual(asked, [members, null]);
  });
});
