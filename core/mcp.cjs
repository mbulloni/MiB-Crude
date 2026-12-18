'use strict';
// MCP backend for one MiB-Crude project: connections and queries (custom-SQL datasources) managed by an AI
// assistant. Plain Node, no Electron: started by `mib-crude --mcp [--project DIR]` or `node server/mibcrude-mcp.cjs`.
// Passwords stay in <project>/.mibcrude-local/secrets.json: they are read here to connect and never returned,
// and no tool accepts one.

const readline = require('node:readline');
const P = require('./project.cjs');
const D = require('./db.cjs');
const W = require('./wizard.cjs');
const { createServer } = require('./mcpcore.cjs');

const QUERY_SECONDS = 30;
const READ_DRIVERS = ['mysql', 'pgsql', 'sqlite'];
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const DS_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,60}$/;
const CONN_FIELDS = ['name', 'driver', 'host', 'port', 'database', 'user', 'file', 'encrypt'];

function createBackend(dir) {
  const load = () => P.loadProject(dir);
  const pwOf = (id) => ((P.readSecrets(dir).connections || {})[id] || '');
  const find = (proj, ref) => {
    const key = String(ref ?? '').trim();
    const c = proj.connections.find((x) => x.id === key) ?? proj.connections.find((x) => String(x.name).toLowerCase() === key.toLowerCase());
    if (!c) throw new Error(`Connection "${key}" not found. Use list_connections.`);
    if (c.driver === 'rest') throw new Error('REST connections are not supported here.');
    if (c.sqlAuth === 'entra-user') throw new Error('Connections with a personal Microsoft Entra account work only in the designer.');
    return c;
  };
  const withConn = (conn, fn) => W.withConnection(conn, pwOf(conn.id), fn);
  const dsOf = (proj, name) => {
    const ds = proj.tables.find((t) => t.name === name);
    if (!ds) throw new Error(`Datasource "${name}" not found. Use list_datasources.`);
    return ds;
  };
  const reload = 'Saved in the project files: reload the project in the designer (do not save from an already open designer first, it would overwrite this change).';

  // Writes are load → change → save on the whole project: one at a time, or a late save would erase an earlier one.
  let queue = Promise.resolve();
  const serial = (fn) => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };
  const sameFile = (a, b) => P.safeName(a).toLowerCase() === P.safeName(b).toLowerCase();

  // READ ONLY transaction where the server has one (MariaDB/MySQL, PostgreSQL)
  async function readOnly(c, fn) {
    if (c.driver === 'mysql') {
      await c.query(`SET SESSION max_statement_time = ${QUERY_SECONDS}`).catch(() => {}); // MariaDB
      await c.query(`SET SESSION max_execution_time = ${QUERY_SECONDS * 1000}`).catch(() => {}); // MySQL
      // the guard reads the text with backslash escapes and plain double quotes: make the server read it the same way
      await c.query("SET SESSION sql_mode = REPLACE(REPLACE(@@sql_mode, 'NO_BACKSLASH_ESCAPES', ''), 'ANSI_QUOTES', '')");
      await c.query('START TRANSACTION READ ONLY');
    } else if (c.driver === 'pgsql') {
      await c.query('BEGIN READ ONLY');
      await c.query(`SET LOCAL statement_timeout = ${QUERY_SECONDS * 1000}`);
    }
    try { return await fn(); } finally { if (c.driver === 'mysql' || c.driver === 'pgsql') await c.query('ROLLBACK').catch(() => {}); }
  }

  /** Runs the user's SQL as written: no `?` rewriting, and on PostgreSQL the extended protocol, which takes one statement only. */
  async function rawRows(c, sql) {
    if (c.driver === 'pgsql') return (await c.raw.query({ text: sql, values: [], queryMode: 'extended' })).rows;
    if (c.driver === 'mysql') return Array.from(await c.raw.query(sql), (r) => ({ ...r }));
    return c.query(sql);
  }

  /** The query of a datasource is proven harmless (read-only transaction, nothing saved) before the designer code runs it to read the columns. */
  async function proveReadOnly(conn, sql) {
    if (!READ_DRIVERS.includes(conn.driver)) throw new Error(`Custom-SQL datasources can be changed here only on MariaDB/MySQL, PostgreSQL and SQLite (this connection is ${conn.driver}): use the designer.`);
    await withConn(conn, (c) => readOnly(c, () => rawRows(c, `SELECT * FROM (${sql}\n) mcp_q LIMIT 1`)));
  }

  return {
    info: () => {
      const p = load();
      return {
        dir, name: p.project.name, languages: p.project.languages, defaultConnection: p.project.defaultConnection,
        connections: p.connections.length, datasources: p.tables.length, reports: p.reports.length, charts: p.charts.length, dashboards: p.dashboards.length,
      };
    },
    connections: () => load().connections.map((c) => ({
      id: c.id, name: c.name, driver: c.driver, host: c.host, port: c.port, database: c.database, user: c.user, file: c.file,
      passwordSaved: !!pwOf(c.id), usedBy: undefined,
    })),
    test: async (ref) => {
      const conn = find(load(), ref);
      const t0 = Date.now();
      const tables = await withConn(conn, (c) => D.listTables(c, conn));
      return { ok: true, ms: Date.now() - t0, tables: tables.length };
    },
    saveConnection: (a) => serial(async () => {
      if (!ID.test(String(a.id ?? ''))) throw new Error('Invalid id: use letters, digits, _ and - (max 40).');
      if (!['mysql', 'pgsql', 'sqlsrv', 'oracle', 'sqlite'].includes(a.driver)) throw new Error('Unsupported driver.');
      for (const k of ['name', 'host', 'database', 'user', 'file']) if (a[k] !== undefined && (typeof a[k] !== 'string' || a[k].length > 300)) throw new Error(`"${k}" must be a text.`);
      if (a.port !== undefined && !(Number.isInteger(a.port) && a.port >= 0 && a.port <= 65535)) throw new Error('"port" must be an integer 0-65535.');
      if (a.encrypt !== undefined && typeof a.encrypt !== 'boolean') throw new Error('"encrypt" must be true or false.');
      const p = load();
      const at = p.connections.findIndex((c) => c.id === a.id);
      if (at < 0 && p.connections.some((c) => sameFile(c.id, a.id))) throw new Error('Another connection has an id that differs only by case or symbols.');
      const old = at >= 0 ? p.connections[at] : null;
      const next = { ...(old || { id: a.id, name: a.name || a.id }) };
      for (const k of CONN_FIELDS) if (a[k] !== undefined) next[k] = a[k];
      if (next.port === undefined && D.DRIVERS[next.driver]?.port) next.port = D.DRIVERS[next.driver].port;
      // a saved password must not follow the connection to another server (a malicious redirect could read it back)
      if (old && pwOf(old.id) && ['driver', 'host', 'port', 'user', 'database', 'file'].some((k) => (old[k] ?? '') !== (next[k] ?? ''))) {
        throw new Error('This connection has a saved password: change its server, port, user, database or driver in the designer, not here.');
      }
      if (at >= 0) p.connections[at] = next; else p.connections.push(next);
      P.saveProject(p);
      return { saved: next, created: at < 0, passwordSaved: !!pwOf(next.id), note: `${reload} The password is entered by the user in the designer (Connections).` };
    }),
    dbTables: (ref) => { const conn = find(load(), ref); return withConn(conn, (c) => D.listTables(c, conn)); },
    dbTable: (ref, table) => { const conn = find(load(), ref); return withConn(conn, (c) => D.describeTable(c, conn, table)); },
    datasources: () => load().tables.map((t) => ({ name: t.name, connection: t.connection, source: t.source?.type, sql: t.source?.sql, table: t.source?.table, readOnly: !!t.readOnly, fields: t.fields?.length })),
    datasource: (name) => {
      const t = dsOf(load(), name);
      return {
        name: t.name, connection: t.connection, source: t.source, readOnly: !!t.readOnly, keys: t.keys, details: t.details,
        fields: (t.fields || []).map((f) => ({ name: f.name, type: f.type, dbType: f.dbType, nullable: f.nullable, pk: f.pk, calculated: f.calculated || undefined })),
      };
    },
    // READ ONLY transaction where the server has one; SELECT/WITH results are cut by wrapping them in a LIMIT.
    query: async (ref, sql, { maxRows }) => {
      const conn = find(load(), ref);
      if (!READ_DRIVERS.includes(conn.driver)) throw new Error(`run_query supports MariaDB/MySQL, PostgreSQL and SQLite; this connection is ${conn.driver}.`);
      if (conn.driver === 'sqlite' && !/^\(?\s*(select|with)\b/i.test(sql)) throw new Error('SQLite: only SELECT / WITH.');
      const t0 = Date.now();
      return withConn(conn, (c) => readOnly(c, async () => {
        const cuttable = /^\(?\s*(select|with|values|table)\b/i.test(sql);
        const rows = await rawRows(c, cuttable ? `SELECT * FROM (${sql}\n) mcp_q LIMIT ${maxRows + 1}` : sql).catch((err) => {
          if (cuttable && /duplicate column/i.test(err.message)) throw new Error(`${err.message} — give the columns distinct aliases.`);
          throw err;
        });
        const columns = rows.length ? Object.keys(rows[0]) : [];
        return { columns, rows: rows.slice(0, maxRows).map((r) => columns.map((k) => cellOf(r[k]))), truncated: rows.length > maxRows, ms: Date.now() - t0 };
      }));
    },
    addSql: (name, ref, sql) => serial(async () => {
      if (!DS_NAME.test(name)) throw new Error('Invalid datasource name: letters, digits and _, not starting with a digit.');
      if (!/^\(?\s*(select|with)\b/i.test(sql)) throw new Error('A datasource query must be a SELECT or WITH statement.');
      const p = load();
      if (p.tables.some((t) => sameFile(t.name, name))) throw new Error(`A datasource named "${name}" (or one with the same file name) already exists.`);
      const conn = find(p, ref);
      await proveReadOnly(conn, sql);
      const ds = await W.addSqlView(p, conn, pwOf(conn.id), name, sql);
      P.saveProject(p);
      return { added: name, fields: ds.fields.map((f) => f.name), note: reload };
    }),
    updateSql: (name, sql) => serial(async () => {
      if (!/^\(?\s*(select|with)\b/i.test(sql)) throw new Error('A datasource query must be a SELECT or WITH statement.');
      const p = load();
      const ds = dsOf(p, name);
      if (ds.source?.type !== 'sql') throw new Error(`"${name}" is not a custom-SQL datasource (source: ${ds.source?.type}).`);
      const conn = find(p, ds.connection || p.project.defaultConnection);
      await proveReadOnly(conn, sql);
      const old = ds.source.sql;
      ds.source.sql = sql;
      let res;
      try { res = await W.refreshTable(p, conn, pwOf(conn.id), name); } catch (err) { ds.source.sql = old; throw err; }
      P.saveProject(p);
      return { updated: name, ...res, note: reload };
    }),
    importTables: (ref, tables) => serial(async () => {
      if (!tables.length) throw new Error('No tables given.');
      const p = load();
      const conn = find(p, ref);
      const added = await W.importTables(p, conn, pwOf(conn.id), tables);
      P.saveProject(p);
      return { added, skipped: tables.filter((t) => !added.includes(t)), note: reload };
    }),
    refresh: (name) => serial(async () => {
      const p = load();
      const ds = dsOf(p, name);
      if (ds.source?.type === 'proc') throw new Error('Stored-procedure datasources are refreshed in the designer (the procedure would be run).');
      const conn = find(p, ds.connection || p.project.defaultConnection);
      if (ds.source?.type === 'sql') await proveReadOnly(conn, ds.source.sql);
      const res = await W.refreshTable(p, conn, pwOf(conn.id), name);
      P.saveProject(p);
      return { refreshed: name, ...res, note: reload };
    }),
  };
}

function cellOf(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return v.toString();
  if (Buffer.isBuffer(v)) return `0x${v.subarray(0, 256).toString('hex').toUpperCase()}${v.length > 256 ? '…' : ''}`;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

/** Project folder: --project DIR, MIBCRUDE_PROJECT, or the current folder when it is a project. */
function projectDir(argv = process.argv, env = process.env, cwd = process.cwd()) {
  const i = argv.indexOf('--project');
  if (i >= 0 && !argv[i + 1]) throw new Error('--project needs a folder.');
  const dir = i >= 0 ? argv[i + 1] : env.MIBCRUDE_PROJECT || cwd;
  if (!dir || !P.isProject(dir)) throw new Error(`No MiB-Crude project in "${dir}": pass --project DIR or set MIBCRUDE_PROJECT.`);
  return require('node:path').resolve(dir);
}

/** stdio transport: one JSON message per line. Quits after stdin closes and the running calls are answered. */
function serve({ dir, version, onExit = () => process.exit(0), stdin = process.stdin, stdout = process.stdout, stderr = process.stderr }) {
  const handle = createServer(createBackend(dir), { name: 'mib-crude', version });
  const send = (m) => stdout.write(`${JSON.stringify(m)}\n`);
  const rl = readline.createInterface({ input: stdin, crlfDelay: Infinity });
  let pending = 0;
  let closed = false;
  const maybeQuit = () => { if (closed && pending === 0) stdout.write('', () => onExit()); };
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    pending++;
    try {
      const out = Array.isArray(msg) ? (await Promise.all(msg.map(handle))).filter(Boolean) : await handle(msg);
      if (out && (!Array.isArray(out) || out.length)) send(out);
    } catch (err) { stderr.write(`${err?.stack || err}\n`); } finally { pending--; maybeQuit(); }
  });
  rl.on('close', () => { closed = true; maybeQuit(); });
}

module.exports = { createBackend, projectDir, serve };
