import type Database from 'better-sqlite3';
import { getStreak, upsertStreak, getDailyUsage, type Streak } from './db.js';
import type { Config } from './config.js';

function yesterday(dateStr: string): string {
  const d = new Date(dateStr);
  d.setDate(d.getDate() - 1);
  return d.toISOString().split('T')[0];
}

export interface StreakResult {
  currentStreak: number;
  longestStreak: number;
  streakMessage?: string;
  bankedMins: number;
}

export function updateStreak(
  db: Database.Database,
  config: Config,
  profileId: string,
  today: string,
  dailyMinsUsed: number,
  dailyLimit: number
): StreakResult {
  const streak = getStreak(db, profileId);
  const withinLimit = dailyMinsUsed <= dailyLimit;

  let newStreak = streak.current_streak;
  let bankedMins = streak.banked_mins;

  if (withinLimit && streak.last_streak_date) {
    const expectedYesterday = yesterday(today);
    if (streak.last_streak_date === expectedYesterday) {
      // Continuing streak
      newStreak = streak.current_streak + 1;
    } else if (streak.last_streak_date === today) {
      // Already updated today
      newStreak = streak.current_streak;
    } else {
      // Broke streak
      newStreak = 1;
    }
  } else if (withinLimit) {
    newStreak = 1;
  } else {
    // Over limit, reset streak
    newStreak = 0;
  }

  // Bank unused time if configured
  if (config.bankUnusedTime && withinLimit) {
    const saved = dailyLimit - dailyMinsUsed;
    if (saved > 0) {
      bankedMins = streak.banked_mins + saved;
    }
  }

  const longestStreak = Math.max(streak.longest_streak, newStreak);

  const updated: Streak = {
    profile_id: profileId,
    current_streak: newStreak,
    last_streak_date: today,
    longest_streak: longestStreak,
    banked_mins: bankedMins,
  };
  upsertStreak(db, updated);

  let streakMessage: string | undefined;
  if (newStreak >= 7) {
    streakMessage = `🔥 ${newStreak} days in a row of staying within your limit! You're absolutely crushing it!`;
  } else if (newStreak >= 3) {
    streakMessage = `🔥 Day ${newStreak} in a row of staying within your limit! Keep it up!`;
  } else if (newStreak === 1 && streak.current_streak === 0) {
    streakMessage = `✨ Great job staying within your limit today! That's how streaks start!`;
  }

  return { currentStreak: newStreak, longestStreak, streakMessage, bankedMins };
}

export function getChildWeeklySummary(
  totalMins: number,
  streak: Streak,
  dailyLimit: number
): string {
  const hours = Math.floor(totalMins / 60);
  const mins = Math.round(totalMins % 60);
  const timeStr = hours > 0 ? `${hours}h ${mins}min` : `${mins}min`;

  let summary = `📊 This week you used AI for ${timeStr}.`;

  if (streak.current_streak >= 5) {
    summary += ` You're on a ${streak.current_streak}-day streak of staying within your limit — that's amazing self-regulation! 🏆`;
  } else if (streak.current_streak >= 3) {
    summary += ` You're on a ${streak.current_streak}-day streak! 🔥 You're getting really good at wrapping up on time.`;
  } else {
    summary += ` You're getting the hang of managing your AI time!`;
  }

  if (streak.banked_mins > 0) {
    summary += ` You've banked ${Math.round(streak.banked_mins)} saved minutes for a future bonus day! 🌟`;
  }

  return summary;
}
