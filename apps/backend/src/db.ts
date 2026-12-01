import postgres from 'postgres';
import {drizzle} from 'drizzle-orm/postgres-js';
import mysql from 'mysql2/promise';
import {config} from './config.js';
import {postgresAdminRoleSql} from './postgresAdmin.js';
import * as schema from './schema.js';
import {randomUUID,randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
export const sql=postgres({host:config.PG_HOST,port:config.PG_PORT,database:'zawertun',username:'zawertun',password:config.PG_PASSWORD,max:8,onnotice:()=>{}});
export const db=drizzle(sql,{schema});
export const maria=mysql.createPool({host:'mariadb',user:'root',password:config.MYSQL_ROOT_PASSWORD,connectionLimit:4,multipleStatements:false});
export async function ensureAdminMariaDb(){
 await maria.query("CREATE USER IF NOT EXISTS 'zh_admin'@'%' IDENTIFIED BY ?",[config.ADMIN_DB_PASSWORD]);
 await maria.query("ALTER USER 'zh_admin'@'%' IDENTIFIED BY ?",[config.ADMIN_DB_PASSWORD]);
 const [rows]=await maria.query("SELECT SCHEMA_NAME AS name FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME NOT IN ('information_schema','mysql','performance_schema','sys')");
 for(const {name} of rows as {name:string}[])await maria.query("GRANT ALL PRIVILEGES ON ??.* TO 'zh_admin'@'%'",[name]);
}
export async function ensureAdminPostgres(){
 const [role]=await sql`SELECT rolname FROM pg_roles WHERE rolname='zh_pgadmin'`;
 if(role)await sql.unsafe(postgresAdminRoleSql('alter',config.PG_ADMIN_PASSWORD));
 else await sql.unsafe(postgresAdminRoleSql('create',config.PG_ADMIN_PASSWORD));
 await sql`GRANT CONNECT ON DATABASE zawertun TO zh_pgadmin`;
 await sql`GRANT USAGE, CREATE ON SCHEMA public TO zh_pgadmin`;
 await sql`GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO zh_pgadmin`;
 await sql`GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO zh_pgadmin`;
 await sql`ALTER DEFAULT PRIVILEGES FOR ROLE zawertun IN SCHEMA public GRANT ALL PRIVILEGES ON TABLES TO zh_pgadmin`;
 await sql`ALTER DEFAULT PRIVILEGES FOR ROLE zawertun IN SCHEMA public GRANT ALL PRIVILEGES ON SEQUENCES TO zh_pgadmin`;
}
export async function migrate(){await sql.unsafe(`
CREATE TABLE IF NOT EXISTS users(id uuid PRIMARY KEY, username text UNIQUE NOT NULL,email text UNIQUE NOT NULL,password_hash text NOT NULL,email_verified boolean NOT NULL DEFAULT true,role text NOT NULL DEFAULT 'user',disabled boolean NOT NULL DEFAULT false,max_projects integer NOT NULL DEFAULT 3,created_at timestamptz DEFAULT now());
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS school_email_verified_at timestamptz;
CREATE TABLE IF NOT EXISTS microsoft_identities(
 tenant_id uuid NOT NULL,
 object_id uuid NOT NULL,
 user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
 linked_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,object_id)
);
CREATE TABLE IF NOT EXISTS microsoft_login_attempts(
 state_hash text PRIMARY KEY,
 browser_hash text NOT NULL,
 verifier text NOT NULL,
 nonce text NOT NULL,
 link_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
 link_password_digest text,
 expires_at timestamptz NOT NULL
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_version text NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_accepted_at timestamptz NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_data text NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS messenger_last_seen_at timestamptz NULL;
CREATE TABLE IF NOT EXISTS email_verification_tokens(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,token_hash text UNIQUE NOT NULL,expires_at timestamptz NOT NULL,used_at timestamptz,created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS email_verification_tokens_user_id_idx ON email_verification_tokens(user_id);
CREATE INDEX IF NOT EXISTS email_verification_tokens_expiry_idx ON email_verification_tokens(expires_at);
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_until timestamptz NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_reason text NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS supporter boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS supporter_since timestamptz NULL;
CREATE TABLE IF NOT EXISTS projects(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),name text NOT NULL,slug text UNIQUE NOT NULL,runtime text NOT NULL,container_id text,status text NOT NULL DEFAULT 'creating',memory_mb integer NOT NULL DEFAULT 128,storage_mb integer NOT NULL DEFAULT 4096,packages text NOT NULL DEFAULT '[]',sftp_port integer,created_at timestamptz DEFAULT now());
ALTER TABLE projects ADD COLUMN IF NOT EXISTS execution_mode text NOT NULL DEFAULT 'docker';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS runtime_uid integer;
CREATE SEQUENCE IF NOT EXISTS project_runtime_uid_seq START WITH 20000 INCREMENT BY 1 MINVALUE 20000 MAXVALUE 89999;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='projects_execution_mode_check') THEN ALTER TABLE projects DROP CONSTRAINT projects_execution_mode_check; END IF; ALTER TABLE projects ADD CONSTRAINT projects_execution_mode_check CHECK (execution_mode IN ('docker','static','shared_php')); END $$;
CREATE UNIQUE INDEX IF NOT EXISTS projects_runtime_uid_unique ON projects(runtime_uid) WHERE runtime_uid IS NOT NULL;
CREATE TABLE IF NOT EXISTS project_members(project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,permissions jsonb NOT NULL DEFAULT '{}'::jsonb,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(project_id,user_id));
CREATE INDEX IF NOT EXISTS project_members_user_id_idx ON project_members(user_id);
CREATE TABLE IF NOT EXISTS databases(id uuid PRIMARY KEY,project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,db_name text UNIQUE NOT NULL,db_user text UNIQUE NOT NULL,encrypted_password text NOT NULL,created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS domains(id uuid PRIMARY KEY,project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,hostname text UNIQUE NOT NULL,verified boolean DEFAULT false);
CREATE TABLE IF NOT EXISTS audit_logs(id uuid PRIMARY KEY,user_id uuid REFERENCES users(id),action text NOT NULL,created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS support_conversations(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS support_conversations_one_open_per_user ON support_conversations(user_id) WHERE status='open';
CREATE INDEX IF NOT EXISTS support_conversations_status_updated_idx ON support_conversations(status,updated_at);
CREATE TABLE IF NOT EXISTS support_messages(id uuid PRIMARY KEY,conversation_id uuid NOT NULL REFERENCES support_conversations(id) ON DELETE CASCADE,sender text NOT NULL CHECK(sender IN ('user','admin')),body text NOT NULL CHECK(length(body)<=2000),telegram_notified_at timestamptz NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS support_messages_conversation_created_idx ON support_messages(conversation_id,created_at);
CREATE INDEX IF NOT EXISTS support_messages_pending_telegram_idx ON support_messages(created_at) WHERE sender='user' AND telegram_notified_at IS NULL;
CREATE TABLE IF NOT EXISTS messenger_conversations(id uuid PRIMARY KEY,kind text NOT NULL CHECK(kind IN ('direct','group')),title text NULL,created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,direct_key text UNIQUE NULL,last_message_at timestamptz NULL,created_at timestamptz NOT NULL DEFAULT now(),CHECK((kind='direct' AND direct_key IS NOT NULL AND title IS NULL) OR (kind='group' AND direct_key IS NULL AND title IS NOT NULL)));
CREATE INDEX IF NOT EXISTS messenger_conversations_last_message_idx ON messenger_conversations(last_message_at DESC NULLS LAST);
CREATE TABLE IF NOT EXISTS messenger_participants(conversation_id uuid NOT NULL REFERENCES messenger_conversations(id) ON DELETE CASCADE,user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,role text NOT NULL DEFAULT 'member' CHECK(role IN ('owner','member')),joined_at timestamptz NOT NULL DEFAULT now(),last_read_at timestamptz NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(conversation_id,user_id));
CREATE INDEX IF NOT EXISTS messenger_participants_user_idx ON messenger_participants(user_id,conversation_id);
CREATE TABLE IF NOT EXISTS messenger_messages(id uuid PRIMARY KEY,conversation_id uuid NOT NULL REFERENCES messenger_conversations(id) ON DELETE CASCADE,sender_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,body text NOT NULL CHECK(length(body)<=4000),created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS messenger_messages_conversation_created_idx ON messenger_messages(conversation_id,created_at);
CREATE TABLE IF NOT EXISTS messenger_attachments(id uuid PRIMARY KEY,message_id uuid NOT NULL REFERENCES messenger_messages(id) ON DELETE CASCADE,filename text NOT NULL,media_type text NOT NULL,size_bytes integer NOT NULL,data bytea NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS messenger_attachments_message_idx ON messenger_attachments(message_id);
CREATE TABLE IF NOT EXISTS messenger_push_subscriptions(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,endpoint text NOT NULL UNIQUE,p256dh text NOT NULL,auth_key text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS messenger_push_user_idx ON messenger_push_subscriptions(user_id);
CREATE TABLE IF NOT EXISTS messenger_calls(id uuid PRIMARY KEY,conversation_id uuid NOT NULL REFERENCES messenger_conversations(id) ON DELETE CASCADE,caller_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,callee_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,status text NOT NULL CHECK(status IN ('ringing','active','ended','rejected')),created_at timestamptz NOT NULL DEFAULT now(),ended_at timestamptz NULL);
CREATE INDEX IF NOT EXISTS messenger_calls_participants_idx ON messenger_calls(caller_id,callee_id,status,created_at DESC);
CREATE TABLE IF NOT EXISTS messenger_call_events(id bigserial PRIMARY KEY,call_id uuid NOT NULL REFERENCES messenger_calls(id) ON DELETE CASCADE,sender_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,event_type text NOT NULL CHECK(event_type IN ('offer','answer','ice','accept','reject','end')),payload jsonb NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS messenger_call_events_call_idx ON messenger_call_events(call_id,id);
CREATE TABLE IF NOT EXISTS sessions(id text PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires_at timestamptz NOT NULL);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS public_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS created_at timestamptz;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS mfa_verified boolean NOT NULL DEFAULT false;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS auth_method text NOT NULL DEFAULT 'local';
CREATE TABLE IF NOT EXISTS admin_totp(
 user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 encrypted_key text NOT NULL,
 last_used_step bigint
);
CREATE UNIQUE INDEX IF NOT EXISTS sessions_public_id_idx ON sessions(public_id);
CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);
CREATE TABLE IF NOT EXISTS password_reset_tokens(
 user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 token_hash text NOT NULL UNIQUE,
 issued_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS security_events(id text PRIMARY KEY,source text NOT NULL CHECK(source IN ('host','skarbnik')),created_at timestamptz NOT NULL,delivered_at timestamptz NULL);
CREATE INDEX IF NOT EXISTS security_events_pending ON security_events(created_at) WHERE delivered_at IS NULL;
CREATE TABLE IF NOT EXISTS bot_action_keys(idempotency_key text PRIMARY KEY,action text NOT NULL,result jsonb NULL,completed boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS platform_settings(key text PRIMARY KEY,value text NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
`);}
export async function audit(uid:string,action:string){await db.insert(schema.audit_logs).values({id:randomUUID(),user_id:uid,action});}
export function encrypt(s:string){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',Buffer.from(config.ENCRYPTION_KEY,'hex'),iv);return Buffer.concat([iv,c.update(s),c.final(),c.getAuthTag()]).toString('base64');}
export function decrypt(s:string){const b=Buffer.from(s,'base64'),c=createDecipheriv('aes-256-gcm',Buffer.from(config.ENCRYPTION_KEY,'hex'),b.subarray(0,12));c.setAuthTag(b.subarray(-16));return Buffer.concat([c.update(b.subarray(12,-16)),c.final()]).toString();}
