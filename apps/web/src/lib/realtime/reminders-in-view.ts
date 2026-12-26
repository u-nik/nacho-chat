interface Reminder {
  spaceId: string;
  messageId: string;
}

interface Window<R extends Reminder, Text> {
  // Whether the person is not to be disturbed right now: then a reminder does not come up.
  hushed: () => Promise<boolean>;
  // The reminder's text; "gone" for one the person has dealt with or may not read any more.
  read: (reminder: R) => Promise<Text | "gone">;
  // Shows it. `closed` is to be called once it is out of view, whatever took it there.
  show: (reminder: R, text: Text, closed: () => void) => void;
  hide: (reminder: R) => void;
}

export interface Reminders<R> {
  // A reminder has come: it comes up in this window.
  tell: (reminder: R) => Promise<void>;
  // What the person saved in the Space has changed, or in any of them after a gap in the connection: a reminder they
  // have dealt with, perhaps on another device, goes.
  recheck: (spaceId?: string) => Promise<void>;
  // Nobody is signed in any more, or somebody else: nothing of the account stays in view.
  stop: () => void;
}

// Keeps track of the reminders a window shows, so that none stays there once it is dealt with: the time after which one
// goes by itself does not pass while nobody sees the window.
export function remindersInView<R extends Reminder, Text>({ hushed, read, show, hide }: Window<R, Text>): Reminders<R> {
  // In view or about to be, by the message: the next reminder of a message takes the place of the last.
  const shown = new Map<string, R>();

  const forget = (reminder: R): boolean =>
    shown.get(reminder.messageId) === reminder && shown.delete(reminder.messageId);

  return {
    tell: async (reminder) => {
      shown.set(reminder.messageId, reminder);
      const text = (await hushed()) ? "gone" : await read(reminder);
      if (text === "gone") {
        forget(reminder);
      } else if (shown.get(reminder.messageId) === reminder) {
        show(reminder, text, () => forget(reminder));
      }
    },
    recheck: async (spaceId) => {
      const affected = [...shown.values()].filter((reminder) => spaceId === undefined || reminder.spaceId === spaceId);
      await Promise.all(
        affected.map(async (reminder) => {
          if ((await read(reminder)) === "gone" && forget(reminder)) {
            hide(reminder);
          }
        }),
      );
    },
    stop: () => {
      const reminders = [...shown.values()];
      shown.clear();
      reminders.forEach(hide);
    },
  };
}
