import {test} from 'node:test';
import assert from 'node:assert/strict';
import {provisionTenant, restoreTenant} from '../src/mariaTenant.js';

const tenant = 'p000000000001xschool';
function fake(fail = '') {
  const calls: string[] = [];
  const connection = {async query(sql: string) {
    calls.push(sql);
    if (fail && sql.startsWith(fail)) throw new Error('DDL failed');
    return [[], []];
  }} as unknown as Parameters<typeof provisionTenant>[0];
  return {connection, calls};
}
test('colliding MariaDB account survives failed creation', async () => {
  const {connection, calls} = fake('CREATE USER');
  await assert.rejects(provisionTenant(connection, tenant, 'fixture', async () => assert.fail()), /DDL failed/);
  assert.equal(calls.length, 3);
  assert.match(calls[2], /^DROP DATABASE/);
});
test('failed registration cleans up only resources created here', async () => {
  const {connection, calls} = fake();
  await assert.rejects(provisionTenant(connection, tenant, 'fixture', async () => {throw new Error('registration failed');}));
  assert.match(calls.at(-2)!, /^DROP USER/);
  assert.match(calls.at(-1)!, /^DROP DATABASE/);
});
test('restored and new users receive matching limits and scoped grants', async () => {
  const {connection, calls} = fake();
  await assert.rejects(restoreTenant(connection, 'root', 'fixture'));
  assert.equal(calls.length, 0);
  await provisionTenant(connection, tenant, 'fixture', async () => {});
  await restoreTenant(connection, tenant, 'fixture');
  assert.equal(calls[2], calls.at(-1));
  for (const index of [1,4,5]) {
    assert.match(calls[index], /MAX_USER_CONNECTIONS 5 MAX_QUERIES_PER_HOUR 100000 MAX_STATEMENT_TIME 10$/);
    assert.ok(!calls[index].includes('fixture'));
  }
});
