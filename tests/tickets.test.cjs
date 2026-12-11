'use strict';
// Ticket page for ordinary users (runtime/lib/Tickets.php), apart from the generated management of the tickets:
// a user with no right on the tables opens a ticket, follows it and answers; nobody sees the others' tickets.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const P = require('../core/project.cjs');
const G = require('../core/generator.cjs');
const TPL = require('../core/templates.cjs');

const PHP = process.env.MIBCRUDE_PHP_BIN || 'php';
const SQLITE = /^pdo_sqlite$/m.test(execFileSync(PHP, ['-m'], { encoding: 'utf8' }));
const PORT = 19700 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}/index.php`;
let server;
let dir;
let dbFile;

const sql = (statements) => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile);
  try { return statements.map((s) => (/^\s*select/i.test(s) ? db.prepare(s).all() : db.exec(s))); } finally { db.close(); }
};

function client(account) {
  const jar = {};
  const req = async (url, opts = {}) => {
    const headers = { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), 'X-Remote-User': account, ...(opts.headers || {}) };
    const r = await fetch(BASE + url, { redirect: 'manual', ...opts, headers });
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); jar[k] = v; }
    const text = await r.text();
    const leak = text.match(/(Deprecated|Warning|Notice|Fatal error)(<\/b>)?: [^\n]{0,240}/);
    assert.ok(!leak, `PHP message in ${url}: ${leak && leak[0]}`);
    return { status: r.status, location: r.headers.get('location'), text };
  };
  const post = async (url, form) => {
    const page = await req(url);
    const csrf = (page.text.match(/name="_csrf" value="([a-f0-9]+)"/) || [])[1];
    return req(url, { method: 'POST', body: new URLSearchParams({ _csrf: csrf, ...form }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  };
  return { req, post };
}

test.before(async () => {
  if (!SQLITE) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mibcrude-tickets-'));
  dbFile = path.join(dir, 'app.sqlite');
  const conn = { id: 'main', name: 'Main', driver: 'sqlite', file: dbFile };
  const proj = P.createProject(dir, 'tkt');
  proj.connections.push(conn);
  P.writeSecrets(dir, { connections: { main: '' } });
  await TPL.apply(proj, conn, '', 'helpdesk', { sample: false });
  proj.security.enabled = true;
  proj.security.mode = 'ntlm';
  proj.security.ntlm = { trustedHeader: 'X-Remote-User', suffix: '@x.it', accessLog: false, profileTable: '', adminGroups: ['AMMINISTRATORE'] };
  P.saveProject(proj);
  sql([
    "INSERT INTO hd_categories (name) VALUES ('Hardware')",
    'CREATE TABLE rlab_profilazione_gruppo (username VARCHAR(255), gruppo VARCHAR(255) NOT NULL, AREA VARCHAR(255) NOT NULL)',
    "INSERT INTO rlab_profilazione_gruppo VALUES ('UTENTE1@x.it', 'UTENTI', ''), ('UTENTE2@x.it', 'UTENTI', ''), ('CAPO@x.it', 'AMMINISTRATORE', '')",
    'CREATE TABLE rlab_profilazione_permission (Gruppo VARCHAR(14), Pagina VARCHAR(255), Permessi VARCHAR(25))',
  ]);
  const out = G.generate(P.loadProject(dir), { secrets: P.readSecrets(dir), outDir: path.join(dir, 'out') }).outDir;
  assert.deepStrictEqual(G.lint(out), []);
  server = spawn(PHP, ['-d', 'display_errors=1', '-d', 'error_reporting=-1', '-S', `127.0.0.1:${PORT}`, '-t', out], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(BASE); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
});

test.after(() => { if (server) server.kill(); if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

test('a user with no right on the tables opens a ticket, follows it and answers', { skip: !SQLITE && `${PHP} senza pdo_sqlite` }, async () => {
  const u = client('DOM\\utente1');
  // no right on the generated screens
  assert.strictEqual((await u.req('?p=list&t=hd_tickets')).status, 403);
  assert.strictEqual((await u.req('?p=list&t=hd_comments')).status, 403);
  // the page: form with the categories of the template
  let r = await u.req('?p=ticket');
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /name="title"/);
  assert.match(r.text, /Hardware/);
  assert.match(r.text, /Apri un ticket|Open a ticket/);
  assert.doesNotMatch(r.text, /name="status"|name="assigned_to"|name="requester"/, 'no status, assignment or requester to fill');
  // open one: status, requester and time are set by the app, whatever is posted
  r = await u.post('?p=ticket', { open: '1', title: 'Stampante guasta', category_id: '1', priority: 'high', description: 'Non stampa', status: 'closed', requester: 'altro', assigned_to: 'io' });
  assert.strictEqual(r.status, 302);
  const row = sql(["SELECT title, category_id, priority, status, requester, assigned_to, description, opened_at FROM hd_tickets"])[0];
  assert.strictEqual(row.length, 1);
  assert.deepStrictEqual({ ...row[0], opened_at: !!row[0].opened_at }, { title: 'Stampante guasta', category_id: 1, priority: 'high', status: 'open', requester: 'UTENTE1@x.it', assigned_to: null, description: 'Non stampa', opened_at: true });
  // no title: nothing is created
  await u.post('?p=ticket', { open: '1', title: '   ' });
  assert.strictEqual(sql(['SELECT COUNT(*) AS n FROM hd_tickets'])[0][0].n, 1);
  // the list and the thread
  r = await u.req('?p=ticket');
  assert.match(r.text, /Stampante guasta/);
  const id = sql(['SELECT id FROM hd_tickets'])[0][0].id;
  r = await u.post(`?p=ticket&id=${id}`, { comment: '1', ticket: String(id), body: 'Ho riavviato, niente' });
  assert.strictEqual(r.status, 302);
  assert.deepStrictEqual(sql(['SELECT author, body FROM hd_comments WHERE ticket_id = ' + id])[0].map((x) => ({ ...x })), [{ author: 'UTENTE1@x.it', body: 'Ho riavviato, niente' }]);
  r = await u.req(`?p=ticket&id=${id}`);
  assert.match(r.text, /Ho riavviato, niente/);
  // another user sees nothing of it, and cannot answer
  const o = client('DOM\\utente2');
  assert.doesNotMatch((await o.req('?p=ticket')).text, /Stampante guasta/);
  assert.strictEqual((await o.req(`?p=ticket&id=${id}`)).status, 404);
  await o.post('?p=ticket', { comment: '1', ticket: String(id), body: 'intruso' });
  assert.strictEqual(sql(['SELECT COUNT(*) AS n FROM hd_comments'])[0][0].n, 1);
  // a closed ticket takes no more answers
  sql(["UPDATE hd_tickets SET status = 'closed'"]);
  assert.doesNotMatch((await u.req(`?p=ticket&id=${id}`)).text, /name="body"/);
  // the administrator works on the generated management
  const a = client('DOM\\capo');
  assert.strictEqual((await a.req('?p=list&t=hd_tickets')).status, 200);
  assert.match((await a.req('?p=list&t=hd_tickets')).text, /Stampante guasta|dt/);
});

test('menu groups are closed unless they hold the current page', { skip: !SQLITE && `${PHP} senza pdo_sqlite` }, async () => {
  const a = client('DOM\\capo');
  const home = (await a.req('?p=home&menu=1')).text;
  assert.match(home, /mc-group collapsed/, 'the default layout has groups');
  assert.doesNotMatch(home, /collapse show/, 'none is open on the home');
  const tk = (await a.req('?p=ticket')).text;
  assert.doesNotMatch(tk, /collapse show/, 'none is open on the ticket page');
  assert.match(tk, /nav-link active" href="index\.php\?p=ticket"/, 'the entry of the page is the current one');
  assert.match((await a.req('?p=list&t=hd_tickets')).text, /collapse show/, 'the group of the current table is open');
});
