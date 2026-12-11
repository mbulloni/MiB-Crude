'use strict';
// CMS and WIKI templates for a project: the structure of the R-LAB 4 CMS and of the MiB-Crude WIKI (same tables, same
// states), empty but for a few categories and site parameters, to be filled in later by the project's editors.

const id = { name: 'id', type: 'int', pk: true, autoInc: true };
const S = (name, size, nn) => ({ name, type: 'varchar', size, nullable: !nn });
const T = (name, nn) => ({ name, type: 'text', nullable: !nn });
const N = (name) => ({ name, type: 'int', nullable: false, default: '0' });
const B = (name) => ({ name, type: 'bool', nullable: false, default: '1' });
const DT = (name, nn) => ({ name, type: 'datetime', nullable: !nn, ...(nn ? { default: 'CURRENT_TIMESTAMP' } : {}) });
const FK = (name, table) => ({ name, type: 'int', nullable: true, ref: { table } });
const list = (...vals) => ({ kind: 'list', values: vals.map(([value, it, en]) => ({ value, label: { it, en: en || it } })) });

const DRAFT = list(['bozza', 'Bozza', 'Draft'], ['pubblicata', 'Pubblicata', 'Published'], ['archiviata', 'Archiviata', 'Archived']);
const STATE = (def) => ({ type: 'select', lookup: def });

/** Shared field settings: lists, rich text, timestamps filled by the app. */
function tune(p, rules) {
  for (const [table, fields] of Object.entries(rules)) {
    const t = p.tables.find((x) => x.name === table);
    if (!t) continue;
    for (const [name, r] of Object.entries(fields)) {
      const f = t.fields.find((x) => x.name === name);
      if (!f) continue;
      if (r.list) { f.editAs = STATE(r.list); f.viewAs = { type: 'lookup' }; f.filter = true; f.defaultValue = r.def || ''; }
      if (r.rich) { f.editAs = { type: 'richtext' }; f.show.list = false; f.show.print = false; }
      if (r.now) { f.autoUpdate = r.now === 'edit' ? { add: '{now}', edit: '{now}' } : { add: '{now}' }; f.editAs = { type: 'readonly' }; f.show.add = false; f.show.edit = false; }
      if (r.user) f.autoUpdate = { add: '{user}' };
      if (r.hide) f.show.list = false;
    }
    if (rules[table].__sort && t.pages.list) t.pages.list.defaultSort = rules[table].__sort;
  }
}
const sort = (field, dir = 'desc') => ({ field, dir });

const CMS = {
  id: 'cms', icon: 'journal-richtext', name: { it: 'CMS del progetto', en: 'Project CMS' },
  description: { it: 'Pagine, sezioni, news, documenti, FAQ, media, voci di menu, avvisi e parametri del sito: da popolare con i contenuti del progetto.', en: 'Pages, sections, news, documents, FAQ, media, menu entries, notices and site parameters, to be filled in with the project\'s content.' },
  tables: [
    { name: 'cms_sezioni', label: ['Sezioni', 'Sections'], icon: 'diagram-3', cols: [id, FK('parent_id', 'cms_sezioni'), S('slug', 120, true), S('titolo', 200, true), S('descrizione', 500), S('icona', 60), N('ordine'), B('attiva')] },
    { name: 'cms_categorie', label: ['Categorie', 'Categories'], icon: 'folder', cols: [id, { name: 'ambito', type: 'varchar', size: 20, nullable: false }, S('nome', 120, true), S('slug', 120, true), N('ordine'), B('attiva')],
      rows: [['news', 'Generale', 'generale', 0, 1], ['documenti', 'Generale', 'generale', 0, 1], ['faq', 'Generale', 'generale', 0, 1], ['media', 'Generale', 'generale', 0, 1]] },
    { name: 'cms_pagine', label: ['Pagine', 'Pages'], icon: 'file-earmark-text', cols: [id, FK('sezione_id', 'cms_sezioni'), S('slug', 160, true), S('titolo', 250, true), S('sommario', 500), T('contenuto'), S('meta_descrizione', 300),
      { name: 'stato', type: 'varchar', size: 12, nullable: false, default: 'bozza' }, DT('pubblica_dal'), DT('pubblica_al'), S('autore', 80), DT('creata_il', true), DT('modificata_il', true)] },
    { name: 'cms_news', label: ['News', 'News'], icon: 'newspaper', cols: [id, FK('categoria_id', 'cms_categorie'), S('titolo', 250, true), S('sommario', 500), T('testo'), S('immagine', 255), B('in_evidenza'),
      { name: 'stato', type: 'varchar', size: 12, nullable: false, default: 'bozza' }, DT('pubblica_dal'), DT('pubblica_al'), S('autore', 80), DT('creata_il', true)] },
    { name: 'cms_documenti', label: ['Documenti', 'Documents'], icon: 'file-earmark-arrow-down', cols: [id, FK('categoria_id', 'cms_categorie'), S('titolo', 250, true), S('descrizione', 1000), S('file', 255), S('versione', 20),
      { name: 'stato', type: 'varchar', size: 12, nullable: false, default: 'bozza' }, DT('caricato_il', true)] },
    { name: 'cms_faq', label: ['FAQ', 'FAQ'], icon: 'question-circle', cols: [id, FK('categoria_id', 'cms_categorie'), S('domanda', 500, true), { name: 'risposta', type: 'text', nullable: false }, N('ordine'), B('attiva')] },
    { name: 'cms_media', label: ['Media', 'Media'], icon: 'images', cols: [id, FK('categoria_id', 'cms_categorie'), S('titolo', 200, true), S('file', 255, true), S('testo_alternativo', 250), DT('caricato_il', true)] },
    { name: 'cms_menu_voci', label: ['Voci di menu', 'Menu entries'], icon: 'list', cols: [id, FK('parent_id', 'cms_menu_voci'), S('etichetta', 120, true), FK('pagina_id', 'cms_pagine'), S('url', 500), S('gruppi', 300), N('ordine'), B('attiva')] },
    { name: 'cms_avvisi', label: ['Avvisi', 'Notices'], icon: 'megaphone', cols: [id, S('messaggio', 1000, true), { name: 'tipo', type: 'varchar', size: 12, nullable: false, default: 'info' }, DT('dal'), DT('al'), B('attivo')] },
    { name: 'cms_parametri', label: ['Parametri del sito', 'Site parameters'], icon: 'gear', cols: [{ name: 'chiave', type: 'varchar', size: 80, pk: true, nullable: false }, T('valore'), S('descrizione', 300)],
      rows: [['nome_sito', '', 'Nome del sito'], ['contatti_email', '', 'Indirizzo email per i contatti'], ['pie_di_pagina', '', 'Testo a piè di pagina']] },
  ],
  tweak(p) {
    tune(p, {
      cms_categorie: { ambito: { list: list(['news', 'News'], ['documenti', 'Documenti', 'Documents'], ['faq', 'FAQ'], ['media', 'Media']), def: 'news' } },
      cms_pagine: { contenuto: { rich: true }, stato: { list: DRAFT, def: 'bozza' }, autore: { user: true }, creata_il: { now: 'add' }, modificata_il: { now: 'edit' }, __sort: sort('modificata_il') },
      cms_news: { testo: { rich: true }, stato: { list: DRAFT, def: 'bozza' }, autore: { user: true }, creata_il: { now: 'add' }, __sort: sort('creata_il') },
      cms_documenti: { stato: { list: list(['bozza', 'Bozza', 'Draft'], ['pubblicato', 'Pubblicato', 'Published'], ['archiviato', 'Archiviato', 'Archived']), def: 'bozza' }, caricato_il: { now: 'add' }, __sort: sort('caricato_il') },
      cms_faq: { risposta: { rich: true } },
      cms_media: { caricato_il: { now: 'add' } },
      cms_avvisi: { tipo: { list: list(['info', 'Informazione', 'Information'], ['attenzione', 'Attenzione', 'Warning'], ['critico', 'Critico', 'Critical']), def: 'info' } },
    });
    return { group: { it: 'CMS', en: 'CMS' }, icon: 'journal-richtext', extra: [] };
  },
};

const WIKI = {
  id: 'wiki', icon: 'book', name: { it: 'WIKI del progetto', en: 'Project WIKI' },
  description: { it: 'Sezioni, pagine, FAQ, glossario e note di versione per la documentazione del progetto: da popolare in seguito.', en: 'Sections, pages, FAQ, glossary and release notes for the project\'s documentation, to be filled in later.' },
  tables: [
    { name: 'wiki_sezioni', label: ['Sezioni', 'Sections'], icon: 'folder', cols: [id, FK('parent_id', 'wiki_sezioni'), S('slug', 120, true), S('titolo', 200, true), S('descrizione', 500), { name: 'pubblico', type: 'varchar', size: 12, nullable: false, default: 'tutti' }, S('icona', 60), N('ordine'), B('attiva')] },
    { name: 'wiki_pagine', label: ['Pagine', 'Pages'], icon: 'file-earmark-text', cols: [id, FK('sezione_id', 'wiki_sezioni'), S('slug', 160, true), S('titolo', 250, true), S('sommario', 500), T('contenuto'), S('versione_da', 20), S('fonte', 200), N('ordine'),
      { name: 'stato', type: 'varchar', size: 12, nullable: false, default: 'bozza' }, S('autore', 80), DT('creata_il', true), DT('modificata_il', true)] },
    { name: 'wiki_faq', label: ['FAQ', 'FAQ'], icon: 'question-circle', cols: [id, FK('sezione_id', 'wiki_sezioni'), S('domanda', 500, true), { name: 'risposta', type: 'text', nullable: false }, N('ordine'), B('attiva')] },
    { name: 'wiki_glossario', label: ['Glossario', 'Glossary'], icon: 'spellcheck', cols: [id, S('termine', 120, true), S('definizione', 1000, true), FK('pagina_id', 'wiki_pagine')] },
    { name: 'wiki_versioni', label: ['Versioni', 'Releases'], icon: 'tag', cols: [id, S('versione', 20, true), S('titolo', 250), T('note'), { name: 'rilasciata_il', type: 'date', nullable: true }] },
  ],
  tweak(p) {
    tune(p, {
      wiki_sezioni: { pubblico: { list: list(['tutti', 'Tutti', 'Everyone'], ['utente', 'Utente', 'User'], ['sviluppatore', 'Sviluppatore', 'Developer']), def: 'tutti' } },
      wiki_pagine: { contenuto: { rich: true }, stato: { list: DRAFT, def: 'bozza' }, autore: { user: true }, creata_il: { now: 'add' }, modificata_il: { now: 'edit' }, __sort: sort('modificata_il') },
      wiki_faq: { risposta: { rich: true } },
      wiki_versioni: { note: { rich: true }, __sort: sort('rilasciata_il') },
    });
    return { group: { it: 'WIKI', en: 'WIKI' }, icon: 'book', extra: [] };
  },
};

module.exports = [CMS, WIKI];
