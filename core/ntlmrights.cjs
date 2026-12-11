'use strict';
// NTLM mode keeps the rights in the R-LAB permission table (Gruppo, Pagina, Permessi), read by the running app at
// every request (runtime/lib/Ntlm.php). This writes the designer's permission matrix there, so the first setup does
// not have to be typed by hand and a group can be changed later without regenerating. One classic row per letter:
//   S → <table>_list.php (L)   V → _view.php (R)   A → _add.php (W)   E → _edit.php (W)
//   D → _delete.php (W)        P → _print.php (R)  I → _import.php (W)
// and one row `<name>.php` (L) for the reports, charts and dashboards the group may list. Rows of other pages
// (other applications sharing the table) are never touched.

const DDL = require('./ddl.cjs');

const DEFAULTS = { permTable: 'rlab_profilazione_permission', permGroupCol: 'Gruppo', permPageCol: 'Pagina', permCol: 'Permessi' };
const LETTER_PAGE = { S: ['list', 'L'], V: ['view', 'R'], A: ['add', 'W'], E: ['edit', 'W'], D: ['delete', 'W'], P: ['print', 'R'], I: ['import', 'W'] };
const PAGE_RE = /^(.+)_(list|view|add|edit|delete|search|print|export|import)\.php$/;

/** Name the running app knows the table by: the .phpr short name when there is one, else the table name. */
const shortOf = (t) => String(t.phprShort || t.name).toLowerCase().replace(/[^a-z0-9_]/g, '_');

/** Rows [{ page, flags }] a group's permissions turn into. */
function rowsFor(proj, perms) {
  const short = Object.fromEntries(proj.tables.map((t) => [t.name, shortOf(t)]));
  const out = [];
  for (const [obj, letters] of Object.entries(perms || {})) {
    if (obj.includes(':')) {
      if (String(letters).includes('S')) out.push({ page: `${obj.slice(obj.indexOf(':') + 1).toLowerCase()}.php`, flags: 'L' });
      continue;
    }
    if (!short[obj]) continue; // a table that is no longer in the project
    for (const l of String(letters)) if (LETTER_PAGE[l]) out.push({ page: `${short[obj]}_${LETTER_PAGE[l][0]}.php`, flags: LETTER_PAGE[l][1] });
  }
  return out;
}

/** Does a stored page belong to this project (so that applying replaces it)? */
function ownsPage(proj) {
  const shorts = new Set(proj.tables.flatMap((t) => [shortOf(t), String(t.name).toLowerCase()]));
  const named = new Set([...proj.reports, ...proj.charts, ...proj.dashboards].map((x) => String(x.name).toLowerCase()));
  return (page) => {
    const p = String(page).trim().toLowerCase();
    const m = PAGE_RE.exec(p);
    if (m) return shorts.has(m[1]);
    return named.has(p.replace(/\.php$/, ''));
  };
}

/**
 * Replaces, for every non-administrator group of the project, the rows of this project's pages in the permission
 * table (created when missing). `c` is a core/db.cjs client, `conn` its connection. Returns { groups, deleted, inserted, created }.
 */
async function apply(c, conn, ntlm, proj) {
  const cfg = { ...DEFAULTS, ...Object.fromEntries(Object.entries(ntlm || {}).filter(([k, v]) => k in DEFAULTS && v)) };
  const dialect = DDL.dialectOf(conn);
  const q = (n) => DDL.quote(dialect, n);
  const table = cfg.permTable.split('.').map(q).join('.');
  const own = ownsPage(proj);
  const groups = proj.security.groups.filter((g) => !g.admin && g.id !== '<guest>');
  let deleted = 0;
  let inserted = 0;
  let created = false;
  try { await c.query(`SELECT 1 FROM ${table} WHERE 1 = 0`); } catch {
    // not there yet (the app creates it at its first access): made here, so «Apply» works on a project not yet run
    const col = (name, size) => `${q(name)} ${DDL.sqlType(dialect, { type: 'varchar', size })}`;
    try { await c.query(`CREATE TABLE ${table} (${col(cfg.permGroupCol, 50)}, ${col(cfg.permPageCol, 255)}, ${col(cfg.permCol, 25)})`); } catch (err) {
      throw new Error(`La tabella dei permessi ${cfg.permTable} non esiste e non è stato possibile crearla: ${err.message}`);
    }
    created = true;
  }
  for (const g of groups) {
    const existing = await c.query(`SELECT ${q(cfg.permPageCol)} AS p FROM ${table} WHERE ${q(cfg.permGroupCol)} = ?`, [g.id]);
    for (const r of existing) {
      const page = r.p ?? r.P;
      if (!own(page)) continue;
      await c.query(`DELETE FROM ${table} WHERE ${q(cfg.permGroupCol)} = ? AND ${q(cfg.permPageCol)} = ?`, [g.id, page]);
      deleted++;
    }
    for (const row of rowsFor(proj, proj.security.permissions[g.id])) {
      await c.query(`INSERT INTO ${table} (${q(cfg.permGroupCol)}, ${q(cfg.permPageCol)}, ${q(cfg.permCol)}) VALUES (?, ?, ?)`, [g.id, row.page, row.flags]);
      inserted++;
    }
  }
  return { groups: groups.length, deleted, inserted, created };
}

module.exports = { rowsFor, ownsPage, apply, shortOf };
