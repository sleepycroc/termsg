const CLOCK_12H = /(오전|오후)\s*(\d{1,2}):(\d{2})/;
const CLOCK_24H = /^(\d{1,2}):(\d{2})$/;
const MONTH_DAY = /^(\d{1,2})월\s*(\d{1,2})일$/;
const FULL_DATE = /^(\d{4})[.년]\s*(\d{1,2})[.월]\s*(\d{1,2})[.일]?/;
const RELATIVE_DAYS: Readonly<Record<string, number>> = { 어제: 1, 그저께: 2 };

function startOfDay(day: Date): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate());
}

function withClock(day: Date, hours: number, minutes: number): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes);
}

export function isClock(text: string): boolean {
  return CLOCK_12H.test(text) || CLOCK_24H.test(text.trim());
}

/** `오후 3:15` / `15:15` on the given day. */
export function parseClock(text: string, day: Date): Date | undefined {
  const twelve = CLOCK_12H.exec(text);
  if (twelve !== null) {
    const hour = Number(twelve[2]) % 12;
    return withClock(day, twelve[1] === "오후" ? hour + 12 : hour, Number(twelve[3]));
  }
  const twentyFour = CLOCK_24H.exec(text.trim());
  return twentyFour === null
    ? undefined
    : withClock(day, Number(twentyFour[1]), Number(twentyFour[2]));
}

/** `2026년 12월 16일 화요일` or `2026. 12. 16.` as the start of that day. */
export function parseDate(text: string): Date | undefined {
  const match = FULL_DATE.exec(text.trim());
  return match === null
    ? undefined
    : new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/** The chat list's last-activity stamp: a clock (today), 어제, 그저께, `12월 3일` or a full date. */
export function parseListTime(text: string, now: Date): Date | undefined {
  const trimmed = text.trim();
  const clock = parseClock(trimmed, now);
  if (clock !== undefined) return clock;
  const daysAgo = RELATIVE_DAYS[trimmed];
  if (daysAgo !== undefined) {
    const today = startOfDay(now);
    return new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo);
  }
  const monthDay = MONTH_DAY.exec(trimmed);
  if (monthDay !== null) {
    const thisYear = new Date(now.getFullYear(), Number(monthDay[1]) - 1, Number(monthDay[2]));
    return thisYear > now
      ? new Date(now.getFullYear() - 1, thisYear.getMonth(), thisYear.getDate())
      : thisYear;
  }
  return parseDate(trimmed);
}

export function isUnreadCount(text: string): boolean {
  return /^[\d,]+\+?$/.test(text.trim());
}
