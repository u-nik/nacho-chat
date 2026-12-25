import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { composerActivity } from "../../src/lib/composer-activity.ts";

const REST = 300;

// A composer at rest, what it was told since (only changes) and a clock that moves when the test says so.
// `page.menu`: a menu or a popover is open somewhere.
function withComposer(run) {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const told = [];
    const page = { menu: false };
    let active = false;
    const composer = composerActivity(
      (next) => {
        if (next !== active) {
          active = next;
          told.push(next);
        }
      },
      REST,
      () => page.menu,
    );
    run(composer, told, (ms) => mock.timers.tick(ms), page);
  } finally {
    mock.timers.reset();
  }
}

test("the composer grows with the focus and goes back to one line once focus has been away for a moment", () => {
  withComposer((composer, told, tick) => {
    composer.focus();
    assert.deepEqual(told, [true], "at once: the person writes on");
    composer.blur();
    tick(REST - 1);
    assert.deepEqual(told, [true]);
    tick(1);
    assert.deepEqual(told, [true, false]);
  });
});

test("focus that moves on within the composer, into a menu for example, changes nothing", () => {
  withComposer((composer, told, tick) => {
    composer.focus();
    composer.blur();
    tick(REST - 1);
    composer.focus();
    tick(10 * REST);
    assert.deepEqual(told, [true]);
  });
});

test("nothing moves under a pressed pointer, neither when growing nor when going back", () => {
  withComposer((composer, told, tick) => {
    composer.press();
    composer.focus();
    tick(10 * REST);
    assert.deepEqual(told, [], "the click into the field is not over yet");
    composer.release(false);
    tick(0);
    assert.deepEqual(told, [true]);

    composer.press();
    composer.blur();
    tick(10 * REST);
    assert.deepEqual(told, [true], "someone selects text in the history");
    composer.release(true);
    tick(REST);
    assert.deepEqual(told, [true, false]);
  });
});

test("the second press of a double click finds everything where the first one did", () => {
  withComposer((composer, told, tick) => {
    composer.focus();
    composer.press();
    composer.blur();
    composer.release(true);
    tick(REST - 1);
    composer.press();
    tick(REST);
    assert.deepEqual(told, [true]);
    composer.release(true);
    tick(REST);
    assert.deepEqual(told, [true, false]);
  });
});

test("focus that got lost without a word counts as gone with the next press", () => {
  withComposer((composer, told, tick) => {
    composer.focus();
    composer.press();
    composer.release(true);
    tick(REST);
    assert.deepEqual(told, [true, false]);
  });
});

test("an open dialog keeps the composer as it is, and focus may come back from it", () => {
  withComposer((composer, told, tick) => {
    composer.focus();
    composer.hold(true);
    composer.blur();
    tick(10 * REST);
    assert.deepEqual(told, [true]);
    composer.hold(false);
    composer.focus();
    tick(10 * REST);
    assert.deepEqual(told, [true]);

    composer.hold(true);
    composer.blur();
    composer.hold(false);
    tick(REST);
    assert.deepEqual(told, [true, false], "without focus it rests after the dialog");
  });
});

test("a menu of a message stays where it opened: the composer waits until it is closed", () => {
  withComposer((composer, told, tick, page) => {
    composer.focus();
    composer.press();
    composer.blur();
    page.menu = true;
    composer.release(false);
    tick(10 * REST);
    assert.deepEqual(told, [true]);
    page.menu = false;
    tick(REST);
    assert.deepEqual(told, [true, false]);

    composer.focus();
    composer.blur();
    page.menu = true;
    tick(2 * REST);
    composer.stop();
    page.menu = false;
    tick(10 * REST);
    assert.deepEqual(told, [true, false, true], "gone while it waited");
  });
});

test("a composer that is gone changes nothing any more", () => {
  withComposer((composer, told, tick) => {
    composer.focus();
    composer.blur();
    composer.stop();
    tick(10 * REST);
    assert.deepEqual(told, [true]);
  });
});
