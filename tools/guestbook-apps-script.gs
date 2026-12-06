// Receives wedding guestbook entries from js/wedding-guestbook.js and stores them in the
// Google Sheet this script is attached to. Holds no secrets: safe to commit.
//
// Setup (once):
//   1. Create a new Google Sheet in your personal Google account.
//   2. In the Sheet, open Extensions > Apps Script.
//   3. Replace everything in Code.gs with this file, then save.
//   4. Click Deploy > New deployment. Choose the type "Web app", set "Execute as" to Me and
//      "Who has access" to Anyone, then click Deploy and authorize the script when asked.
//   5. Copy the web app URL (it ends in /exec).
//   6. Paste it into SYNC_URL at the top of js/wedding-guestbook.js.
// The script creates the Entries and History tabs on the first entry.
//
// Changing this script later: edit it, then use Deploy > Manage deployments, edit the
// existing deployment and pick "New version". The web app URL stays the same.
//
// Tabs:
//   Entries  one row per guest, updated in place, so it always shows the latest entry
//   History  a new row for every save, to show what changed and when
//
// Guarding against junk: the endpoint is public, so the script checks every entry and
// rejects anything malformed. Entries that fill in the hidden "website" trap field (bots
// do, people can't see it) are dropped silently. An entry can only replace the row with
// its own random ID, which other people can't guess.

var ENTRIES_TAB = 'Entries';
var HISTORY_TAB = 'History';
var HEADERS = ['Entry ID', 'Guest type', 'Name', 'Note', 'First signed', 'Last updated'];
var TYPES = ['family', 'friend', 'hasher'];
var NAME_MAX = 80;
var NOTE_MAX = 1000;

function doPost(e) {
  var result;
  try {
    var data = JSON.parse(e.postData.contents);
    result = handleEntry(data, SpreadsheetApp.getActiveSpreadsheet(), LockService.getScriptLock());
  } catch (err) {
    result = { ok: false, error: 'Bad request' };
  }
  return ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

// Returns { ok: true, updatedAt } when the entry is stored (or already was), or
// { ok: false, error } when it's rejected.
function handleEntry(data, spreadsheet, lock) {
  if (!data || typeof data !== 'object') return { ok: false, error: 'Bad request' };
  if (data.website) return { ok: true, updatedAt: data.updatedAt }; // trap field: drop quietly

  var entry = validate(data);
  if (typeof entry === 'string') return { ok: false, error: entry };

  lock.waitLock(10000);
  try {
    var entries = tab(spreadsheet, ENTRIES_TAB);
    var row = findRow(entries, entry.id);
    var values = [entry.id, entry.type, safeText(entry.name), safeText(entry.note),
      entry.signedAt, entry.updatedAt];

    if (row) {
      var stored = entries.getRange(row, 1, 1, HEADERS.length).getValues()[0];
      // Compared to the second, since Sheets may not keep milliseconds.
      var storedTime = seconds(stored[5]);
      var incomingTime = seconds(entry.updatedAt);
      // A retry of a save we already have: nothing to do.
      if (storedTime === incomingTime) return { ok: true, updatedAt: data.updatedAt };
      // An older save arriving late: log it, but keep the newer entry in place.
      if (storedTime < incomingTime) {
        entries.getRange(row, 1, 1, HEADERS.length).setValues([values]);
      }
    } else {
      entries.appendRow(values);
    }
    tab(spreadsheet, HISTORY_TAB).appendRow(values);
    return { ok: true, updatedAt: data.updatedAt };
  } finally {
    lock.releaseLock();
  }
}

// Returns a clean entry, or a string explaining why the entry was rejected.
function validate(data) {
  if (typeof data.id !== 'string' || !/^[0-9a-f]{32}$/.test(data.id)) return 'Bad entry ID';
  if (TYPES.indexOf(data.type) < 0) return 'Bad guest type';
  if (typeof data.name !== 'string') return 'Name required';
  var name = data.name.trim();
  if (!name || name.length > NAME_MAX) return 'Name required, up to ' + NAME_MAX + ' characters';
  var note = data.note == null ? '' : data.note;
  if (typeof note !== 'string') return 'Bad note';
  note = note.trim();
  if (note.length > NOTE_MAX) return 'Note too long';
  var signedAt = parseTime(data.signedAt);
  var updatedAt = parseTime(data.updatedAt);
  if (!signedAt || !updatedAt) return 'Bad timestamp';
  return { id: data.id, type: data.type, name: name, note: note, signedAt: signedAt, updatedAt: updatedAt };
}

function seconds(time) {
  return Math.floor(new Date(time).getTime() / 1000);
}

function parseTime(value) {
  if (typeof value !== 'string') return null;
  var time = new Date(value);
  return isNaN(time.getTime()) ? null : time;
}

// Sheets treats text starting with = + - or @ as a formula. A leading apostrophe keeps a
// guest's name or note as plain text.
function safeText(text) {
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

function tab(spreadsheet, name) {
  var sheet = spreadsheet.getSheetByName(name);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(name);
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// Row number (1-based) holding this entry ID in the Entries tab, or 0 if there isn't one.
function findRow(sheet, id) {
  var last = sheet.getLastRow();
  if (last < 2) return 0;
  var ids = sheet.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (ids[i][0] === id) return i + 2;
  }
  return 0;
}
