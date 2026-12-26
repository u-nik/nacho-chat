import type { Locator, Page } from "@playwright/test";

/** What the date field and the time field of the page hold for an instant, and the instant itself. */
export interface Fields {
  date: string;
  time: string;
  iso: string;
}

/**
 * The fields for a time in the page's time zone: `ahead` milliseconds from the page's now, rounded up to the next full
 * minute, since a time field takes no seconds. With `days`, `hours` and `minutes`: that many days from today, at that
 * time.
 */
export async function fieldsAt(
  page: Page,
  at: { ahead: number } | { days: number; hours: number; minutes: number },
): Promise<Fields> {
  return page.evaluate((wanted): Fields => {
    const now = new Date();
    let instant: Date;
    if ("ahead" in wanted) {
      instant = new Date(now.getTime() + wanted.ahead);
      if (instant.getSeconds() !== 0 || instant.getMilliseconds() !== 0) {
        instant.setSeconds(60, 0);
      }
    } else {
      instant = new Date(now.getFullYear(), now.getMonth(), now.getDate() + wanted.days, wanted.hours, wanted.minutes);
    }
    const pad = (value: number) => String(value).padStart(2, "0");
    return {
      date: `${instant.getFullYear()}-${pad(instant.getMonth() + 1)}-${pad(instant.getDate())}`,
      time: `${pad(instant.getHours())}:${pad(instant.getMinutes())}`,
      iso: instant.toISOString(),
    };
  }, at);
}

/** Fills the open form with day and time and submits it. */
export async function pickTime(page: Page, form: Locator, fields: Fields): Promise<void> {
  await form.getByTestId("schedule-date").fill(fields.date);
  await form.getByTestId("schedule-time").fill(fields.time);
  await form.getByTestId("schedule-submit").click();
}
