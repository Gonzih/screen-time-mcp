import Database from 'better-sqlite3';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
let _db = null;
export function getDb(dbPath) {
    if (_db)
        return _db;
    mkdirSync(dirname(dbPath), { recursive: true });
    _db = new Database(dbPath);
    _db.pragma('journal_mode = WAL');
    initSchema(_db);
    return _db;
}
function initSchema(db) {
    db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      duration_mins REAL,
      messages_exchanged INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS daily_usage (
      profile_id TEXT,
      date TEXT,
      total_mins REAL DEFAULT 0,
      session_count INTEGER DEFAULT 0,
      PRIMARY KEY (profile_id, date)
    );

    CREATE TABLE IF NOT EXISTS weekly_reports (
      profile_id TEXT,
      week_start TEXT,
      total_mins REAL,
      days_active INTEGER,
      avg_session_mins REAL,
      longest_session_mins REAL,
      report_text TEXT,
      sent_at TEXT,
      PRIMARY KEY (profile_id, week_start)
    );

    CREATE TABLE IF NOT EXISTS overrides (
      id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL,
      granted_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      extra_minutes REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS streaks (
      profile_id TEXT PRIMARY KEY,
      current_streak INTEGER DEFAULT 0,
      last_streak_date TEXT,
      longest_streak INTEGER DEFAULT 0,
      banked_mins REAL DEFAULT 0
    );
  `);
}
export function insertSession(db, session) {
    db.prepare(`
    INSERT INTO sessions (id, profile_id, started_at, messages_exchanged)
    VALUES (?, ?, ?, 0)
  `).run(session.id, session.profile_id, session.started_at);
}
export function getSession(db, sessionId) {
    return db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
}
export function endSession(db, sessionId, endedAt, durationMins, messageCount) {
    db.prepare(`
    UPDATE sessions SET ended_at = ?, duration_mins = ?, messages_exchanged = ? WHERE id = ?
  `).run(endedAt, durationMins, messageCount, sessionId);
}
export function getLastEndedSession(db, profileId) {
    return db.prepare(`
    SELECT * FROM sessions WHERE profile_id = ? AND ended_at IS NOT NULL ORDER BY ended_at DESC LIMIT 1
  `).get(profileId);
}
export function getActiveSession(db, profileId) {
    return db.prepare(`
    SELECT * FROM sessions WHERE profile_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1
  `).get(profileId);
}
export function getDailyUsage(db, profileId, date) {
    const row = db.prepare('SELECT * FROM daily_usage WHERE profile_id = ? AND date = ?').get(profileId, date);
    return row || { profile_id: profileId, date, total_mins: 0, session_count: 0 };
}
export function upsertDailyUsage(db, profileId, date, addMins, addSessions) {
    db.prepare(`
    INSERT INTO daily_usage (profile_id, date, total_mins, session_count)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(profile_id, date) DO UPDATE SET
      total_mins = total_mins + excluded.total_mins,
      session_count = session_count + excluded.session_count
  `).run(profileId, date, addMins, addSessions);
}
export function getUsageRange(db, profileId, fromDate, toDate) {
    return db.prepare(`
    SELECT * FROM daily_usage WHERE profile_id = ? AND date >= ? AND date <= ? ORDER BY date ASC
  `).all(profileId, fromDate, toDate);
}
export function getWeeklyTotal(db, profileId, weekStart, weekEnd) {
    const row = db.prepare(`
    SELECT COALESCE(SUM(total_mins), 0) as total FROM daily_usage
    WHERE profile_id = ? AND date >= ? AND date <= ?
  `).get(profileId, weekStart, weekEnd);
    return row.total;
}
export function insertOverride(db, override) {
    db.prepare(`
    INSERT INTO overrides (id, profile_id, granted_at, expires_at, extra_minutes)
    VALUES (?, ?, ?, ?, ?)
  `).run(override.id, override.profile_id, override.granted_at, override.expires_at, override.extra_minutes);
}
export function getActiveOverride(db, profileId, now) {
    return db.prepare(`
    SELECT * FROM overrides WHERE profile_id = ? AND expires_at > ? ORDER BY expires_at DESC LIMIT 1
  `).get(profileId, now);
}
export function getStreak(db, profileId) {
    const row = db.prepare('SELECT * FROM streaks WHERE profile_id = ?').get(profileId);
    return row || { profile_id: profileId, current_streak: 0, last_streak_date: null, longest_streak: 0, banked_mins: 0 };
}
export function upsertStreak(db, streak) {
    db.prepare(`
    INSERT INTO streaks (profile_id, current_streak, last_streak_date, longest_streak, banked_mins)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(profile_id) DO UPDATE SET
      current_streak = excluded.current_streak,
      last_streak_date = excluded.last_streak_date,
      longest_streak = excluded.longest_streak,
      banked_mins = excluded.banked_mins
  `).run(streak.profile_id, streak.current_streak, streak.last_streak_date, streak.longest_streak, streak.banked_mins);
}
export function insertWeeklyReport(db, report) {
    db.prepare(`
    INSERT OR REPLACE INTO weekly_reports
      (profile_id, week_start, total_mins, days_active, avg_session_mins, longest_session_mins, report_text, sent_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(report.profile_id, report.week_start, report.total_mins, report.days_active, report.avg_session_mins, report.longest_session_mins, report.report_text, report.sent_at);
}
export function getSessionsForWeek(db, profileId, weekStart, weekEnd) {
    return db.prepare(`
    SELECT * FROM sessions WHERE profile_id = ? AND started_at >= ? AND started_at <= ? AND ended_at IS NOT NULL
  `).all(profileId, weekStart, weekEnd);
}
