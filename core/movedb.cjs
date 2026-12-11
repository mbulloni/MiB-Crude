'use strict';
// Rename a database and move tables to another database of the same MariaDB/MySQL server, from the designer.
// There is no RENAME DATABASE: the new database is created with the old one's character set, the base tables move
// with one atomic RENAME TABLE (no data copied), views/routines/events are re-created from SHOW CREATE with the
// database qualifier rewritten, and the old database is dropped only when nothing failed. Triggers block RENAME TABLE
// ("Trigger in wrong schema"): they are saved, dropped and re-created after the move (and put back if it fails).
// `c` is a client of core/db.cjs (driver 'mysql'): query(sql, params) → rows as objects.

const SYSTEM = new Set(['information_schema', 'mysql', 'performance_schema', 'sys']);
const qi = (s) => '`' + String(s).replace(/`/g, '``') + '`';
const validName = (db) => /^[^/\\.]{1,64}$/.test(db) && !/\s$/.test(db) && !SYSTEM.has(String(db).toLowerCase());
const first = (r) => Object.values(r)[0];
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function listDatabases(c) {
  return (await c.query('SHOW DATABASES')).map((r) => String(first(r))).filter((d) => !SYSTEM.has(d.toLowerCase())).sort((a, b) => a.localeCompare(b));
}

async function exists(c, db) {
  const [r] = await c.query('SELECT COUNT(*) AS n FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [db]);
  return Number(r.n) > 0;
}

async function baseTables(c, db) {
  const rows = await c.query("SELECT TABLE_NAME AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME", [db]);
  return rows.map((r) => String(r.n));
}

const renameStatement = (src, tgt, tables) => `RENAME TABLE ${tables.map((x) => `${qi(src)}.${qi(x)} TO ${qi(tgt)}.${qi(x)}`).join(', ')}`;

/** Text for another database: `from.` → `to.` whether quoted or not. */
function requalify(ddl, from, to) {
  const q = `(?:\`${esc(from.replace(/`/g, '``'))}\`${/^\w+$/.test(from) ? `|(?<![\\w\`$])${esc(from)}` : ''})`;
  return ddl.replace(new RegExp(`${q}\\.`, 'g'), `${qi(to)}.`);
}

/** Trigger text for a moved table: only its own name and the ON table follow (other qualifiers stay as written). */
function retargetTrigger(ddl, from, to) {
  const q = `(?:\`${esc(from.replace(/`/g, '``'))}\`${/^\w+$/.test(from) ? `|(?<![\\w\`$])${esc(from)}` : ''})`;
  return ddl.replace(new RegExp(`(\\bTRIGGER\\s+)${q}\\.`, 'i'), (_, h) => `${h}${qi(to)}.`).replace(new RegExp(`(\\bON\\s+)${q}\\.`, 'i'), (_, h) => `${h}${qi(to)}.`);
}

async function showCreate(c, kind, db, name, col) {
  const [row] = await c.query(`SHOW CREATE ${kind} ${qi(db)}.${qi(name)}`);
  const v = Object.values(row);
  return { sqlMode: kind === 'VIEW' ? '' : String(v[1] ?? ''), ddl: v[col] === null || v[col] === undefined ? null : String(v[col]) };
}

/** Triggers of the given tables (all when `tables` is null) with their DDL, read before anything is touched. */
async function triggersOf(c, db, tables) {
  const only = tables && new Set(tables.map((x) => x.toLowerCase()));
  const rows = await c.query('SELECT TRIGGER_NAME AS n, EVENT_OBJECT_TABLE AS t FROM information_schema.TRIGGERS WHERE EVENT_OBJECT_SCHEMA = ?', [db]);
  const out = [];
  for (const r of rows.filter((x) => !only || only.has(String(x.t).toLowerCase()))) {
    const s = await showCreate(c, 'TRIGGER', db, r.n, 2);
    if (s.ddl === null) throw new Error(`Il trigger ${r.n} non è leggibile (privilegi insufficienti): le tabelle non sono state toccate.`);
    out.push({ name: String(r.n), ...s });
  }
  return out;
}

const dropTriggers = async (c, db, list) => { for (const x of list) await c.query(`DROP TRIGGER IF EXISTS ${qi(db)}.${qi(x.name)}`); };

async function createTriggers(c, db, list, rewrite) {
  if (!list.length) return;
  await c.query(`USE ${qi(db)}`);
  for (const x of list) {
    await c.query('SET SESSION sql_mode = ?', [x.sqlMode]);
    await c.query(rewrite(x.ddl));
  }
}

/** Moves tables to another database of the same server in one atomic statement. */
async function moveTables(c, src, tables, tgt) {
  if (!src) throw new Error('La connessione non ha un database.');
  if (src === tgt) throw new Error('Origine e destinazione coincidono.');
  if (!tables.length) throw new Error('Nessuna tabella da spostare.');
  if (!(await exists(c, tgt))) throw new Error(`Database ${tgt} non trovato.`);
  const there = new Set((await baseTables(c, tgt)).map((x) => x.toLowerCase()));
  const clash = tables.filter((x) => there.has(x.toLowerCase()));
  if (clash.length) throw new Error(`Nel database ${tgt} esistono già: ${clash.join(', ')}.`);
  const triggers = await triggersOf(c, src, tables);
  await dropTriggers(c, src, triggers);
  try { await c.query(renameStatement(src, tgt, tables)); } catch (err) {
    await createTriggers(c, src, triggers, (d) => d).catch(() => {}); // atomic: the tables are where they were
    throw err;
  }
  try { await createTriggers(c, tgt, triggers, (d) => retargetTrigger(d, src, tgt)); } catch (err) {
    throw new Error(`Tabelle spostate, ma i trigger non sono stati ricreati in ${tgt}: ${err.message}`);
  }
  return { moved: tables.length };
}

/**
 * Renames the database `src`. Returns { tables, objects, skipped, dropped }: `skipped` = views/routines/events/triggers
 * that could not be re-created (the old database is then kept, holding what is left of them).
 */
async function renameDatabase(c, src, tgt) {
  if (!src) throw new Error('La connessione non ha un database.');
  if (src === tgt) throw new Error('Origine e destinazione coincidono.');
  if (SYSTEM.has(String(src).toLowerCase())) throw new Error('Un database di sistema non si rinomina.');
  if (!validName(tgt)) throw new Error(`Nome di database non valido: ${tgt}`);
  if (await exists(c, tgt)) throw new Error(`Il database ${tgt} esiste già.`);
  const [cs] = await c.query('SELECT DEFAULT_CHARACTER_SET_NAME AS cs, DEFAULT_COLLATION_NAME AS co FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [src]);
  if (!cs) throw new Error(`Database ${src} non trovato.`);
  const tables = await baseTables(c, src);

  // everything that stays behind is read before the tables move
  const objects = [];
  for (const r of await c.query('SELECT TABLE_NAME AS n FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ?', [src])) objects.push({ kind: 'VIEW', name: String(r.n), col: 1 });
  for (const r of await c.query('SELECT ROUTINE_NAME AS n, ROUTINE_TYPE AS t FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ?', [src])) objects.push({ kind: String(r.t), name: String(r.n), col: 2 });
  for (const r of await c.query('SELECT EVENT_NAME AS n FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ?', [src])) objects.push({ kind: 'EVENT', name: String(r.n), col: 3 });
  for (const o of objects) {
    const s = await showCreate(c, o.kind, src, o.name, o.col);
    if (s.ddl === null) throw new Error(`${o.kind} ${o.name} non è leggibile (privilegi insufficienti): niente è stato toccato.`);
    Object.assign(o, s, { ddl: requalify(s.ddl, src, tgt) });
  }
  const triggers = await triggersOf(c, src, null);

  try { await c.query(`CREATE DATABASE ${qi(tgt)} CHARACTER SET ${cs.cs} COLLATE ${cs.co}`); } catch {
    await c.query(`CREATE DATABASE ${qi(tgt)} CHARACTER SET ${cs.cs}`); // the collation may be unknown to this server version
  }
  if (tables.length) {
    try {
      await dropTriggers(c, src, triggers);
      await c.query(renameStatement(src, tgt, tables));
    } catch (err) {
      // nothing moved (RENAME TABLE is atomic): put the triggers back and remove the empty new database
      await createTriggers(c, src, triggers, (d) => d).catch(() => {});
      await c.query(`DROP DATABASE ${qi(tgt)}`).catch(() => {});
      throw err;
    }
  }

  // views on views need an order: retry the failures while the number of failures keeps dropping
  await c.query(`USE ${qi(tgt)}`);
  let pending = objects;
  for (let round = 0; pending.length && round < 6; round++) {
    const next = [];
    for (const o of pending) {
      try { if (o.sqlMode) await c.query('SET SESSION sql_mode = ?', [o.sqlMode]); await c.query(o.ddl); } catch (err) { next.push({ ...o, error: err.message }); }
    }
    const stuck = next.length >= pending.length;
    pending = next;
    if (stuck) break;
  }
  const skipped = pending.map((o) => ({ kind: o.kind, name: o.name, message: o.error }));
  try { await createTriggers(c, tgt, triggers, (d) => requalify(d, src, tgt)); } catch (err) { skipped.push({ kind: 'TRIGGER', name: '', message: err.message }); }

  let dropped = false;
  if (!skipped.length) { await c.query(`DROP DATABASE ${qi(src)}`); dropped = true; }
  return { tables: tables.length, objects: objects.length, skipped, dropped };
}

module.exports = { listDatabases, moveTables, renameDatabase, baseTables, requalify, retargetTrigger };
