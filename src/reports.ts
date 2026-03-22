import type Database from 'better-sqlite3';
import type { Config } from './config.js';
import {
  getUsageRange, getSessionsForWeek, insertWeeklyReport,
  type DailyUsage, type Session
} from './db.js';

function formatMins(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  return h > 0 ? `${h}h ${m}min` : `${m}min`;
}

function getWeekBounds(weekStart?: string): { weekStart: string; weekEnd: string } {
  if (weekStart) {
    const end = new Date(weekStart);
    end.setDate(end.getDate() + 6);
    return { weekStart, weekEnd: end.toISOString().split('T')[0] };
  }
  const now = new Date();
  const day = now.getDay();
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

export function buildWeeklyReport(
  db: Database.Database,
  config: Config,
  profileId: string,
  childName: string
): string {
  const { weekStart, weekEnd } = getWeekBounds();
  const entries: DailyUsage[] = getUsageRange(db, profileId, weekStart, weekEnd);
  const sessions: Session[] = getSessionsForWeek(db, profileId, weekStart + 'T00:00:00.000Z', weekEnd + 'T23:59:59.999Z');

  const totalMins = entries.reduce((sum, e) => sum + e.total_mins, 0);
  const daysActive = entries.filter(e => e.total_mins > 0).length;
  const sessionCount = sessions.length;
  const avgSessionMins = sessionCount > 0 ? totalMins / sessionCount : 0;
  const longestSession = sessions.reduce((max, s) => Math.max(max, s.duration_mins || 0), 0);

  const daysWithinLimit = entries.filter(e => e.total_mins <= config.dailyLimitMins).length;

  // Find most active day
  const mostActiveEntry = entries.reduce((max, e) => e.total_mins > (max?.total_mins || 0) ? e : max, entries[0]);

  // Week range display
  const start = new Date(weekStart);
  const end = new Date(weekEnd);
  const months = ['January', 'February', 'March', 'April', 'May', 'June',
                  'July', 'August', 'September', 'October', 'November', 'December'];
  const weekRange = `${months[start.getMonth()]} ${start.getDate()}–${end.getDate()}`;

  let report = `📅 ${childName}'s AI week — ${weekRange}\n\n`;
  report += `Total time: ${formatMins(totalMins)} (daily avg: ${formatMins(totalMins / 7)})\n`;
  report += `Daily limit: ${config.dailyLimitMins} min — stayed within limit ${daysWithinLimit}/7 days ${daysWithinLimit >= 6 ? '✅' : daysWithinLimit >= 4 ? '🆗' : '⚠️'}\n`;
  report += `Sessions: ${sessionCount} total, avg ${formatMins(avgSessionMins)} each\n\n`;

  if (mostActiveEntry) {
    const overBy = mostActiveEntry.total_mins - config.dailyLimitMins;
    const dayName = new Date(mostActiveEntry.date).toLocaleDateString('en-US', { weekday: 'long' });
    if (overBy > 0) {
      report += `Most active: ${dayName} (${formatMins(mostActiveEntry.total_mins)} — went over by ${formatMins(overBy)})\n`;
    } else {
      report += `Most active: ${dayName} (${formatMins(mostActiveEntry.total_mins)})\n`;
    }
  }

  report += `\nThis week's insight: ${childName} is averaging ${formatMins(avgSessionMins)} per session across ${sessionCount} sessions. `;
  if (avgSessionMins > 20) {
    report += `Longer sessions suggest focused work — great for deep learning! Consider short breaks between sessions.\n`;
  } else {
    report += `Short sessions suggest good self-regulation habits!\n`;
  }

  const weeklyMinsDown = 0; // Would need prior week data for comparison
  report += `\nWeekly budget: ${formatMins(totalMins)} of ${formatMins(config.weeklyBudgetMins)} used (${Math.round((totalMins / config.weeklyBudgetMins) * 100)}%)`;

  return report;
}

export function buildDailySummary(
  config: Config,
  childName: string,
  totalMins: number,
  sessionCount: number
): string {
  const withinLimit = totalMins <= config.dailyLimitMins;
  const status = withinLimit ? '✅ Within limit' : `⚠️ Over by ${formatMins(totalMins - config.dailyLimitMins)}`;
  return `📊 ${childName}'s AI time today: ${formatMins(totalMins)}/${formatMins(config.dailyLimitMins)}. ${sessionCount} session${sessionCount !== 1 ? 's' : ''}. ${status}`;
}

export async function sendTelegram(
  botToken: string,
  chatId: string,
  text: string
): Promise<boolean> {
  try {
    const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function sendWeeklyReport(
  db: Database.Database,
  config: Config,
  profileId: string
): Promise<{ reportText: string; sent: boolean }> {
  const reportText = buildWeeklyReport(db, config, profileId, config.childName);
  const now = new Date().toISOString();

  let sent = false;
  if (config.telegramBotToken && config.telegramParentChatId) {
    sent = await sendTelegram(config.telegramBotToken, config.telegramParentChatId, reportText);
  }

  const { weekStart, weekEnd } = getWeekBounds();
  const entries: DailyUsage[] = getUsageRange(db, profileId, weekStart, weekEnd);
  const sessions: Session[] = getSessionsForWeek(db, profileId, weekStart + 'T00:00:00.000Z', weekEnd + 'T23:59:59.999Z');
  const totalMins = entries.reduce((sum, e) => sum + e.total_mins, 0);
  const daysActive = entries.filter(e => e.total_mins > 0).length;
  const sessionCount = sessions.length;
  const avgSessionMins = sessionCount > 0 ? totalMins / sessionCount : 0;
  const longestSession = sessions.reduce((max, s) => Math.max(max, s.duration_mins || 0), 0);

  insertWeeklyReport(db, {
    profile_id: profileId,
    week_start: weekStart,
    total_mins: totalMins,
    days_active: daysActive,
    avg_session_mins: avgSessionMins,
    longest_session_mins: longestSession,
    report_text: reportText,
    sent_at: sent ? now : null,
  });

  return { reportText, sent };
}
