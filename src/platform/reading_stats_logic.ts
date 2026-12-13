export interface DailyReadingStat {
  /** Local calendar date in `YYYY-MM-DD` format. */
  date: string;
  activeSeconds: number;
  documentIds: string[];
}

export interface ReadingSummary {
  todayMinutes: number;
  streakDays: number;
  inProgressCount: number;
}

const MIN_STREAK_SECONDS = 60;

/** Local calendar date key (`YYYY-MM-DD`). */
export function localDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + deltaDays);
  return localDateKey(dt);
}

/**
 * Compute today's active reading minutes and consecutive reading streak.
 *
 * A day counts toward the streak once the user has at least 60 active reading
 * seconds on that day. If today is still under 60s but yesterday qualified,
 * the streak continues backwards from yesterday so the morning state doesn't
 * look broken before the day's first session.
 */
export function computeReadingSummary(
  stats: DailyReadingStat[],
  todayKey: string,
  inProgressCount: number,
): ReadingSummary {
  const byDate = new Map<string, number>();
  for (const row of stats) {
    if (!row?.date) continue;
    const secs =
      typeof row.activeSeconds === "number" && Number.isFinite(row.activeSeconds)
        ? Math.max(0, row.activeSeconds)
        : 0;
    byDate.set(row.date, (byDate.get(row.date) ?? 0) + secs);
  }

  const todaySecs = byDate.get(todayKey) ?? 0;
  const todayMinutes = Math.floor(todaySecs / 60);

  let cursor = todayKey;
  if (todaySecs < MIN_STREAK_SECONDS) {
    const yesterday = shiftDateKey(todayKey, -1);
    if ((byDate.get(yesterday) ?? 0) >= MIN_STREAK_SECONDS) {
      cursor = yesterday;
    } else {
      return {
        todayMinutes,
        streakDays: 0,
        inProgressCount: Math.max(0, inProgressCount),
      };
    }
  }

  let streakDays = 0;
  while ((byDate.get(cursor) ?? 0) >= MIN_STREAK_SECONDS) {
    streakDays++;
    cursor = shiftDateKey(cursor, -1);
  }

  return {
    todayMinutes,
    streakDays,
    inProgressCount: Math.max(0, inProgressCount),
  };
}
