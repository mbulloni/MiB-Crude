'use strict';
// MiB-Crude designer: Electron main process. The renderer edits the project object;
// everything touching disk, databases, PHP, Git, deploy targets or the team server lives here.

const { app, BrowserWindow, ipcMain, dialog, shell, Menu, safeStorage } = require('electron');

// `mib-crude --team-server --data DIR [--port N] [--add-user NAME]`: run the team server headless.
const TEAM_SERVER = process.argv.includes('--team-server');
if (TEAM_SERVER) {
  app.disableHardwareAcceleration();
  require('../server/mibcrude-server.cjs').cli();
}
// `mib-crude --mcp [--project DIR]`: MCP server on stdio for the connections and queries of one project, no window (core/mcp.cjs).
const MCP = process.argv.includes('--mcp');
if (MCP) {
  app.disableHardwareAcceleration();
  for (const k of ['log', 'info', 'debug']) console[k] = (...a) => console.error(...a); // stdout carries the protocol only
  try {
    require('../core/mcp.cjs').serve({ dir: require('../core/mcp.cjs').projectDir(), version: app.getVersion(), onExit: () => app.quit() });
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    app.exit(1);
  }
}
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const P = require('../core/project.cjs');
const D = require('../core/db.cjs');
const W = require('../core/wizard.cjs');
const J = require('../core/joinview.cjs');
const G = require('../core/generator.cjs');
const preview = require('./preview.cjs');
const deploy = require('./deploy.cjs');
const git = require('./git.cjs');
const team = require('./team.cjs');
const teamserver = require('./teamserver.cjs');
const entra = require('./entra.cjs');
const updates = require('./updates.cjs');

let win = null;
let current = null; // { dir, remote?: {url, project} }
const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');

function readSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { return { recent: [], user: os.userInfo().username } }
}
function writeSettings(s) {
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(s, null, 2));
}
function addRecent(dir) {
  const s = readSettings();
  s.recent = [dir, ...(s.recent || []).filter((d) => d !== dir)].slice(0, 12);
  writeSettings(s);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 940, minWidth: 1100, minHeight: 650,
    backgroundColor: '#f3f4f6', title: 'MiB-Crude', icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false },
  });
  Menu.setApplicationMenu(null);
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
    if (input.type === 'keyDown' && input.control && input.key.toLowerCase() === 'r' && input.shift) win.webContents.reload();
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  if (process.env.VITE_DEV) win.loadURL('http://localhost:5175');
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  // Automation hook used by screenshot/smoke scripts: MIBCRUDE_SCRIPT=/path/script.cjs
  if (process.env.MIBCRUDE_SCRIPT) win.webContents.once('did-finish-load', () => require(process.env.MIBCRUDE_SCRIPT)({ win, app }));
  win.on('close', (e) => {
    if (win.__allowClose) return;
    e.preventDefault();
    win.webContents.send('app:closing');
  });
}

// IPC helper: every handler returns {ok} or {error}.
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try { return { ok: await fn(...args) }; } catch (err) { return { error: err && err.message ? err.message : String(err), code: err && err.code }; }
  });
}

function need() {
  if (!current) throw new Error('Nessun progetto aperto');
  return current;
}

function secrets() { return P.readSecrets(need().dir); }

function connById(proj, id) {
  const c = proj.connections.find((x) => x.id === id);
  if (!c) throw new Error(`Connessione ${id} non trovata`);
  return c;
}
const pwOf = (id) => ((secrets().connections || {})[id] || '');

// --- app / settings ---------------------------------------------------------------

handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, settings: readSettings(), home: os.homedir(), openOnStart: process.env.MIBCRUDE_OPEN || '' }));
handle('app:settings', (patch) => { const s = { ...readSettings(), ...patch }; writeSettings(s); return s; });
handle('app:quit', () => { win.__allowClose = true; preview.stopAll(); team.disconnect(); app.quit(); });
handle('shell:open', (url) => shell.openExternal(url));
handle('shell:showItem', (p) => shell.showItemInFolder(p));
handle('shell:openPath', (p) => shell.openPath(p));

handle('dialog:dir', async (title, defaultPath) => {
  const r = await dialog.showOpenDialog(win, { title, defaultPath: defaultPath || os.homedir(), properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
handle('dialog:file', async (title, filters) => {
  const r = await dialog.showOpenDialog(win, { title, properties: ['openFile'], filters: filters || [] });
  return r.canceled ? null : r.filePaths[0];
});

// --- project ----------------------------------------------------------------------

handle('project:new', (dir, name, templates) => {
  const proj = P.createProject(dir, name);
  // CMS / WIKI / ticketing asked for in the new-project dialog: the tables are created once there is a database connection
  const known = new Set(require('../core/templates.cjs').TEMPLATES.map((t) => t.id));
  const wanted = (templates || []).filter((t) => known.has(t));
  if (wanted.length) { proj.project.pendingTemplates = wanted; P.saveProject(proj); }
  current = { dir };
  addRecent(dir);
  try { git.init(dir); } catch { /* git optional */ }
  return proj;
});
handle('import:phpr', async (file, parentDir) => {
  const { importPhpr } = require('../core/phpr-import.cjs');
  const name = path.basename(file, '.phpr').replace(/[^A-Za-z0-9_.-]/g, '_');
  let dir = path.join(parentDir, name);
  for (let i = 2; fs.existsSync(dir); i++) dir = path.join(parentDir, `${name}_${i}`);
  const r = await importPhpr(file, dir);
  current = { dir };
  addRecent(dir);
  try { await git.init(dir); } catch { /* git optional */ }
  return { proj: r.proj, report: r.report, reportFile: path.join(dir, 'import-phpr', 'REPORT.md') };
});
// Another project merged into the project (one application from several projects): a .phpr file is imported
// in a temporary folder, a MiB-Crude project folder is loaded as it is; merged in memory, files copied;
// opts.save writes the project too (import from Welcome).
handle('import:phprMerge', async (proj, file, opts = {}) => {
  const { importPhpr } = require('../core/phpr-import.cjs');
  const M = require('../core/merge.cjs');
  const native = fs.statSync(file).isDirectory();
  if (native && path.resolve(file) === path.resolve(proj.dir)) throw new Error('Un progetto non può essere unito a se stesso');
  const tmp = native ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'mc-merge-'));
  try {
    let src, label;
    if (native) {
      src = P.loadProject(file);
      label = opts.label || (src.project && src.project.name) || path.basename(file);
    } else {
      label = opts.label || path.basename(file, '.phpr');
      await importPhpr(file, path.join(tmp, 'p'), { name: label });
      src = P.loadProject(path.join(tmp, 'p'));
    }
    const r = M.mergeProjects(proj, src, { ...opts, label, secrets: (P.readSecrets(src.dir).connections || {}) });
    r.proj.dir = proj.dir;
    const reportFile = M.copyFiles(src.dir, proj.dir, label, r.report);
    if (Object.keys(r.secrets).length) {
      const sec = P.readSecrets(proj.dir);
      P.writeSecrets(proj.dir, { ...sec, connections: { ...(sec.connections || {}), ...r.secrets } });
    }
    if (opts.save) P.saveProject(r.proj);
    return { proj: r.proj, report: r.report, reportFile };
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); // the import holds database passwords
  }
});
handle('dialog:files', async (title, filters) => {
  const r = await dialog.showOpenDialog(win, { title, properties: ['openFile', 'multiSelections'], filters: filters || [] });
  return r.canceled ? [] : r.filePaths;
});
handle('project:open', (dir) => {
  const proj = P.loadProject(dir);
  current = { dir };
  addRecent(dir);
  return proj;
});
handle('project:save', (proj) => {
  const c = need();
  const res = P.saveProject({ ...proj, dir: c.dir });
  if (team.isConnected()) team.pushFiles(c.dir, [...res.changed, ...res.removed]);
  return res;
});
handle('project:close', () => { current = null; preview.stopAll(); team.disconnect(); return true; });
handle('project:reload', () => P.loadProject(need().dir));

handle('secrets:get', () => secrets());
handle('secrets:set', (s) => { P.writeSecrets(need().dir, s); return true; });
handle('local:get', (name) => { try { return JSON.parse(fs.readFileSync(P.localPath(need().dir, name + '.json'), 'utf8')); } catch { return null; } });
handle('local:set', (name, data) => {
  const f = P.localPath(need().dir, name + '.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(data, null, 2), { mode: 0o600 });
  return true;
});

// --- database -----------------------------------------------------------------------

handle('db:drivers', () => D.DRIVERS);
const REST = require('../core/rest.cjs');
// Microsoft Entra personal sign-in (designer only): credential for the mssql driver, account shown in the connection dialog
D.setEntraCredential((conn) => entra.credential(conn, { interactive: true }));
entra.onPrompt((p) => win?.webContents.send('entra:prompt', p));
handle('entra:account', (conn) => entra.account(conn));
handle('entra:signOut', (conn) => entra.signOut(conn));
handle('entra:openUrl', (url) => (/^https:\/\/([a-z.]+\.)?(microsoft\.com|microsoftonline\.com)\//i.test(url) ? shell.openExternal(url) : null));
handle('db:createDatabase', (conn, password) => D.createDatabase(conn, password));
handle('db:test', async (conn, password) => {
  const started = Date.now();
  if (conn.driver === 'rest') { await REST.request(conn, password, 'GET', ''); return { ms: Date.now() - started }; }
  await W.withConnection(conn, password, async (c) => { await D.listTables(c, conn); });
  return { ms: Date.now() - started };
});
const NR = require('../core/ntlmrights.cjs');
// Windows (NTLM) mode: the permission matrix of the designer written to the permission table the running app reads
handle('security:applyNtlmRights', async (proj) => {
  if (proj.security.mode !== 'ntlm') throw new Error('Disponibile solo con l\'accesso Windows (NTLM).');
  const ntlm = proj.security.ntlm || {};
  const connId = ntlm.connection || proj.project.defaultConnection;
  const conn = connById(proj, connId);
  return W.withConnection(conn, pwOf(connId), (c) => NR.apply(c, conn, ntlm, proj));
});
const MV = require('../core/movedb.cjs');
// rename / move are MariaDB-MySQL only and act on the database of the connection
const mysqlConn = (proj, connId) => {
  const conn = connById(proj, connId);
  if (conn.driver !== 'mysql') throw new Error('Disponibile solo per MariaDB / MySQL.');
  return conn;
};
handle('db:databases', async (proj, connId) => { const conn = mysqlConn(proj, connId); return W.withConnection(conn, pwOf(connId), (c) => MV.listDatabases(c)); });
handle('db:renameDb', async (proj, connId, newName) => { const conn = mysqlConn(proj, connId); return W.withConnection(conn, pwOf(connId), (c) => MV.renameDatabase(c, conn.database, newName)); });
handle('db:moveTables', async (proj, connId, tables, tgt) => { const conn = mysqlConn(proj, connId); return W.withConnection(conn, pwOf(connId), (c) => MV.moveTables(c, conn.database, tables, tgt)); });
handle('db:tables', async (proj, connId) => {
  const conn = connById(proj, connId);
  if (conn.driver === 'rest') return [];
  return W.withConnection(conn, pwOf(connId), (c) => D.listTables(c, conn));
});
handle('db:describe', async (proj, connId, table) => {
  const conn = connById(proj, connId);
  return W.withConnection(conn, pwOf(connId), (c) => D.describeTable(c, conn, table));
});
handle('db:preview', async (proj, connId, sql, limit) => {
  const conn = connById(proj, connId);
  return W.withConnection(conn, pwOf(connId), (c) => D.preview(c, sql, limit || 100));
});
handle('db:data', async (proj, connId, src, opts) => {
  const conn = connById(proj, connId);
  if (conn.driver === 'rest') throw new Error('Per le origini REST i dati si vedono nell\'anteprima dell\'applicazione');
  return W.withConnection(conn, pwOf(connId), (c) => D.tableData(c, conn, src, opts));
});
handle('wizard:import', async (proj, connId, names) => {
  const added = await W.importTables(proj, connById(proj, connId), pwOf(connId), names);
  return { proj, added };
});
const TPL = require('../core/templates.cjs');
handle('templates:list', () => TPL.list());
handle('templates:apply', async (proj, connId, id, opts) => {
  const r = await TPL.apply(proj, connById(proj, connId), pwOf(connId), id, opts || {});
  return { proj, ...r };
});
handle('rest:sample', (proj, connId, p, dataPath) => REST.sample(connById(proj, connId), pwOf(connId), p, dataPath));
handle('rest:add', async (proj, connId, opts) => { await REST.addRestView(proj, connById(proj, connId), pwOf(connId), opts); return proj; });
handle('wizard:sqlview', async (proj, connId, name, sql) => {
  await W.addSqlView(proj, connById(proj, connId), pwOf(connId), name, sql);
  return proj;
});
handle('db:procedures', async (proj, connId) => W.withConnection(connById(proj, connId), pwOf(connId), (c) => D.listProcedures(c)));
handle('db:procPreview', async (proj, connId, name, params) => W.withConnection(connById(proj, connId), pwOf(connId), async (c) => {
  const rows = await D.callProcedure(c, name, params);
  return { columns: rows.length ? Object.keys(rows[0]) : [], rows: rows.slice(0, 50), total: rows.length };
}));
handle('wizard:procedure', async (proj, connId, name, procedure, params) => {
  await W.addProcedure(proj, connById(proj, connId), pwOf(connId), name, procedure, params);
  return proj;
});
// Joined view of two project tables, picked in the designer: the definition lives in source.join, the SQL is generated from it
handle('join:sql', (proj, def) => J.build(proj, def));
handle('wizard:joinview', async (proj, name, def) => {
  const { sql, connection } = J.build(proj, def);
  const ds = await W.addSqlView(proj, connById(proj, connection), pwOf(connection), name, sql);
  ds.source.join = def;
  return proj;
});
handle('wizard:joinupdate', async (proj, table, def) => {
  const t = proj.tables.find((x) => x.name === table);
  if (!t || !t.source.join) throw new Error(`"${table}" non è una vista unita`);
  const { sql, connection } = J.build(proj, def);
  t.source.sql = sql;
  t.source.join = def;
  t.connection = connection;
  const res = await W.refreshTable(proj, connById(proj, connection), pwOf(connection), table);
  return { proj, ...res };
});
handle('wizard:refresh', async (proj, table) => {
  const t = proj.tables.find((x) => x.name === table);
  const res = await W.refreshTable(proj, connById(proj, t.connection), pwOf(t.connection), table);
  return { proj, ...res };
});

// --- table structure (create/alter/drop), SQL scripts --------------------------------------

const DDL = require('../core/ddl.cjs');
handle('ddl:build', (kind, ...args) => {
  if (kind === 'create') return DDL.createStatements(...args);
  if (kind === 'alter') return DDL.alterTable(...args);
  if (kind === 'drop') return [DDL.dropTable(...args)];
  throw new Error(`DDL sconosciuto: ${kind}`);
});
handle('db:columns', async (proj, connId, table) => {
  const conn = connById(proj, connId);
  const d = await W.withConnection(conn, pwOf(connId), (c) => D.describeTable(c, conn, table));
  return d.columns.map(DDL.fromDb);
});
handle('db:exec', async (proj, connId, statements) => {
  const conn = connById(proj, connId);
  return W.withConnection(conn, pwOf(connId), async (c) => {
    let n = 0;
    for (const sql of statements) { if (!/^\s*--/.test(sql)) { await c.query(sql); n++; } }
    return n;
  });
});
handle('ddl:script', async (proj, connId, tables, dialect, withData, limit) => {
  const conn = connById(proj, connId);
  return W.withConnection(conn, pwOf(connId), async (c) => {
    const out = [];
    for (const name of tables) {
      const d = await D.describeTable(c, conn, name);
      const t = { name, columns: d.columns.map(DDL.fromDb) };
      if (withData) {
        const q = DDL.quote(conn.driver === 'oracle' ? 'oracle' : conn.driver, name);
        const sql = conn.driver === 'sqlsrv' ? `SELECT TOP ${Number(limit) || 1000} * FROM ${q}` : conn.driver === 'oracle' ? `SELECT * FROM ${q} WHERE ROWNUM <= ${Number(limit) || 1000}` : `SELECT * FROM ${q} LIMIT ${Number(limit) || 1000}`;
        t.rows = await c.query(sql);
      }
      out.push(t);
    }
    return DDL.script(dialect, out, { drop: true });
  });
});
handle('file:save', async (title, defaultName, content) => {
  const r = await dialog.showSaveDialog(win, { title, defaultPath: path.join(os.homedir(), defaultName) });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, content);
  return r.filePath;
});
const BUNDLE = require('../core/bundle.cjs');
handle('tables:exportZip', async (defaultName, bundle) => {
  const r = await dialog.showSaveDialog(win, { title: 'Esporta tabelle', defaultPath: path.join(os.homedir(), defaultName), filters: [{ name: 'Tabelle MiB-Crude', extensions: ['zip'] }] });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, BUNDLE.toZip(bundle));
  return r.filePath;
});
handle('tables:importFile', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Importa tabelle', properties: ['openFile'], filters: [{ name: 'Tabelle MiB-Crude', extensions: ['zip', 'json'] }] });
  if (r.canceled) return null;
  const f = r.filePaths[0];
  return /\.zip$/i.test(f) ? BUNDLE.fromZip(fs.readFileSync(f)) : JSON.parse(fs.readFileSync(f, 'utf8'));
});
handle('file:read', async (title, filters) => {
  const r = await dialog.showOpenDialog(win, { title, properties: ['openFile'], filters: filters || [] });
  if (r.canceled) return null;
  return { path: r.filePaths[0], content: fs.readFileSync(r.filePaths[0], 'utf8') };
});

// --- graphic themes (purchased templates) -------------------------------------------------------

const Themes = require('../core/themes/index.cjs');
handle('themes:list', () => Themes.list(Themes.DEFAULT_LIB));
handle('themes:scan', (dir) => Themes.scan(dir));
handle('themes:install', (found, variant) => Themes.install(found, variant, Themes.DEFAULT_LIB));
handle('themes:remove', (id) => Themes.remove(Themes.DEFAULT_LIB, id));

// --- generate, preview, deploy ---------------------------------------------------------

handle('gen:check', (proj, opts = {}) => G.check(proj, { preview: !!opts.preview }));
handle('gen:generate', (proj, opts = {}) => {
  const c = need();
  const res = G.generate({ ...proj, dir: c.dir }, { secrets: secrets(), debug: !!opts.debug, force: !!opts.force, preview: !!opts.preview });
  const php = preview.phpInfo();
  res.lint = php.ok ? G.lint(res.outDir, php.bin) : [];
  return res;
});
handle('gen:hash', (pw) => G.hashPassword(pw));
// Docker environment of the project (core/dockerenv.cjs): files in <project>/docker, app in docker/app.
const DK = require('../core/dockerenv.cjs');
handle('docker:options', () => ({ apache: DK.APACHE, php: DK.PHP, mariadb: DK.MARIADB, os: DK.OS, windows: DK.WINDOWS, phpWindows: DK.PHP_WINDOWS, defaults: DK.DEFAULTS }));
handle('docker:generate', (proj) => DK.generate({ ...proj, dir: need().dir }, secrets(), G));
// command that registers the MCP server of the open project (AppImage: the image itself, packages: the installed binary)
handle('mcp:info', () => ({ exe: process.env.APPIMAGE || process.execPath, dir: need().dir, packaged: app.isPackaged, platform: process.platform }));
handle('docker:status', () => DK.status(path.join(need().dir, 'docker')));
handle('docker:up', async () => (await DK.hostCheck(path.join(need().dir, 'docker')), DK.compose(path.join(need().dir, 'docker'), ['up', '-d', '--build']).then((o) => o.split('\n').slice(-15).join('\n'))));
handle('docker:down', () => DK.compose(path.join(need().dir, 'docker'), ['down']).then(() => true));
handle('docker:logs', () => DK.compose(path.join(need().dir, 'docker'), ['logs', '--tail', '60', '--no-color']));
// the domain join password lives only in docker/.env on this computer
handle('docker:joinPassword', (pw) => {
  const f = path.join(need().dir, 'docker', '.env');
  const text = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  const line = `NTLM_JOIN_PASSWORD=${String(pw).replace(/\n/g, '')}`;
  fs.writeFileSync(f, /^NTLM_JOIN_PASSWORD=.*$/m.test(text) ? text.replace(/^NTLM_JOIN_PASSWORD=.*$/m, line) : `${text}${line}\n`, { mode: 0o600 });
  return true;
});
handle('php:info', () => preview.phpInfo(true));
// --- AI assistant: API key encrypted with the OS keyring (safeStorage), never in the project ---

const AI = require('../core/ai.cjs');
const AI_KEY_FILE = path.join(app.getPath('userData'), 'anthropic-key.bin');
function aiKey() {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  try {
    const buf = fs.readFileSync(AI_KEY_FILE);
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf8');
  } catch { return ''; }
}
handle('ai:status', () => ({ hasKey: !!aiKey(), fromEnv: !!process.env.ANTHROPIC_API_KEY, encrypted: safeStorage.isEncryptionAvailable(), model: AI.MODEL }));
handle('ai:setKey', (key) => {
  if (!key) { fs.rmSync(AI_KEY_FILE, { force: true }); return true; }
  const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(key) : Buffer.from(key, 'utf8');
  fs.writeFileSync(AI_KEY_FILE, data, { mode: 0o600 });
  return true;
});
handle('ai:event', (proj, tableName, event, def, currentCode, request) => AI.writeEvent({
  apiKey: aiKey(), proj, table: proj.tables.find((t) => t.name === tableName) || null, event, def, current: currentCode, request,
  lint: (code) => preview.lintSnippet(code, def.args),
}));
handle('update:check', () => updates.check());
handle('update:install', () => updates.install((p) => win && win.webContents.send('update:progress', p)));
handle('update:restart', () => updates.restart());
handle('php:lintEvent', (code, args) => preview.lintSnippet(code, args));
// Preview with a personal Entra account: sign in here (MFA in the browser, silent when cached) and hand the PHP of the preview a
// short-lived access token per connection through the environment (never written to a file). The token lasts about an hour.
async function previewTokens(proj) {
  const env = {};
  for (const c of proj.connections) {
    if (c.driver !== 'sqlsrv' || c.sqlAuth !== 'entra-user') continue;
    const r = await entra.token(c, [entra.SQL_SCOPE], { interactive: true });
    env[G.tokenEnvName(c.id)] = r.accessToken;
  }
  return env;
}
handle('preview:start', async (proj) => preview.start({ ...proj, dir: need().dir }, P.outputDir({ ...proj, dir: need().dir }), await previewTokens(proj)));
handle('preview:stop', () => preview.stopAll());
handle('preview:status', () => preview.status());
handle('preview:open', (url, internal) => {
  if (!internal) return shell.openExternal(url);
  const w = new BrowserWindow({ width: 1280, height: 860, title: 'Anteprima', icon: path.join(__dirname, 'icon.png'), webPreferences: { contextIsolation: true, nodeIntegration: false, partition: 'preview' } });
  w.setMenuBarVisibility(false);
  w.loadURL(url);
  return true;
});
handle('deploy:run', async (proj, profile, password) => {
  if (proj.connections.some((c) => c.sqlAuth === 'entra-user')) throw new Error('Il progetto usa l\'account personale Microsoft Entra: per pubblicare serve il service principal (o l\'utente SQL)');
  const out = P.outputDir({ ...proj, dir: need().dir });
  return deploy.run(out, profile, password, P.localPath(need().dir, `deploy-state-${profile.id}.json`), (p) => win.webContents.send('deploy:progress', p));
});
handle('deploy:test', (profile, password) => deploy.test(profile, password));

// --- git ---------------------------------------------------------------------------------

handle('git:status', () => git.status(need().dir));
handle('git:log', () => git.log(need().dir));
handle('git:diff', (file) => git.diff(need().dir, file));
handle('git:commit', (msg, author) => git.commit(need().dir, msg, author));
handle('git:pull', () => git.pull(need().dir));
handle('git:push', () => git.push(need().dir));
handle('git:init', () => git.init(need().dir));
handle('git:setRemote', (url) => git.setRemote(need().dir, url));
handle('git:resolve', (file, side) => git.resolve(need().dir, file, side));
handle('git:clone', async (url, dir) => { await git.clone(url, dir); return P.loadProject(dir); });

// --- team server -----------------------------------------------------------------------------

handle('team:connect', async (url, user, token, projectName) => {
  const c = need();
  return team.connect({ url, user, token, project: projectName, dir: c.dir, onEvent: (ev) => win && win.webContents.send('team:event', ev) });
});
handle('team:disconnect', () => team.disconnect());
handle('team:lock', (item) => team.lock(item));
handle('team:unlock', (item) => team.unlock(item));
handle('team:state', () => team.state());
handle('team:chat', (text) => team.chat(text));
handle('team:checkout', async (url, user, token, projectName, dir) => {
  await team.checkout({ url, user, token, project: projectName, dir });
  current = { dir };
  addRecent(dir);
  return P.loadProject(dir);
});
handle('team:publish', async (url, user, token, projectName) => team.publish({ url, user, token, project: projectName, dir: need().dir }));

// Team server run from the designer ("Avvia un server su questo computer"): a child process, stopped when the designer closes.
const teamServerDir = () => path.join(app.getPath('userData'), 'team-server');
const myName = () => readSettings().user || os.userInfo().username;
handle('teamserver:status', () => ({ port: 7300, dir: teamServerDir(), user: myName(), ...teamserver.status() }));
handle('teamserver:start', (o) => teamserver.start({ dir: teamServerDir(), port: o && o.port, lan: !o || o.lan !== false, user: myName() }));
handle('teamserver:stop', () => teamserver.stop());
handle('teamserver:discover', () => teamserver.discover());
handle('teamserver:addUser', (name, role) => teamserver.addUser(teamserver.status().dir || teamServerDir(), name, role));

if (!TEAM_SERVER && !MCP) app.whenReady().then(createWindow);
if (!TEAM_SERVER && !MCP) app.on('window-all-closed', () => { preview.stopAll(); teamserver.stop(); app.quit(); });
