/** Calendar days in the time zone of the browser, written as YYYY-MM-DD. */

export function localDay(date: Date): string {
  const month: string = String(date.getMonth() + 1).padStart(2, "0");
  const day: string = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function startOfDay(day: string, offset: number = 0): Date {
  const [year, month, date]: number[] = day.split("-").map(Number);
  return new Date(year, month - 1, date + offset);
}

export function shiftDay(day: string, offset: number): string {
  return localDay(startOfDay(day, offset));
}

/** [from, to) as UTC instants. A day has 23 or 25 hours when the clock changes. */
export function dayRange(day: string): { from: string; to: string } {
  return { from: startOfDay(day).toISOString(), to: startOfDay(day, 1).toISOString() };
}
