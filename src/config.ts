import { homedir } from 'os';
import { join } from 'path';

export interface QuietHour {
  start: string; // "21:00"
  end: string;   // "07:00"
}

export interface Config {
  profileId: string;
  childName: string;
  dbPath: string;

  // Limits
  dailyLimitMins: number;
  sessionLimitMins: number;
  weeklyBudgetMins: number;
  coolDownMins: number;
  parentOverridePin: string;

  // Quiet hours (parsed from "21:00-07:00,07:00-08:00")
  quietHours: QuietHour[];

  // Reporting
  telegramBotToken: string | null;
  telegramParentChatId: string | null;
  reportDay: string; // "sunday"
  dailyReport: boolean;

  // Gamification
  bankUnusedTime: boolean;
}

function parseQuietHours(raw: string): QuietHour[] {
  if (!raw) return [];
  return raw.split(',').map(range => {
    const [start, end] = range.trim().split('-');
    return { start, end };
  });
}

export function loadConfig(): Config {
  const dbPath = process.env.SCREEN_TIME_DB
    ? process.env.SCREEN_TIME_DB.replace(/^~/, homedir())
    : join(homedir(), '.screen-time-mcp', 'usage.sqlite');

  return {
    profileId: process.env.SCREEN_TIME_PROFILE_ID || 'default',
    childName: process.env.SCREEN_TIME_CHILD_NAME || 'Child',
    dbPath,
    dailyLimitMins: Number(process.env.DAILY_LIMIT_MINS || 45),
    sessionLimitMins: Number(process.env.SESSION_LIMIT_MINS || 30),
    weeklyBudgetMins: Number(process.env.WEEKLY_BUDGET_MINS || 240),
    coolDownMins: Number(process.env.COOL_DOWN_MINS || 30),
    parentOverridePin: process.env.PARENT_OVERRIDE_PIN || '1234',
    quietHours: parseQuietHours(process.env.QUIET_HOURS || '21:00-07:00'),
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || null,
    telegramParentChatId: process.env.TELEGRAM_PARENT_CHAT_ID || null,
    reportDay: (process.env.REPORT_DAY || 'sunday').toLowerCase(),
    dailyReport: process.env.DAILY_REPORT === 'true',
    bankUnusedTime: process.env.BANK_UNUSED_TIME === 'true',
  };
}
