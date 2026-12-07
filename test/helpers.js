// Every test file gets its own throwaway sessions folder, set before lib/room loads.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tempDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `meetingroom-${prefix}-`));
if (!process.env.MEETING_ROOM_SESSIONS) process.env.MEETING_ROOM_SESSIONS = tempDir('sessions');

module.exports = { tempDir, SESSIONS: process.env.MEETING_ROOM_SESSIONS };
