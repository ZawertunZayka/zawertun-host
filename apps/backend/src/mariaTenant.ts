import type {Pool} from 'mysql2/promise';

type Connection = Pick<Pool, 'query'>;
const limits = 'WITH MAX_USER_CONNECTIONS 5 MAX_QUERIES_PER_HOUR 100000 MAX_STATEMENT_TIME 10';
const privileges = 'SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, INDEX, ALTER, CREATE TEMPORARY TABLES, LOCK TABLES, EXECUTE, CREATE VIEW, SHOW VIEW, TRIGGER';

function validate(name: string) {
  if (!/^p[0-9a-f]{12}x[a-z0-9]{6,16}$/.test(name)) throw new Error('Invalid tenant name');
}

async function grant(connection: Connection, name: string) {
  await connection.query(`GRANT ${privileges} ON ??.* TO ?@'%'`, [name, name]);
}

export async function provisionTenant(connection: Connection, name: string, password: string, register: () => Promise<void>) {
  validate(name);
  await connection.query('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', [name]);
  let created = false;
  try {
    await connection.query(`CREATE USER ?@'%' IDENTIFIED BY ? ${limits}`, [name, password]);
    created = true;
    await grant(connection, name);
    await connection.query("GRANT ALL PRIVILEGES ON ??.* TO 'zh_admin'@'%'", [name]);
    await register();
  } catch (error) {
    // DDL commits implicitly. Never drop a pre-existing account on a name collision.
    try {
      if (created) await connection.query("DROP USER IF EXISTS ?@'%'", [name]);
    } finally {
      await connection.query('DROP DATABASE IF EXISTS ??', [name]);
    }
    throw error;
  }
}

export async function restoreTenant(connection: Connection, name: string, password: string) {
  validate(name);
  await connection.query(`CREATE USER IF NOT EXISTS ?@'%' IDENTIFIED BY ? ${limits}`, [name, password]);
  await connection.query(`ALTER USER ?@'%' IDENTIFIED BY ? ${limits}`, [name, password]);
  await grant(connection, name);
}
