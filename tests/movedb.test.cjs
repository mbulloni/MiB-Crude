'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { requalify, retargetTrigger } = require('../core/movedb.cjs');

test('requalify rewrites quoted and bare qualifiers of the old database', () => {
  assert.equal(requalify('select * from `a`.`t` join a.u', 'a', 'b'), 'select * from `b`.`t` join `b`.u');
  assert.equal(requalify('select data.x, mydata.y from `a`.`t`', 'a', 'b'), 'select data.x, mydata.y from `b`.`t`'); // not inside longer names
  assert.equal(requalify('select 1 from `a b`.`t`', 'a b', 'c'), 'select 1 from `c`.`t`');
});

test('retargetTrigger moves the trigger name and its ON table, not the other qualifiers', () => {
  const ddl = 'CREATE DEFINER=`root`@`%` TRIGGER `a`.`tg` BEFORE INSERT ON `a`.`p` FOR EACH ROW INSERT INTO `a`.`log` VALUES (NEW.id)';
  assert.equal(retargetTrigger(ddl, 'a', 'b'), 'CREATE DEFINER=`root`@`%` TRIGGER `b`.`tg` BEFORE INSERT ON `b`.`p` FOR EACH ROW INSERT INTO `a`.`log` VALUES (NEW.id)');
  assert.equal(retargetTrigger('CREATE TRIGGER tg BEFORE INSERT ON p FOR EACH ROW SET NEW.n = 1', 'a', 'b'), 'CREATE TRIGGER tg BEFORE INSERT ON p FOR EACH ROW SET NEW.n = 1');
});
