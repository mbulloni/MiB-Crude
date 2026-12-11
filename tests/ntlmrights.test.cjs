'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { rowsFor, ownsPage } = require('../core/ntlmrights.cjs');

const proj = {
  tables: [{ name: 'cms_pagine' }, { name: 'Wiki Faq', phprShort: 'Wiki-Faq' }],
  reports: [{ name: 'Mensile' }], charts: [{ name: 'Andamento' }], dashboards: [],
};

test('every letter becomes one classic page row, reports and charts one named row', () => {
  const rows = rowsFor(proj, { cms_pagine: 'SVAEDPI', 'Wiki Faq': 'SV', 'report:Mensile': 'S', 'chart:Andamento': 'V', gone: 'S' });
  assert.deepEqual(rows.filter((r) => r.page.startsWith('cms_pagine_')).map((r) => `${r.page}=${r.flags}`),
    ['cms_pagine_list.php=L', 'cms_pagine_view.php=R', 'cms_pagine_add.php=W', 'cms_pagine_edit.php=W', 'cms_pagine_delete.php=W', 'cms_pagine_print.php=R', 'cms_pagine_import.php=W']);
  assert.deepEqual(rows.filter((r) => r.page.startsWith('wiki_faq')).map((r) => r.page), ['wiki_faq_list.php', 'wiki_faq_view.php']); // short name, sanitised
  assert.deepEqual(rows.filter((r) => r.page === 'mensile.php'), [{ page: 'mensile.php', flags: 'L' }]);
  assert.equal(rows.some((r) => r.page.startsWith('andamento')), false); // charts only carry «S»
  assert.equal(rows.some((r) => r.page.startsWith('gone')), false);
});

test('only this project\'s pages are replaced', () => {
  const own = ownsPage(proj);
  assert.equal(own('CMS_PAGINE_LIST.PHP'), true);
  assert.equal(own('mensile.php'), true);
  assert.equal(own('index.php'), false);
  assert.equal(own('k-ordini_list.php'), false); // another application
});
