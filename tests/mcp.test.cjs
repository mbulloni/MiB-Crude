'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { guard, createServer } = require('../core/mcpcore.cjs');
const { createBackend, projectDir } = require('../core/mcp.cjs');
const P = require('../core/project.cjs');
const initSqlJs = require('sql.js');

test('guard accepts one read statement', () => {
  assert.equal(guard('SELECT 1;'), 'SELECT 1');
  assert.equal(guard('  with a as (select 1) select * from a '), 'with a as (select 1) select * from a');
  assert.equal(guard("select 'a; delete from t' as x"), "select 'a; delete from t' as x");
  assert.equal(guard("select 'x' -- INTO OUTFILE\n"), "select 'x' -- INTO OUTFILE");
  assert.equal(guard('(select 1) union (select 2)'), '(select 1) union (select 2)');
  for (const ok of ["select * from t where a = 'update'", 'show create table t', "select replace(a, 'x', 'y') from t", "select insert(a, 1, 1, 'x') from t", 'select truncate(1.234, 2)', 'select "a" from t']) assert.equal(guard(ok), ok);
});

test('guard refuses writes, several statements and file access', () => {
  for (const sql of ['', '  ', 'DELETE FROM t', 'update t set a=1', 'DROP TABLE t', 'CALL p()', 'USE db', 'INSERT INTO t VALUES (1)', 'COPY t TO PROGRAM \'x\'',
    'select 1; select 2', 'select 1; drop table t', "select * from t into outfile '/tmp/x'", 'select * into newt from t',
    "select '\\' into outfile '/tmp/x' -- '", 'select * from t for update', 'select * from t for no key update', 'select load_file(1)', 'select pg_read_file(1)',
    'select /*!50000 1 */', 'SELECT $$\'$$ AS a) x; COMMIT; DELETE FROM t; SELECT * FROM (SELECT $$\'$$', 'EXPLAIN SELECT 1 # 1; COMMIT; DELETE FROM t',
    'SELECT 1 AS a) q DELETE FROM t SELECT * FROM (SELECT 1 AS b', 'select * from t where id in (select 1', 'select "pg_read_file"(\'/etc/passwd\')', 'select `load_file`(1)', "select query_to_xml('select 1', true, true, '')", 'with x as (select 1) delete from t', 'explain analyze delete from t'])
    assert.throws(() => guard(sql), Error, sql);
});

const rpc = (srv, method, params, id = 1) => srv({ jsonrpc: '2.0', id, method, params });
const call = async (srv, name, args) => { const r = await rpc(srv, 'tools/call', { name, arguments: args }); return { err: !!r.result.isError, body: r.result.content[0].text }; };

async function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mibcrude-mcp-'));
  const proj = P.createProject(path.join(dir, 'p'), 'demo');
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.run("CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO customers VALUES (1,'Ada'),(2,'Bob'),(3,'Cy');");
  db.run('CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), total REAL); INSERT INTO orders VALUES (1,1,10.5),(2,1,4),(3,2,7);');
  const file = path.join(dir, 'app.sqlite');
  fs.writeFileSync(file, Buffer.from(db.export()));
  proj.connections.push({ id: 'main', name: 'Main', driver: 'sqlite', file });
  P.saveProject(proj);
  return { dir: proj.dir, file };
}

test('protocol: initialize, tools/list, notifications, null and unknown', async () => {
  const srv = createServer({}, { version: '9' });
  const init = await rpc(srv, 'initialize', { protocolVersion: '2025-03-26' });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(await srv({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.ok((await rpc(srv, 'tools/list')).result.tools.some((t) => t.name === 'run_query'));
  assert.equal((await rpc(srv, 'nope')).error.code, -32601);
  assert.equal((await srv(null)).error.code, -32600);
  assert.equal((await rpc(srv, 'tools/call', { name: 'nope' })).error.code, -32602);
});

test('project tools on a real project (SQLite): schema, query, datasources, no secrets', async () => {
  const { dir, file } = await makeProject();
  const srv = createServer(createBackend(dir));
  assert.equal(JSON.parse((await call(srv, 'project_info', {})).body).name, 'demo');
  const conns = JSON.parse((await call(srv, 'list_connections', {})).body);
  assert.deepEqual([conns[0].id, conns[0].passwordSaved], ['main', false]);
  assert.equal(JSON.parse((await call(srv, 'test_connection', { connection: 'Main' })).body).tables, 2);
  assert.deepEqual(JSON.parse((await call(srv, 'list_db_tables', { connection: 'main' })).body).map((t) => t.name), ['customers', 'orders']);
  assert.ok(JSON.parse((await call(srv, 'describe_db_table', { connection: 'main', table: 'orders' })).body).fks.length);

  const q = JSON.parse((await call(srv, 'run_query', { connection: 'main', sql: 'select * from customers order by id', max_rows: 2 })).body);
  assert.deepEqual([q.rows.length, q.truncated, q.columns], [2, true, ['id', 'name']]);
  assert.ok((await call(srv, 'run_query', { connection: 'main', sql: 'delete from customers' })).err);
  assert.equal(fs.statSync(file).size > 0, true);
  const again = JSON.parse((await call(srv, 'run_query', { connection: 'main', sql: 'select count(*) n from customers' })).body);
  assert.equal(again.rows[0][0], 3);

  const sql = 'select c.name, sum(o.total) total from customers c join orders o on o.customer_id = c.id group by c.name';
  const added = JSON.parse((await call(srv, 'add_sql_datasource', { name: 'sales', connection: 'main', sql })).body);
  assert.deepEqual(added.fields, ['name', 'total']);
  assert.ok((await call(srv, 'add_sql_datasource', { name: 'sales', connection: 'main', sql })).err, 'duplicate name');
  assert.ok((await call(srv, 'add_sql_datasource', { name: 'bad name', connection: 'main', sql })).err);
  assert.ok((await call(srv, 'add_sql_datasource', { name: 'w', connection: 'main', sql: 'delete from customers' })).err);
  const ds = JSON.parse((await call(srv, 'get_datasource', { name: 'sales' })).body);
  assert.equal(ds.source.sql, sql);
  assert.ok(fs.existsSync(path.join(dir, 'tables', 'sales.json')));

  const upd = JSON.parse((await call(srv, 'update_sql_datasource', { name: 'sales', sql: 'select c.name, count(*) n from customers c join orders o on o.customer_id = c.id group by c.name' })).body);
  assert.deepEqual([upd.added, upd.removed], [['n'], ['total']]);
  assert.ok((await call(srv, 'update_sql_datasource', { name: 'sales', sql: 'select nope from nowhere' })).err);
  assert.match(JSON.parse((await call(srv, 'get_datasource', { name: 'sales' })).body).source.sql, /count/, 'a failed update leaves the query alone');

  const imp = JSON.parse((await call(srv, 'import_tables', { connection: 'main', tables: ['customers', 'orders'] })).body);
  assert.deepEqual(imp.added, ['customers', 'orders']);
  assert.equal(JSON.parse((await call(srv, 'list_datasources', {})).body).length, 3);
});

test('save_connection writes the definition, never a password', async () => {
  const { dir } = await makeProject();
  const srv = createServer(createBackend(dir));
  const r = JSON.parse((await call(srv, 'save_connection', { id: 'erp', driver: 'mysql', host: 'db.local', database: 'erp', user: 'app', password: 'secret' })).body);
  assert.equal(r.saved.port, 3306);
  assert.equal(r.saved.password, undefined);
  assert.ok(!fs.readFileSync(path.join(dir, 'connections', 'erp.json'), 'utf8').includes('secret'));
  assert.ok(!fs.existsSync(path.join(dir, '.mibcrude-local', 'secrets.json')));
  assert.ok((await call(srv, 'save_connection', { id: '../x', driver: 'mysql' })).err);
  assert.ok((await call(srv, 'save_connection', { id: 'x', driver: 'rest' })).err);
  assert.ok((await call(srv, 'run_query', { connection: 'erp', sql: 'select 1' })).err, 'no password saved: the connection fails, no crash');
});

test('projectDir needs a project', () => {
  assert.throws(() => projectDir(['node', 'x'], {}, os.tmpdir()), /No MiB-Crude project/);
});

test('writes are one at a time, names and ids cannot collide, a saved password stays with its server', async () => {
  const { dir } = await makeProject();
  const srv = createServer(createBackend(dir));
  const sql = 'select id from customers';
  const [a, b, c] = await Promise.all([
    call(srv, 'add_sql_datasource', { name: 'one', connection: 'main', sql }),
    call(srv, 'add_sql_datasource', { name: 'two', connection: 'main', sql }),
    call(srv, 'import_tables', { connection: 'main', tables: ['customers'] }),
  ]);
  assert.deepEqual([a.err, b.err, c.err], [false, false, false]);
  for (const f of ['one', 'two', 'customers']) assert.ok(fs.existsSync(path.join(dir, 'tables', `${f}.json`)), `${f} survived the other saves`);
  assert.ok((await call(srv, 'add_sql_datasource', { name: 'ONE', connection: 'main', sql })).err, 'same file name on case-insensitive disks');

  P.writeSecrets(dir, { connections: { main: 'pw' } });
  assert.ok((await call(srv, 'save_connection', { id: 'main', driver: 'sqlite', file: '/tmp/elsewhere.sqlite' })).err, 'target changed with a saved password');
  assert.ok(!(await call(srv, 'save_connection', { id: 'main', driver: 'sqlite', name: 'Renamed' })).err, 'a rename is fine');
  assert.ok((await call(srv, 'save_connection', { id: 'x', driver: 'mysql', port: '3306' })).err, 'port must be an integer');
  assert.ok((await call(srv, 'save_connection', { id: 'x', driver: 'mysql', host: 5 })).err);
});

test('stored-procedure datasources are not refreshed here', async () => {
  const { dir } = await makeProject();
  const p = P.loadProject(dir);
  p.tables.push({ name: 'pr', connection: 'main', source: { type: 'proc', procedure: 'x', params: [] }, fields: [], keys: [], pages: {}, details: [] });
  P.saveProject(p);
  const r = await call(createServer(createBackend(dir)), 'refresh_datasource', { name: 'pr' });
  assert.ok(r.err);
  assert.match(r.body, /designer/);
});

test('--project without a folder says so', () => {
  assert.throws(() => projectDir(['node', 'x', '--project'], {}, os.tmpdir()), /--project needs a folder/);
});
