/** Days of daily statistics kept, the current UTC day included (spec 017 FR-7). */
export const HISTORY_DAYS = 30;

const DAY_MS = 86_400_000;

/** The UTC day of an instant as "YYYY-MM-DD". */
export function dayOf(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** The oldest day the history keeps when `today` is the current day: today minus 29 days. */
export function oldestKeptDay(today: string): string {
  return dayOf(Date.parse(`${today}T00:00:00Z`) - (HISTORY_DAYS - 1) * DAY_MS);
}
