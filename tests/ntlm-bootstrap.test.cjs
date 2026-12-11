'use strict';
// A new Windows (NTLM) project: the profile tables (MiB_profilazione_*) are created by the app itself; in the designer's
// preview the developer becomes the first administrator, a published app never promotes anybody.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const P = require('../core/project.cjs');
const G = require('../core/generator.cjs');

const PHP = process.env.MIBCRUDE_PHP_BIN || 'php';
const SQLITE = /^pdo_sqlite$/m.test(execFileSync(PHP, ['-m'], { encoding: 'utf8' }));
const NTLM = { trustedHeader: 'X-Remote-User', suffix: '@azienda.it', accessLog: false, userTable: 'MiB_profilazione_gruppo', permTable: 'MiB_profilazione_permission', profileTable: '' };

async function run(label, extraArgs, headers, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mibcrude-boot-'));
  const dbFile = path.join(dir, 'app.sqlite');
  const port = 19800 + Math.floor(Math.random() * 90);
  const proj = P.createProject(dir, 'boot');
  proj.connections.push({ id: 'main', name: 'Main', driver: 'sqlite', file: dbFile });
  P.writeSecrets(dir, { connections: { main: '' } });
  proj.security.enabled = true;
  proj.security.mode = 'ntlm';
  proj.security.ntlm = NTLM;
  P.saveProject(proj);
  const out = G.generate(P.loadProject(dir), { secrets: P.readSecrets(dir), outDir: path.join(dir, 'out') }).outDir;
  const server = spawn(PHP, [...extraArgs(dir), '-S', `127.0.0.1:${port}`, '-t', out], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/index.php`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    const r = await fetch(`http://127.0.0.1:${port}/index.php?p=admin`, { redirect: 'manual', headers });
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbFile);
    try { await fn(r.status, db); } finally { db.close(); }
  } finally { server.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('preview: the tables are created and the developer is the first administrator', { skip: !SQLITE && 'pdo_sqlite' }, async () => {
  const prepend = (dir) => { const f = path.join(dir, 'pre.php'); fs.writeFileSync(f, "<?php define('MIBCRUDE_PREVIEW', true); $_SERVER['REMOTE_USER'] = 'DOM\\\\sviluppo';\n"); return ['-d', `auto_prepend_file=${f}`]; };
  await run('preview', prepend, {}, async (status, db) => {
    assert.strictEqual(status, 200, 'the administration opens');
    assert.deepStrictEqual(db.prepare('SELECT username, gruppo FROM MiB_profilazione_gruppo').all().map((x) => ({ ...x })), [{ username: 'SVILUPPO@azienda.it', gruppo: 'AMMINISTRATORE' }]);
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name = 'MiB_profilazione_permission'").get());
  });
});

test('published app: tables are created but nobody is promoted', { skip: !SQLITE && 'pdo_sqlite' }, async () => {
  await run('published', () => [], { 'X-Remote-User': 'DOM\\sviluppo' }, async (status, db) => {
    assert.strictEqual(status, 403);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM MiB_profilazione_gruppo').get().n, 0);
  });
});
