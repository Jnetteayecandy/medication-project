/**
 * =============================================================================
 * Google Sheets -> Supabase sync  (PIL System)
 * =============================================================================
 * Paste this file into the spreadsheet's Apps Script editor
 * (Extensions > Apps Script). See README.md in this folder for step-by-step setup.
 *
 * What it does
 *  - Copies the rows of the tabs listed in SYNC_TABLES into the existing Supabase
 *    tables. Rows are matched by their key (id, document_id, ...):
 *      key not in Supabase yet  -> inserted
 *      key exists, data differs -> updated
 *      key exists, same data    -> left alone
 *  - Never deletes rows and never changes the Supabase schema.
 *  - Safe to run again and again (hourly trigger or the menu).
 *  - Dry run shows how many rows would be inserted / updated per table, without writing.
 *  - A bad row (wrong type, missing key, rejected by the database) is skipped and
 *    logged; the rest of the sync continues. Sheet columns that don't exist in the
 *    Supabase table are ignored and logged.
 *  - Results are written to the "sync_log" tab (created automatically).
 *
 * Secrets
 *  - The Supabase URL and service key are stored in Script Properties
 *    (menu: Sync to Supabase > Set up Supabase connection). They are never in this code.
 * =============================================================================
 */

/** Which tab goes into which table, and which column(s) identify a row. */
var SYNC_TABLES = [
  { sheet: 'medical',       table: 'medical',       key: ['id'] },
  { sheet: 'group',         table: 'drug_groups',   key: ['id'] },
  { sheet: 'group_medical', table: 'group_medical', key: ['id'] },
  // vocab has no id column: a row is identified by ATC code + English name + formulation
  { sheet: 'vocab',         table: 'vocab',         key: ['ATC_code', 'English_name', 'Drug_formulations_english'] },
  { sheet: 'topic1',        table: 'topic1',        key: ['id'] },
  { sheet: 'topic2',        table: 'topic2',        key: ['id'] },
  { sheet: 'topic3',        table: 'topic3',        key: ['id'] },
  { sheet: 'topic4',        table: 'topic4',        key: ['id'] },
  { sheet: 'topic5',        table: 'topic5',        key: ['id'] },
  { sheet: 'topic6',        table: 'topic6',        key: ['id'] },
  { sheet: 'topic7',        table: 'topic7',        key: ['id'] },
  { sheet: 'data_save',     table: 'data_save',     key: ['document_id'] }
  // Not synced on purpose: auth (password hashes), pil and vocab_group (no Supabase table)
];

var LOG_SHEET_NAME = 'sync_log';
var LOG_MAX_ROWS = 3000;          // older log lines are removed
var MAX_ROW_DETAILS = 30;         // per table, how many skipped/failed rows to list in the log
var BATCH_SIZE = 200;             // rows per write request
var PAGE_SIZE = 1000;             // rows per read request (Supabase default max)
var TIME_LIMIT_MS = 5 * 60 * 1000; // Apps Script stops scripts at 6 minutes
var PROP_URL = 'SUPABASE_URL';
var PROP_KEY = 'SUPABASE_SERVICE_KEY';
var HOURLY_HANDLER = 'hourlySync';

// -----------------------------------------------------------------------------
// Menu
// -----------------------------------------------------------------------------

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Sync to Supabase')
    .addItem('Preview changes (dry run)', 'menuDryRun')
    .addItem('Sync now', 'menuSyncNow')
    .addSeparator()
    .addItem('Turn on hourly sync', 'installHourlyTrigger')
    .addItem('Turn off hourly sync', 'removeHourlyTrigger')
    .addSeparator()
    .addItem('Set up Supabase connection', 'setupConnection')
    .addItem('Test connection', 'menuTestConnection')
    .addToUi();
}

function menuDryRun() {
  showReport_(runSync(true));
}

function menuSyncNow() {
  var ui = SpreadsheetApp.getUi();
  var answer = ui.alert(
    'Sync to Supabase',
    'Write the sheet data to Supabase now?\n(Rows are inserted or updated by their id. Nothing is deleted.)',
    ui.ButtonSet.OK_CANCEL
  );
  if (answer !== ui.Button.OK) return;
  showReport_(runSync(false));
}

/** Called by the hourly time-driven trigger. */
function hourlySync() {
  runSync(false);
}

function setupConnection() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();

  var urlRes = ui.prompt(
    'Supabase connection (1/2)',
    'Project URL, e.g. https://abcdefgh.supabase.co\n(Supabase Dashboard > Project Settings > API / Data API)',
    ui.ButtonSet.OK_CANCEL
  );
  if (urlRes.getSelectedButton() !== ui.Button.OK) return;
  var url = urlRes.getResponseText().trim().replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/i.test(url)) {
    ui.alert('That does not look like a Supabase project URL (https://xxxx.supabase.co). Nothing was saved.');
    return;
  }

  var keyRes = ui.prompt(
    'Supabase connection (2/2)',
    'Secret / service_role key (Project Settings > API Keys).\n' +
    'It is stored in this script\'s Script Properties, not in the code or the sheet.',
    ui.ButtonSet.OK_CANCEL
  );
  if (keyRes.getSelectedButton() !== ui.Button.OK) return;
  var key = keyRes.getResponseText().trim();
  if (key.length < 20) {
    ui.alert('The key looks too short. Nothing was saved.');
    return;
  }
  if (/^sb_publishable_/.test(key)) {
    ui.alert('That is the publishable (public) key. Please use the secret / service_role key. Nothing was saved.');
    return;
  }

  props.setProperty(PROP_URL, url);
  props.setProperty(PROP_KEY, key);
  menuTestConnection();
}

function menuTestConnection() {
  var ui = SpreadsheetApp.getUi();
  try {
    var schema = loadSchema_();
    var missing = SYNC_TABLES
      .filter(function (c) { return !schema[c.table]; })
      .map(function (c) { return c.table; });
    ui.alert(
      'Connection OK',
      'Connected to Supabase.' +
      (missing.length ? '\n\nThese tables were not found and will be skipped: ' + missing.join(', ') : '\nAll tables found.'),
      ui.ButtonSet.OK
    );
  } catch (err) {
    ui.alert('Connection failed', String(err.message || err), ui.ButtonSet.OK);
  }
}

function installHourlyTrigger() {
  removeTriggers_();
  ScriptApp.newTrigger(HOURLY_HANDLER).timeBased().everyHours(1).create();
  SpreadsheetApp.getUi().alert('Hourly sync is ON. The sheet will be synced to Supabase about once an hour.');
}

function removeHourlyTrigger() {
  var removed = removeTriggers_();
  SpreadsheetApp.getUi().alert(removed ? 'Hourly sync is OFF.' : 'Hourly sync was not on.');
}

function removeTriggers_() {
  var removed = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === HOURLY_HANDLER) {
      ScriptApp.deleteTrigger(t);
      removed++;
    }
  });
  return removed;
}

// -----------------------------------------------------------------------------
// Sync
// -----------------------------------------------------------------------------

/**
 * Runs the sync. dryRun = true only counts what would change.
 * Returns { mode, startedAt, results: [...], error }.
 */
function runSync(dryRun) {
  var report = { mode: dryRun ? 'DRY RUN' : 'SYNC', startedAt: new Date(), results: [], error: null };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    report.error = 'Another sync is still running. Try again in a few minutes.';
    writeLog_(report);
    return report;
  }

  var started = Date.now();
  try {
    var schema = loadSchema_();
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    SYNC_TABLES.forEach(function (cfg) {
      if (Date.now() - started > TIME_LIMIT_MS) {
        report.results.push(emptyResult_(cfg, 'Not run: time limit reached. It will be synced on the next run.'));
        return;
      }
      try {
        report.results.push(syncOne_(ss, schema, cfg, dryRun));
      } catch (err) {
        var r = emptyResult_(cfg, 'Table skipped: ' + (err.message || err));
        report.results.push(r);
      }
    });
  } catch (err) {
    report.error = String(err.message || err);
  } finally {
    lock.releaseLock();
  }

  writeLog_(report);
  return report;
}

function emptyResult_(cfg, note) {
  return {
    sheet: cfg.sheet, table: cfg.table,
    inserted: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0,
    notes: note ? [note] : [], details: []
  };
}

function syncOne_(ss, schema, cfg, dryRun) {
  var result = emptyResult_(cfg);
  var sheet = ss.getSheetByName(cfg.sheet);
  if (!sheet) {
    result.notes.push('Tab "' + cfg.sheet + '" not found - skipped.');
    return result;
  }
  var tableDef = schema[cfg.table];
  if (!tableDef) {
    result.notes.push('Table "' + cfg.table + '" not found in Supabase - skipped.');
    return result;
  }

  var values = sheet.getDataRange().getValues();
  if (values.length < 2) {
    result.notes.push('No data rows.');
    return result;
  }

  // --- Match sheet headers to table columns ---
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var columnFor = {};   // sheet column index -> table column name
  var ignored = [];
  var used = {};
  headers.forEach(function (h, i) {
    if (!h) return;
    var col = matchColumn_(h, tableDef.columns);
    if (col && !used[col]) {
      columnFor[i] = col;
      used[col] = true;
    } else {
      ignored.push(h);
    }
  });
  if (ignored.length) {
    result.notes.push('Ignored sheet columns not in table "' + cfg.table + '": ' + ignored.join(', '));
  }
  var missingKey = cfg.key.filter(function (k) { return !used[k]; });
  if (missingKey.length) {
    result.notes.push('Key column(s) missing in the sheet or table: ' + missingKey.join(', ') + ' - table skipped.');
    return result;
  }
  var columns = Object.keys(used);

  // --- Read and validate sheet rows ---
  var sheetRows = [];
  var seen = {};
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    var blank = row.every(function (v) { return v === '' || v === null; });
    if (blank) continue;

    var record = {};
    var errors = [];
    Object.keys(columnFor).forEach(function (i) {
      var col = columnFor[i];
      var c = coerce_(row[i], tableDef.columns[col]);
      if (c.error) errors.push(col + ': ' + c.error);
      else record[col] = c.value; // null for empty cells
    });

    var missing = cfg.key.filter(function (k) { return record[k] === null || record[k] === undefined; });
    if (missing.length) errors.push('empty key ' + missing.join(', '));

    if (errors.length) {
      skip_(result, r + 1, errors.join('; '));
      continue;
    }
    var k = keyOf_(record, cfg.key, tableDef.columns);
    if (seen[k]) {
      skip_(result, r + 1, 'duplicate key (same as row ' + seen[k] + ')');
      continue;
    }
    seen[k] = r + 1;
    sheetRows.push({ rowNumber: r + 1, record: record, key: k });
  }

  // --- Compare with what is in Supabase ---
  var existing = fetchExisting_(cfg.table, columns, cfg.key, tableDef.columns);
  var inserts = [];
  var updates = [];
  sheetRows.forEach(function (item) {
    var current = existing[item.key];
    if (!current) {
      inserts.push(item);
    } else if (differs_(item.record, current, columns, tableDef.columns)) {
      updates.push(item);
    } else {
      result.unchanged++;
    }
  });

  if (dryRun) {
    result.inserted = inserts.length;
    result.updated = updates.length;
    return result;
  }

  // --- Write ---
  var keyIsPrimary = cfg.key.every(function (k) { return tableDef.primaryKey.indexOf(k) >= 0; })
    && cfg.key.length === tableDef.primaryKey.length;

  if (keyIsPrimary) {
    writeBatches_(cfg.table, columns, cfg.key, inserts.concat(updates), result, function (item) {
      return existing[item.key] ? 'updated' : 'inserted';
    });
  } else {
    // Key without a unique constraint (e.g. vocab): insert new rows, PATCH changed rows by key
    writeBatches_(cfg.table, columns, null, inserts, result, function () { return 'inserted'; });
    updates.forEach(function (item) {
      var res = patchByKey_(cfg.table, cfg.key, item.record);
      if (res.ok) result.updated++;
      else fail_(result, item.rowNumber, res.message);
    });
  }
  return result;
}

function skip_(result, rowNumber, reason) {
  result.skipped++;
  if (result.details.length < MAX_ROW_DETAILS) result.details.push('row ' + rowNumber + ' skipped: ' + reason);
}

function fail_(result, rowNumber, reason) {
  result.failed++;
  if (result.details.length < MAX_ROW_DETAILS) result.details.push('row ' + rowNumber + ' failed: ' + reason);
}

/** Writes rows in batches; if a batch is rejected, retries row by row so one bad row doesn't block the rest. */
function writeBatches_(table, columns, conflictKey, items, result, kindOf) {
  for (var i = 0; i < items.length; i += BATCH_SIZE) {
    var batch = items.slice(i, i + BATCH_SIZE);
    var res = postRows_(table, columns, conflictKey, batch.map(function (it) { return compact_(it.record); }));
    if (res.ok) {
      batch.forEach(function (it) { result[kindOf(it)]++; });
      continue;
    }
    batch.forEach(function (it) {
      var one = postRows_(table, columns, conflictKey, [compact_(it.record)]);
      if (one.ok) result[kindOf(it)]++;
      else fail_(result, it.rowNumber, one.message);
    });
  }
}

/** Empty cells are left out, so the database default (or NULL) is used for them. */
function compact_(record) {
  var out = {};
  Object.keys(record).forEach(function (k) {
    if (record[k] !== null && record[k] !== undefined) out[k] = record[k];
  });
  return out;
}

// -----------------------------------------------------------------------------
// Supabase REST (PostgREST)
// -----------------------------------------------------------------------------

function connection_() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty(PROP_URL);
  var key = props.getProperty(PROP_KEY);
  if (!url || !key) {
    throw new Error('Supabase connection is not set up. Use: Sync to Supabase > Set up Supabase connection.');
  }
  return { url: url, key: key };
}

function request_(method, path, body, extraHeaders) {
  var conn = connection_();
  var headers = { apikey: conn.key };
  // Legacy service_role keys are JWTs and also go in Authorization; new sb_secret_ keys go in apikey only
  if (/^eyJ/.test(conn.key)) headers.Authorization = 'Bearer ' + conn.key;
  Object.keys(extraHeaders || {}).forEach(function (h) { headers[h] = extraHeaders[h]; });

  var options = { method: method, headers: headers, muteHttpExceptions: true };
  if (body !== undefined) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(body);
  }
  var res = UrlFetchApp.fetch(conn.url + '/rest/v1/' + path, options);
  var code = res.getResponseCode();
  var text = res.getContentText();
  var json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
  var message = '';
  if (code >= 300) {
    message = 'HTTP ' + code + (json && (json.message || json.msg) ? ': ' + (json.message || json.msg) : (text ? ': ' + text.slice(0, 200) : ''));
    if (json && json.details) message += ' (' + json.details + ')';
  }
  return { ok: code < 300, code: code, json: json, message: message };
}

/**
 * Reads the table list and column types from Supabase's OpenAPI description.
 * Returns { tableName: { columns: { col: {type, format} }, primaryKey: [cols] } }
 */
function loadSchema_() {
  var res = request_('get', '', undefined, { Accept: 'application/openapi+json' });
  if (res.code === 401 || res.code === 403) {
    throw new Error('Supabase refused the key (' + res.message + '). Check that you used the secret / service_role key.');
  }
  if (!res.ok || !res.json || !res.json.definitions) {
    throw new Error('Could not read the table list from Supabase (' + (res.message || 'unexpected response') + ').');
  }
  var schema = {};
  Object.keys(res.json.definitions).forEach(function (table) {
    var def = res.json.definitions[table];
    var columns = {};
    var primaryKey = [];
    Object.keys(def.properties || {}).forEach(function (col) {
      var p = def.properties[col];
      columns[col] = { type: p.type || '', format: p.format || '' };
      if (p.description && p.description.indexOf('<pk/>') >= 0) primaryKey.push(col);
    });
    schema[table] = { columns: columns, primaryKey: primaryKey };
  });
  return schema;
}

/** All existing rows (only the synced columns), indexed by key. */
function fetchExisting_(table, columns, key, columnDefs) {
  var select = columns.map(quoteIdent_).join(',');
  var order = key.map(function (k) { return quoteIdent_(k) + '.asc'; }).join(',');
  var byKey = {};
  for (var offset = 0; ; offset += PAGE_SIZE) {
    var res = request_('get', encodeURIComponent(table) + '?select=' + encodeURIComponent(select) +
      '&order=' + encodeURIComponent(order) + '&limit=' + PAGE_SIZE + '&offset=' + offset);
    if (!res.ok) throw new Error('could not read existing rows (' + res.message + ')');
    var rows = res.json || [];
    rows.forEach(function (row) { byKey[keyOf_(row, key, columnDefs)] = row; });
    if (rows.length < PAGE_SIZE) break;
  }
  return byKey;
}

function postRows_(table, columns, conflictKey, rows) {
  var path = encodeURIComponent(table) + '?columns=' + encodeURIComponent(columns.map(quoteIdent_).join(','));
  var prefer = ['return=minimal', 'missing=default'];
  if (conflictKey) {
    path += '&on_conflict=' + encodeURIComponent(conflictKey.map(quoteIdent_).join(','));
    prefer.push('resolution=merge-duplicates');
  }
  return request_('post', path, rows, { Prefer: prefer.join(',') });
}

function patchByKey_(table, key, record) {
  var filters = key.map(function (k) {
    return encodeURIComponent(k) + '=eq.' + encodeURIComponent(String(record[k]));
  }).join('&');
  var body = {};
  Object.keys(record).forEach(function (c) {
    if (key.indexOf(c) < 0) body[c] = record[c];
  });
  return request_('patch', encodeURIComponent(table) + '?' + filters, body, { Prefer: 'return=minimal' });
}

/** Column names with capitals or special characters must be quoted in select/order/columns. */
function quoteIdent_(name) {
  return /^[a-z_][a-z0-9_]*$/.test(name) ? name : '"' + String(name).replace(/"/g, '""') + '"';
}

// -----------------------------------------------------------------------------
// Values
// -----------------------------------------------------------------------------

/** Exact name first, then case/space-insensitive ("Medical id" -> "medical_id"). */
function matchColumn_(header, columns) {
  if (columns[header]) return header;
  var norm = function (s) { return String(s).trim().toLowerCase().replace(/[\s-]+/g, '_'); };
  var target = norm(header);
  var found = null;
  Object.keys(columns).forEach(function (c) {
    if (!found && norm(c) === target) found = c;
  });
  return found;
}

/** Converts a cell to the column's type. Returns {value} or {error}. Empty cell -> {value: null}. */
function coerce_(cell, def) {
  if (cell === '' || cell === null || cell === undefined) return { value: null };
  var type = (def && def.type) || '';
  var format = ((def && def.format) || '').toLowerCase();

  if (cell instanceof Date) {
    if (isNaN(cell.getTime())) return { error: 'invalid date' };
    if (type === 'integer' || type === 'number') return { value: cell.getTime() };
    return { value: format === 'date' ? Utilities.formatDate(cell, 'UTC', 'yyyy-MM-dd') : cell.toISOString() };
  }

  if (type === 'integer') {
    var s = typeof cell === 'number' ? String(cell) : String(cell).trim();
    if (!/^-?\d+$/.test(s)) return { error: 'not a whole number ("' + truncate_(s) + '")' };
    return { value: Number(s) };
  }
  if (type === 'number') {
    var n = typeof cell === 'number' ? cell : Number(String(cell).trim().replace(/,/g, ''));
    if (!isFinite(n)) return { error: 'not a number ("' + truncate_(cell) + '")' };
    return { value: n };
  }
  if (type === 'boolean') {
    if (typeof cell === 'boolean') return { value: cell };
    var b = String(cell).trim().toLowerCase();
    if (['true', '1', 'yes', 'y'].indexOf(b) >= 0) return { value: true };
    if (['false', '0', 'no', 'n'].indexOf(b) >= 0) return { value: false };
    return { error: 'not true/false ("' + truncate_(cell) + '")' };
  }
  if (format === 'json' || format === 'jsonb' || type === 'array') {
    if (typeof cell !== 'string') return { value: cell };
    try {
      var parsed = JSON.parse(cell);
      if (type === 'array' && !Array.isArray(parsed)) return { error: 'not a JSON array' };
      return { value: parsed };
    } catch (e) {
      return { error: 'invalid JSON ("' + truncate_(cell) + '")' };
    }
  }
  if (format === 'uuid') {
    var u = String(cell).trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(u)) return { error: 'not a UUID ("' + truncate_(u) + '")' };
    return { value: u.toLowerCase() };
  }
  // text and everything else
  if (typeof cell === 'number') return { value: Number.isInteger(cell) ? cell.toFixed(0) : String(cell) };
  return { value: String(cell) };
}

function truncate_(v) {
  var s = String(v);
  return s.length > 40 ? s.slice(0, 40) + '...' : s;
}

function keyOf_(record, key, columnDefs) {
  return key.map(function (k) { return canonical_(record[k], columnDefs[k]); }).join('\u0001');
}

function differs_(record, current, columns, columnDefs) {
  return columns.some(function (c) {
    return canonical_(record[c], columnDefs[c]) !== canonical_(current[c], columnDefs[c]);
  });
}

/** A comparable string for a value, so "1" vs 1 or reordered JSON keys don't count as changes. */
function canonical_(v, def) {
  if (v === null || v === undefined || v === '') return '\u0000';
  var type = (def && def.type) || '';
  var format = ((def && def.format) || '').toLowerCase();
  if (type === 'integer' || type === 'number') {
    var n = Number(v);
    return isFinite(n) ? String(n) : String(v);
  }
  if (type === 'boolean') return String(v === true || v === 'true');
  if (format.indexOf('timestamp') === 0 || format === 'date') {
    var t = new Date(v).getTime();
    return isNaN(t) ? String(v) : String(t);
  }
  if (format === 'uuid') return String(v).toLowerCase();
  if (typeof v === 'object') return stableStringify_(v);
  if (format === 'json' || format === 'jsonb') {
    try { return stableStringify_(JSON.parse(v)); } catch (e) { return String(v); }
  }
  return String(v);
}

function stableStringify_(v) {
  if (Array.isArray(v)) return '[' + v.map(stableStringify_).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map(function (k) {
      return JSON.stringify(k) + ':' + stableStringify_(v[k]);
    }).join(',') + '}';
  }
  return JSON.stringify(v);
}

// -----------------------------------------------------------------------------
// Log + report
// -----------------------------------------------------------------------------

function writeLog_(report) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(LOG_SHEET_NAME);
    if (!sheet) {
      sheet = ss.insertSheet(LOG_SHEET_NAME);
      sheet.appendRow(['time', 'mode', 'tab', 'table', 'insert', 'update', 'unchanged', 'skipped', 'failed', 'notes']);
      sheet.setFrozenRows(1);
    }
    var rows = [];
    var when = report.startedAt;
    if (report.error) rows.push([when, report.mode, '', '', '', '', '', '', '', 'ERROR: ' + report.error]);
    report.results.forEach(function (r) {
      rows.push([when, report.mode, r.sheet, r.table, r.inserted, r.updated, r.unchanged, r.skipped, r.failed, r.notes.join(' | ')]);
      r.details.forEach(function (d) {
        rows.push([when, report.mode, r.sheet, r.table, '', '', '', '', '', d]);
      });
    });
    if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);

    var extra = sheet.getLastRow() - 1 - LOG_MAX_ROWS;
    if (extra > 0) sheet.deleteRows(2, extra);
  } catch (err) {
    console.error('Could not write sync_log: ' + err);
  }
  console.log(JSON.stringify(report));
}

function showReport_(report) {
  var lines = [];
  if (report.error) lines.push('ERROR: ' + report.error, '');
  var verb = report.mode === 'DRY RUN' ? 'would ' : '';
  report.results.forEach(function (r) {
    var parts = [
      verb + 'insert ' + r.inserted,
      verb + 'update ' + r.updated,
      'unchanged ' + r.unchanged
    ];
    if (r.skipped) parts.push('skipped ' + r.skipped);
    if (r.failed) parts.push('FAILED ' + r.failed);
    lines.push(r.sheet + ' -> ' + r.table + ': ' + parts.join(', '));
    r.notes.forEach(function (n) { lines.push('   ' + n); });
  });
  lines.push('', 'Details (skipped / failed rows) are in the "' + LOG_SHEET_NAME + '" tab.');
  if (report.mode === 'DRY RUN') lines.push('Nothing was written. Use "Sync now" to apply.');
  SpreadsheetApp.getUi().alert(report.mode === 'DRY RUN' ? 'Preview (dry run)' : 'Sync finished', lines.join('\n'), SpreadsheetApp.getUi().ButtonSet.OK);
}
