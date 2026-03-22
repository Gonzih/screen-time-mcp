#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { loadConfig } from './config.js';
import { getDb, insertSession, endSession, getDailyUsage, getUsageRange, upsertDailyUsage, insertOverride, getStreak } from './db.js';
import { checkLimits, checkSessionCap } from './limits.js';
import { updateStreak } from './gamification.js';
import { sendWeeklyReport, buildDailySummary, sendTelegram } from './reports.js';
const config = loadConfig();
const db = getDb(config.dbPath);
const server = new McpServer({
    name: 'screen-time-mcp',
    version: '0.1.0',
});
// ─── start_session ───────────────────────────────────────────────────────────
server.tool('start_session', 'Call at the start of every AI session. Checks if the session is allowed based on configured limits.', {
    profileId: z.string().describe('Child profile ID'),
}, async ({ profileId }) => {
    const limitCheck = checkLimits(db, config, profileId);
    if (!limitCheck.allowed) {
        return {
            content: [{
                    type: 'text',
                    text: JSON.stringify({
                        allowed: false,
                        reason: limitCheck.reason,
                        message: limitCheck.message,
                        minutesUsedToday: limitCheck.minutesUsedToday,
                        minutesRemainingToday: limitCheck.minutesRemainingToday,
                    }),
                }],
        };
    }
    const sessionId = randomUUID();
    const now = new Date().toISOString();
    insertSession(db, { id: sessionId, profile_id: profileId, started_at: now });
    return {
        content: [{
                type: 'text',
                text: JSON.stringify({
                    allowed: true,
                    sessionId,
                    minutesRemainingToday: limitCheck.minutesRemainingToday,
                    minutesUsedToday: limitCheck.minutesUsedToday,
                    weeklyMinsRemaining: limitCheck.weeklyMinsRemaining,
                    warningMessage: limitCheck.warning,
                }),
            }],
    };
});
// ─── check_limits ─────────────────────────────────────────────────────────────
server.tool('check_limits', 'Call periodically (every message) and at session end to check if limits are still within bounds.', {
    profileId: z.string().describe('Child profile ID'),
    sessionId: z.string().describe('Active session ID from start_session'),
}, async ({ profileId, sessionId }) => {
    const limitCheck = checkLimits(db, config, profileId, sessionId);
    const sessionCheck = checkSessionCap(db, config, sessionId);
    const withinLimits = limitCheck.allowed && !sessionCheck.overCap;
    let warning = limitCheck.warning;
    if (sessionCheck.overCap) {
        warning = sessionCheck.message;
    }
    if (!limitCheck.allowed) {
        warning = limitCheck.message;
    }
    return {
        content: [{
                type: 'text',
                text: JSON.stringify({
                    withinLimits,
                    minutesUsedToday: limitCheck.minutesUsedToday,
                    minutesRemaining: limitCheck.minutesRemainingToday,
                    weeklyMinsUsed: limitCheck.weeklyMinsUsed,
                    weeklyMinsRemaining: limitCheck.weeklyMinsRemaining,
                    sessionDurationMins: sessionCheck.durationMins,
                    warning,
                }),
            }],
    };
});
// ─── end_session ──────────────────────────────────────────────────────────────
server.tool('end_session', 'Call when the session ends. Records duration, updates daily usage, and returns streak info.', {
    profileId: z.string().describe('Child profile ID'),
    sessionId: z.string().describe('Session ID from start_session'),
    messageCount: z.number().optional().describe('Number of messages exchanged'),
}, async ({ profileId, sessionId, messageCount }) => {
    const now = new Date().toISOString();
    const today = new Date().toISOString().split('T')[0];
    const sessionCheck = checkSessionCap(db, config, sessionId);
    const durationMins = sessionCheck.durationMins;
    endSession(db, sessionId, now, durationMins, messageCount || 0);
    upsertDailyUsage(db, profileId, today, durationMins, 1);
    const dailyUsage = getDailyUsage(db, profileId, today);
    const streakResult = updateStreak(db, config, profileId, today, dailyUsage.total_mins, config.dailyLimitMins);
    // Optional daily Telegram summary
    if (config.dailyReport && config.telegramBotToken && config.telegramParentChatId) {
        const summary = buildDailySummary(config, config.childName, dailyUsage.total_mins, dailyUsage.session_count);
        sendTelegram(config.telegramBotToken, config.telegramParentChatId, summary).catch(() => { });
    }
    return {
        content: [{
                type: 'text',
                text: JSON.stringify({
                    sessionDuration_mins: Math.round(durationMins * 10) / 10,
                    totalToday_mins: Math.round(dailyUsage.total_mins * 10) / 10,
                    streak: streakResult.currentStreak,
                    streakMessage: streakResult.streakMessage,
                    bankedMins: streakResult.bankedMins,
                    childSummary: streakResult.streakMessage || `Session done! ${Math.round(durationMins)} minutes today.`,
                }),
            }],
    };
});
// ─── get_usage ────────────────────────────────────────────────────────────────
server.tool('get_usage', 'Parent tool: get usage stats for a profile over recent days.', {
    profileId: z.string().describe('Child profile ID'),
    days: z.number().optional().describe('Number of days to look back (default: 7)'),
}, async ({ profileId, days = 7 }) => {
    const today = new Date();
    const from = new Date(today);
    from.setDate(today.getDate() - days + 1);
    const fromDate = from.toISOString().split('T')[0];
    const toDate = today.toISOString().split('T')[0];
    const entries = getUsageRange(db, profileId, fromDate, toDate);
    const totalMins = entries.reduce((sum, e) => sum + e.total_mins, 0);
    const avgDailyMins = entries.length > 0 ? totalMins / days : 0;
    const streak = getStreak(db, profileId);
    return {
        content: [{
                type: 'text',
                text: JSON.stringify({
                    entries,
                    totalMins: Math.round(totalMins * 10) / 10,
                    avgDailyMins: Math.round(avgDailyMins * 10) / 10,
                    currentStreak: streak.current_streak,
                    longestStreak: streak.longest_streak,
                    bankedMins: streak.banked_mins,
                }),
            }],
    };
});
// ─── update_limits ────────────────────────────────────────────────────────────
server.tool('update_limits', 'Parent tool: update limit settings for a profile at runtime.', {
    profileId: z.string().describe('Child profile ID'),
    settings: z.object({
        dailyLimitMins: z.number().optional(),
        sessionLimitMins: z.number().optional(),
        weeklyBudgetMins: z.number().optional(),
        coolDownMins: z.number().optional(),
    }).describe('Settings to update (only provided fields are updated)'),
}, async ({ profileId, settings }) => {
    // Runtime config mutation (persists for current process)
    if (settings.dailyLimitMins !== undefined)
        config.dailyLimitMins = settings.dailyLimitMins;
    if (settings.sessionLimitMins !== undefined)
        config.sessionLimitMins = settings.sessionLimitMins;
    if (settings.weeklyBudgetMins !== undefined)
        config.weeklyBudgetMins = settings.weeklyBudgetMins;
    if (settings.coolDownMins !== undefined)
        config.coolDownMins = settings.coolDownMins;
    return {
        content: [{
                type: 'text',
                text: JSON.stringify({
                    updated: true,
                    profileId,
                    currentLimits: {
                        dailyLimitMins: config.dailyLimitMins,
                        sessionLimitMins: config.sessionLimitMins,
                        weeklyBudgetMins: config.weeklyBudgetMins,
                        coolDownMins: config.coolDownMins,
                    },
                    note: 'Changes are in-memory only. Update your .env file to persist across restarts.',
                }),
            }],
    };
});
// ─── override_limits ──────────────────────────────────────────────────────────
server.tool('override_limits', 'Parent tool: temporarily extend daily limit with a PIN.', {
    profileId: z.string().describe('Child profile ID'),
    pin: z.string().describe('Parent PIN'),
    extraMinutes: z.number().describe('How many extra minutes to grant'),
}, async ({ profileId, pin, extraMinutes }) => {
    if (pin !== config.parentOverridePin) {
        return {
            content: [{
                    type: 'text',
                    text: JSON.stringify({ granted: false, reason: 'Invalid PIN' }),
                }],
        };
    }
    const now = new Date();
    const expiresAt = new Date(now.getTime() + extraMinutes * 60 * 1000).toISOString();
    insertOverride(db, {
        id: randomUUID(),
        profile_id: profileId,
        granted_at: now.toISOString(),
        expires_at: expiresAt,
        extra_minutes: extraMinutes,
    });
    return {
        content: [{
                type: 'text',
                text: JSON.stringify({
                    granted: true,
                    extraMinutes,
                    expiresAt,
                    message: `Override granted! ${extraMinutes} extra minutes until ${new Date(expiresAt).toLocaleTimeString()}.`,
                }),
            }],
    };
});
// ─── send_report ──────────────────────────────────────────────────────────────
server.tool('send_report', 'Parent tool: generate and send the weekly usage report via Telegram.', {
    profileId: z.string().describe('Child profile ID'),
}, async ({ profileId }) => {
    const { reportText, sent } = await sendWeeklyReport(db, config, profileId);
    return {
        content: [{
                type: 'text',
                text: JSON.stringify({
                    sent,
                    reportText,
                    telegramConfigured: !!(config.telegramBotToken && config.telegramParentChatId),
                }),
            }],
    };
});
// ─── Start server ─────────────────────────────────────────────────────────────
async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error('screen-time-mcp running on stdio');
}
main().catch(console.error);
