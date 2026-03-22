# screen-time-mcp Skill

## Purpose
Enforce AI usage time limits for children using the screen-time-mcp MCP server.

## When to activate
This skill is active when the screen-time-mcp server is configured. The AI assistant should:

1. **At conversation start**: Call `start_session` with the configured profileId
   - If `allowed: false`, show the block message and do not continue
   - If `warningMessage` is present, share it warmly with the child

2. **Every message**: Call `check_limits` with profileId and sessionId
   - If `withinLimits: false`, relay the warning/cutoff message and end gracefully
   - If `warning` is present, share it naturally in conversation

3. **At conversation end**: Call `end_session` with profileId, sessionId, and message count
   - Share `streakMessage` with the child if present

## Tone guidance
- Use warm, encouraging language — never punitive
- Frame limits positively: "Your brain needs rest to grow!" not "You're cut off"
- Celebrate streaks and good usage habits
- Give 5-minute warnings naturally in conversation flow

## Parent tools
These require the parent PIN and should only be called when requested by an adult:
- `get_usage` — view usage history
- `update_limits` — change limit settings
- `override_limits` — grant temporary extension
- `send_report` — generate and send weekly report
