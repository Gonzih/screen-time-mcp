import type { Config, QuietHour } from './config.js';
import type Database from 'better-sqlite3';
import {
  getDailyUsage, getWeeklyTotal, getLastEndedSession,
  getActiveOverride, getSession
} from './db.js';

export type BlockReason = 'quiet_hours_night' | 'quiet_hours_morning' | 'daily_cap' | 'weekly_budget' | 'cool_down';

export interface LimitCheck {
  allowed: boolean;
  reason?: BlockReason;
  message?: string;
  minutesRemainingToday: number;
  minutesUsedToday: number;
  weeklyMinsUsed: number;
  weeklyMinsRemaining: number;
  warning?: string;
}

function toMinutes(timeStr: string): number {
  const [h, m] = timeStr.split(':').map(Number);
  return h * 60 + m;
}

function nowMinutes(): number {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
}

function isInQuietHour(qh: QuietHour): boolean {
  const nowMins = nowMinutes();
  const start = toMinutes(qh.start);
  const end = toMinutes(qh.end);

  if (start > end) {
    // crosses midnight: e.g. 21:00 - 07:00
    return nowMins >= start || nowMins < end;
  } else {
    return nowMins >= start && nowMins < end;
  }
}

function isMorningQuietHour(qh: QuietHour): boolean {
  // Morning quiet hours don't cross midnight
  const start = toMinutes(qh.start);
  const end = toMinutes(qh.end);
  return start < end && start < 12 * 60;
}

function getActiveQuietHour(quietHours: QuietHour[]): QuietHour | null {
  for (const qh of quietHours) {
    if (isInQuietHour(qh)) return qh;
  }
  return null;
}

function getTodayDate(): string {
  return new Date().toISOString().split('T')[0];
}

function getWeekBounds(): { weekStart: string; weekEnd: string } {
  const now = new Date();
  const day = now.getDay(); // 0=Sun
  const diffToMonday = (day + 6) % 7;
  const monday = new Date(now);
  monday.setDate(now.getDate() - diffToMonday);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  return {
    weekStart: monday.toISOString().split('T')[0],
    weekEnd: sunday.toISOString().split('T')[0],
  };
}

export function checkLimits(
  db: Database.Database,
  config: Config,
  profileId: string,
  sessionId?: string
): LimitCheck {
  const now = new Date().toISOString();
  const today = getTodayDate();
  const { weekStart, weekEnd } = getWeekBounds();

  const dailyUsage = getDailyUsage(db, profileId, today);
  const weeklyUsed = getWeeklyTotal(db, profileId, weekStart, weekEnd);

  // Add current session time if checking mid-session
  let currentSessionMins = 0;
  if (sessionId) {
    const session = getSession(db, sessionId);
    if (session && !session.ended_at) {
      const startedAt = new Date(session.started_at);
      currentSessionMins = (Date.now() - startedAt.getTime()) / 60000;
    }
  }

  const totalTodayMins = dailyUsage.total_mins + currentSessionMins;
  const totalWeeklyMins = weeklyUsed + currentSessionMins;

  // Check for active override
  const override = getActiveOverride(db, profileId, now);
  const overrideBonus = override ? override.extra_minutes : 0;
  const effectiveDailyLimit = config.dailyLimitMins + overrideBonus;

  const minutesUsedToday = totalTodayMins;
  const minutesRemainingToday = Math.max(0, effectiveDailyLimit - totalTodayMins);
  const weeklyMinsUsed = totalWeeklyMins;
  const weeklyMinsRemaining = Math.max(0, config.weeklyBudgetMins - totalWeeklyMins);

  // 1. Quiet hours check
  const activeQH = getActiveQuietHour(config.quietHours);
  if (activeQH) {
    const isMorning = isMorningQuietHour(activeQH);
    if (isMorning) {
      return {
        allowed: false,
        reason: 'quiet_hours_morning',
        message: `Good morning! AI time starts at ${activeQH.end} today. Go have breakfast 🥞`,
        minutesUsedToday,
        minutesRemainingToday,
        weeklyMinsUsed,
        weeklyMinsRemaining,
      };
    } else {
      return {
        allowed: false,
        reason: 'quiet_hours_night',
        message: `It's getting late! AI time is done for tonight. Sleep is when your brain locks in everything you learned today 🧠`,
        minutesUsedToday,
        minutesRemainingToday,
        weeklyMinsUsed,
        weeklyMinsRemaining,
      };
    }
  }

  // 2. Daily cap check
  if (totalTodayMins >= effectiveDailyLimit) {
    return {
      allowed: false,
      reason: 'daily_cap',
      message: `We've hit your daily AI time for today! 🌙 Your brain has done a lot today — rest is how it grows. See you tomorrow!`,
      minutesUsedToday,
      minutesRemainingToday: 0,
      weeklyMinsUsed,
      weeklyMinsRemaining,
    };
  }

  // 3. Weekly budget check (soft block — still allowed but warn)
  if (totalWeeklyMins >= config.weeklyBudgetMins) {
    return {
      allowed: true, // soft block: allowed but warned
      warning: `You've used your full weekly AI budget (${config.weeklyBudgetMins} min). Try to keep it brief — maybe just one quick question? 🌟`,
      minutesUsedToday,
      minutesRemainingToday,
      weeklyMinsUsed,
      weeklyMinsRemaining: 0,
    };
  }

  // 4. Cool-down check (only at session start, not mid-session)
  if (!sessionId) {
    const lastSession = getLastEndedSession(db, profileId);
    if (lastSession && lastSession.ended_at) {
      const lastEndMs = new Date(lastSession.ended_at).getTime();
      const minsAgo = (Date.now() - lastEndMs) / 60000;
      if (minsAgo < config.coolDownMins) {
        const minsLeft = Math.ceil(config.coolDownMins - minsAgo);
        return {
          allowed: false,
          reason: 'cool_down',
          message: `Your brain needs a short break! ☕ AI time resumes in ${minsLeft} minute${minsLeft !== 1 ? 's' : ''}. Go stretch, grab a snack, or look out the window for a bit.`,
          minutesUsedToday,
          minutesRemainingToday,
          weeklyMinsUsed,
          weeklyMinsRemaining,
        };
      }
    }
  }

  // 5. 5-minute warning before daily cutoff
  let warning: string | undefined;
  if (minutesRemainingToday <= 5 && minutesRemainingToday > 0) {
    warning = `Just so you know — we have about ${Math.ceil(minutesRemainingToday)} minute${minutesRemainingToday <= 1 ? '' : 's'} left for today. Anything important you want to wrap up? ⏰`;
  } else if (minutesRemainingToday <= 10) {
    warning = `About ${Math.ceil(minutesRemainingToday)} minutes of AI time left today. Start wrapping up! 🕐`;
  }

  // Session cap warning (if mid-session)
  if (sessionId && currentSessionMins >= config.sessionLimitMins - 5 && currentSessionMins < config.sessionLimitMins) {
    const sessionMinsLeft = config.sessionLimitMins - currentSessionMins;
    warning = warning || `This session is running long — about ${Math.ceil(sessionMinsLeft)} minute${sessionMinsLeft <= 1 ? '' : 's'} left in this session. Let's start wrapping up! 🎯`;
  }

  return {
    allowed: true,
    minutesUsedToday,
    minutesRemainingToday,
    weeklyMinsUsed,
    weeklyMinsRemaining,
    warning,
  };
}

export function checkSessionCap(
  db: Database.Database,
  config: Config,
  sessionId: string
): { overCap: boolean; message?: string; durationMins: number } {
  const session = getSession(db, sessionId);
  if (!session) return { overCap: false, durationMins: 0 };

  const startedAt = new Date(session.started_at);
  const durationMins = (Date.now() - startedAt.getTime()) / 60000;

  if (durationMins >= config.sessionLimitMins) {
    return {
      overCap: true,
      durationMins,
      message: `This session has reached the ${config.sessionLimitMins}-minute limit! 🌟 You've done great work. Time to take a break and let it sink in. Come back in ${config.coolDownMins} minutes!`,
    };
  }

  return { overCap: false, durationMins };
}
