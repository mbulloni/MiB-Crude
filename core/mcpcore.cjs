'use strict';
// MCP (Model Context Protocol) core: JSON-RPC handling, tool definitions and the read-only SQL guard.
// Pure on purpose (no database, no files): the backend is injected, see core/mcp.cjs for the real one.

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_ROWS = 200;
const MAX_ROWS = 5000;
const CELL_MAX = 2000;

// Statements answered by one result set and never writing.
const READ_START = /^(select|with|show|explain|values|table)\b/i;

/**
 * SQL with comments and strings blanked, to scan keywords without false hits inside text.
 * `pg`: PostgreSQL reads `#` as an operator and `$tag$ … $tag$` as a string; those texts are not scanned as
 * MySQL would (the guard refuses dollar quotes outright, see below).
 */
function blank(sql, { backslash = true, pg = false } = {}) {
  // with NO_BACKSLASH_ESCAPES (MySQL) a backslash is an ordinary character: the guard scans the text both ways
  const sq = backslash ? /'(?:[^'\\]|\\[\s\S]|'')*'/g : /'(?:[^']|'')*'/g;
  const dq = backslash ? /"(?:[^"\\]|\\[\s\S]|"")*"/g : /"(?:[^"]|"")*"/g;
  return sql
    .replace(sq, "''")
    .replace(dq, '""')
    .replace(/`(?:[^`]|``)*`/g, '``')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(pg ? /--[^\n]*/g : /(?:--[ \t]|#)[^\n]*/g, ' ');
}

/** Text as the server could read an identifier: strings and comments blanked, identifier quotes dropped but their content kept ("pg_read_file"(…) is the function). */
function unquoted(sql, backslash) {
  const sq = backslash ? /'(?:[^'\\]|\\[\s\S]|'')*'/g : /'(?:[^']|'')*'/g;
  return sql.replace(sq, "''").replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ').replace(/"([^"]*)"|`([^`]*)`/g, ' $1$2 ');
}

const WRITE_WORDS = /\b(delete|update|insert(?!\s*\()|drop|alter|truncate(?!\s*\()|grant|revoke|merge|exec|execute|call|rename|replace\s+into|into)\b/i;
const FILE_FUNCS = /\b(load_file|pg_read_file|pg_read_binary_file|pg_ls_\w+|pg_stat_file|lo_import|lo_export|lo_get|dblink\w*|query_to_xml\w*|cursor_to_xml|table_to_xml\w*|openrowset|opendatasource|xp_\w+|utl_\w+|dbms_\w+)\s*\(/i;

/** Bracket depth never goes below zero and ends at zero (a stray `)` would leave a wrapper such as SELECT * FROM (…) q). */
function balanced(code) {
  let depth = 0;
  for (const ch of code) {
    if (ch === '(') depth++;
    else if (ch === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

/**
 * Accepts exactly one statement that only reads and returns it without the final semicolon. Defence in
 * depth: the real barrier is the READ ONLY transaction the backend runs it in (MariaDB/MySQL, PostgreSQL).
 */
function guard(sql) {
  const text = String(sql ?? '').trim();
  if (!text) throw new Error('Empty SQL.');
  // executable comments (/*! … */, /*M! … */) hide code from any scan: refuse them
  if (/\/\*!|\/\*M!/.test(text)) throw new Error('Executable comments (/*! … */) are not allowed.');
  // PostgreSQL dollar quotes would hide text from the scan
  if (/\$[A-Za-z_]*\$/.test(text)) throw new Error('Dollar-quoted strings ($$ … $$) are not allowed; use normal quotes.');
  const one = text.replace(/[;\s]+$/, '');
  for (const opts of [{}, { backslash: false }, { pg: true }, { pg: true, backslash: false }]) {
    const code = blank(one, opts).trim();
    if (code.includes(';')) throw new Error('Exactly one SQL statement is allowed per call.');
    if (!balanced(code)) throw new Error('Unbalanced parentheses.');
    if (!READ_START.test(code.replace(/^\(\s*/, ''))) throw new Error('Only read statements are allowed (SELECT, WITH, SHOW, EXPLAIN, VALUES, TABLE).');
    if (WRITE_WORDS.test(code)) throw new Error('Only read statements are allowed (write keywords found).');
    if (/\bcreate\b/i.test(code) && !/^\(?\s*show\b/i.test(code)) throw new Error('Only read statements are allowed (CREATE).');
    if (/\bfor\s+(update|share|no\s+key\s+update|key\s+share)\b|\block\s+in\s+share\s+mode\b/i.test(code)) throw new Error('Locking reads are not allowed.');
    // this is a courtesy message, not a barrier: the server's READ ONLY transaction is
    if (FILE_FUNCS.test(code) || FILE_FUNCS.test(unquoted(one, opts.backslash !== false))) throw new Error('File, remote and OS access functions are not allowed.');
  }
  return one;
}

const str = (description) => ({ type: 'string', description });
const CONN = str('Connection id or name, from list_connections.');
const NAME = str('Datasource name.');

const TOOLS = [
  { name: 'project_info', description: 'The MiB-Crude project this server works on: name, languages, default connection, counts.', inputSchema: { type: 'object', properties: {} } },
  { name: 'list_connections', description: 'Database connections of the project (no passwords) and whether a password is saved for each.', inputSchema: { type: 'object', properties: {} } },
  { name: 'test_connection', description: 'Open a connection and list how many tables it sees.', inputSchema: { type: 'object', properties: { connection: CONN }, required: ['connection'] } },
  {
    name: 'save_connection',
    description: 'Create or update a connection definition (drivers: mysql, pgsql, sqlsrv, oracle, sqlite). Passwords are NOT accepted here: the user types them in the designer (Connections), so they never enter the conversation.',
    inputSchema: {
      type: 'object',
      properties: {
        id: str('Identifier (letters, digits, _ -). Existing id = update.'), name: str('Display name.'),
        driver: { type: 'string', enum: ['mysql', 'pgsql', 'sqlsrv', 'oracle', 'sqlite'] },
        host: str('Host.'), port: { type: 'integer' }, database: str('Database / service name.'), user: str('User.'), file: str('sqlite: database file.'),
        encrypt: { type: 'boolean', description: 'sqlsrv: TLS.' },
      },
      required: ['id', 'driver'],
    },
  },
  { name: 'list_db_tables', description: 'Tables and views the connection sees in the live database.', inputSchema: { type: 'object', properties: { connection: CONN }, required: ['connection'] } },
  { name: 'describe_db_table', description: 'Columns, primary key and foreign keys of a table of the live database.', inputSchema: { type: 'object', properties: { connection: CONN, table: str('Table or view name.') }, required: ['connection', 'table'] } },
  { name: 'list_datasources', description: 'Datasources of the project (tables, views, custom SQL queries, stored procedures, REST) with connection and source.', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_datasource', description: 'One datasource: source (including the SQL of a custom query), fields, keys, details.', inputSchema: { type: 'object', properties: { name: NAME }, required: ['name'] } },
  {
    name: 'run_query',
    description: `Run ONE read statement on a connection (MariaDB/MySQL, PostgreSQL, SQLite). MariaDB/MySQL and PostgreSQL run it in a READ ONLY transaction with a 30 s limit. SELECT/WITH results are cut at max_rows (default ${DEFAULT_ROWS}, at most ${MAX_ROWS}); "truncated" tells when there are more.`,
    inputSchema: { type: 'object', properties: { connection: CONN, sql: str('The statement.'), max_rows: { type: 'integer', minimum: 1, maximum: MAX_ROWS } }, required: ['connection', 'sql'] },
  },
  { name: 'add_sql_datasource', description: 'Add a custom-SQL datasource (read-only SELECT) to the project: fields are read from the query. Written to the project files; the designer must reload the project to see it.', inputSchema: { type: 'object', properties: { name: str('New datasource name (letters, digits, _).'), connection: CONN, sql: str('A SELECT or WITH statement.') }, required: ['name', 'connection', 'sql'] } },
  { name: 'update_sql_datasource', description: 'Change the SQL of a custom-SQL datasource and refresh its fields (new columns are added, vanished ones removed; settings of the others are kept). Nothing is saved if the new query fails.', inputSchema: { type: 'object', properties: { name: NAME, sql: str('A SELECT or WITH statement.') }, required: ['name', 'sql'] } },
  { name: 'import_tables', description: 'Add tables or views of the live database as datasources, with default fields, lookups and detail pages.', inputSchema: { type: 'object', properties: { connection: CONN, tables: { type: 'array', items: { type: 'string' } } }, required: ['connection', 'tables'] } },
  { name: 'refresh_datasource', description: 'Re-read the columns of a datasource from the database (added/removed fields), keeping every setting already changed.', inputSchema: { type: 'object', properties: { name: NAME }, required: ['name'] } },
];

const text = (value) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }] });
const failure = (message) => ({ content: [{ type: 'text', text: message }], isError: true });
const clip = (v) => (typeof v === 'string' && v.length > CELL_MAX ? `${v.slice(0, CELL_MAX)}… (${v.length} chars)` : v);

function intIn(v, fallback, max) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback;
}

/** Handler of one tool call; throws Error for any user-visible problem. */
async function callTool(backend, name, a = {}) {
  switch (name) {
    case 'project_info': return backend.info();
    case 'list_connections': return backend.connections();
    case 'test_connection': return backend.test(a.connection);
    case 'save_connection': return backend.saveConnection(a);
    case 'list_db_tables': return backend.dbTables(a.connection);
    case 'describe_db_table': return backend.dbTable(a.connection, String(a.table ?? ''));
    case 'list_datasources': return backend.datasources();
    case 'get_datasource': return backend.datasource(String(a.name ?? ''));
    case 'run_query': {
      const r = await backend.query(a.connection, guard(a.sql), { maxRows: intIn(a.max_rows, DEFAULT_ROWS, MAX_ROWS) });
      return { ...r, rows: r.rows.map((row) => row.map(clip)) };
    }
    case 'add_sql_datasource': return backend.addSql(String(a.name ?? ''), a.connection, guard(a.sql));
    case 'update_sql_datasource': return backend.updateSql(String(a.name ?? ''), guard(a.sql));
    case 'import_tables': return backend.importTables(a.connection, Array.isArray(a.tables) ? a.tables.map(String) : []);
    case 'refresh_datasource': return backend.refresh(String(a.name ?? ''));
    default: throw new Error(`Unknown tool: ${name}`);
  }
}

const INSTRUCTIONS = 'Manage the connections and queries of one MiB-Crude project. Start with project_info and list_connections; read the live schema with list_db_tables / describe_db_table before writing SQL. run_query only reads. Changes (save_connection, add_sql_datasource, update_sql_datasource, import_tables, refresh_datasource) are written to the project files: tell the user to reload the project in the designer. Passwords are never handled here.';

/** Returns `handle(message)`: resolves with the JSON-RPC response, or null for notifications. */
function createServer(backend, { name = 'mib-crude', version = '0.0.0' } = {}) {
  return async function handle(msg) {
    const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    const error = (code, message) => ({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code, message } });
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(-32600, 'Invalid request');
    if (msg.id === undefined) return null; // notification (initialized, cancelled…)
    switch (msg.method) {
      case 'initialize': {
        const asked = msg.params?.protocolVersion;
        return reply({ protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0], capabilities: { tools: {} }, serverInfo: { name, version }, instructions: INSTRUCTIONS });
      }
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: TOOLS });
      case 'tools/call': {
        const tool = msg.params?.name;
        if (!TOOLS.some((x) => x.name === tool)) return error(-32602, `Unknown tool: ${tool}`);
        try { return reply(text(await callTool(backend, tool, msg.params?.arguments))); } catch (err) { return reply(failure(err?.message ?? String(err))); }
      }
      default: return error(-32601, `Method not found: ${msg.method}`);
    }
  };
}

module.exports = { guard, blank, createServer, TOOLS, DEFAULT_ROWS, MAX_ROWS };
