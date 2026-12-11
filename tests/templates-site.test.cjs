'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const TPL = require('../core/templates.cjs');
const P = require('../core/project.cjs');

for (const id of ['cms', 'wiki', 'helpdesk']) {
  test(`template ${id}: references point to earlier tables, sample rows match the columns`, () => {
    const tpl = TPL.TEMPLATES.find((t) => t.id === id);
    assert.ok(tpl, 'template listed');
    const seen = new Set();
    for (const t of tpl.tables) {
      const names = t.cols.map((c) => c.name);
      assert.equal(new Set(names).size, names.length, `${t.name}: unique columns`);
      for (const c of t.cols) if (c.ref) assert.ok(seen.has(c.ref.table) || c.ref.table === t.name, `${t.name}.${c.name} → ${c.ref.table}`);
      const cols = t.cols.filter((c) => !c.autoInc);
      for (const r of t.rows || []) assert.equal(r.length, cols.length, `${t.name}: a sample row has ${cols.length} values`);
      seen.add(t.name);
    }
  });
}

test('modules asked for at creation are kept in the project file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-new-'));
  try {
    const proj = P.createProject(path.join(dir, 'p'), 'p');
    proj.project.pendingTemplates = ['cms', 'helpdesk'];
    P.saveProject(proj);
    assert.deepEqual(P.loadProject(path.join(dir, 'p')).project.pendingTemplates, ['cms', 'helpdesk']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
