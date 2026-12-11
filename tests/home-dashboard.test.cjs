'use strict';
// A dashboard named "home" is the home page of the app (also behind the Home entry), instead of the cards of the tables.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const P = require('../core/project.cjs');
const G = require('../core/generator.cjs');
const { datasourceFromSchema } = require('../core/defaults.cjs');

const PHP = process.env.MIBCRUDE_PHP_BIN || 'php';
const SQLITE = /^pdo_sqlite$/m.test(execFileSync(PHP, ['-m'], { encoding: 'utf8' }));

async function app(withHome, fn, homePage = '', dashName = 'home') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mibcrude-home-'));
  const port = 19600 + Math.floor(Math.random() * 90);
  const dbFile = path.join(dir, 'app.sqlite');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile); db.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, customer TEXT)'); db.close();
  const proj = P.createProject(dir, 'homeapp');
  proj.connections.push({ id: 'main', name: 'Main', driver: 'sqlite', file: dbFile });
  P.writeSecrets(dir, { connections: { main: '' } });
  const col = (name, type, pk) => ({ name, type, dbType: type === 'int' ? 'INTEGER' : 'TEXT', nullable: !pk, pk: !!pk, autoInc: !!pk });
  proj.tables.push(datasourceFromSchema({ name: 'orders', columns: [col('id', 'int', true), col('customer', 'varchar')], pk: ['id'], fks: [] }, { connection: 'main', languages: proj.project.languages, settings: proj.project.settings }));
  if (homePage) proj.project.settings.homePage = homePage;
  if (withHome) proj.dashboards.push({ name: dashName, title: { it: 'Cruscotto' }, items: [{ id: 'b1', type: 'html', html: { it: '<p>BENVENUTO NEL CRUSCOTTO</p>' } }] });
  P.saveProject(proj);
  const out = G.generate(P.loadProject(dir), { secrets: P.readSecrets(dir), outDir: path.join(dir, 'out') }).outDir;
  const server = spawn(PHP, ['-S', `127.0.0.1:${port}`, '-t', out], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/index.php`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    const get = (q) => fetch(`http://127.0.0.1:${port}/index.php${q}`).then((r) => r.text());
    get.base = `http://127.0.0.1:${port}/index.php`;
    await fn(get);
  } finally { server.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('a dashboard named "home" is the home page', { skip: !SQLITE && 'pdo_sqlite' }, async () => {
  await app(true, async (get) => {
    for (const q of ['', '?p=home', '?p=home&menu=1']) assert.match(await get(q), /BENVENUTO NEL CRUSCOTTO/, q || 'start');
  });
});

test('without it the home keeps the cards of the tables', { skip: !SQLITE && 'pdo_sqlite' }, async () => {
  await app(false, async (get) => {
    const html = await get('?p=home');
    assert.doesNotMatch(html, /BENVENUTO/);
    assert.match(html, /p=list&amp;t=orders|p=list&t=orders/, 'a card links to the table');
  });
});

test('settings.homePage = dashboard:<name> makes that dashboard the home, a plain URL still redirects', { skip: !SQLITE && 'pdo_sqlite' }, async () => {
  await app(true, async (get) => {
    for (const q of ['', '?p=home&menu=1']) assert.match(await get(q), /BENVENUTO NEL CRUSCOTTO/, q || 'start');
  }, 'dashboard:benvenuto', 'benvenuto');
  await app(false, async (get) => {
    const r = await fetch(get.base + '?p=home', { redirect: 'manual' });
    assert.strictEqual(r.status, 302);
    assert.match(r.headers.get('location'), /p=list&t=orders/);
  }, 'index.php?p=list&t=orders');
});
