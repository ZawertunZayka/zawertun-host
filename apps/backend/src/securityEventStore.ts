import {db,maria} from './db.js';
import {security_events} from './schema.js';
import {buildLoginEvent,LoginEventSource} from './securityEvents.js';
import {config} from './config.js';
import {importSkarbnikRows} from './skarbnikEventImport.js';

export async function recordFailedLogin(source:LoginEventSource,at=new Date()){
 const event=buildLoginEvent(source,at);
 await db.insert(security_events).values({id:event.id,source:event.source,created_at:event.createdAt});
}

export async function ensureSkarbnikEventTable(){
 if(!config.SKARBNIK_DB_NAME)return false;
 const schema=config.SKARBNIK_DB_NAME;
 await maria.query('CREATE TABLE IF NOT EXISTS ??.?? (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, created_at DATETIME(6) NOT NULL)',[schema,'zh_security_events']);
 return true;
}

export async function importSkarbnikSecurityEvents(){
 if(!config.SKARBNIK_DB_NAME)return 0;
 const schema=config.SKARBNIK_DB_NAME;
 const [rows]=await maria.query('SELECT id,created_at FROM ??.?? ORDER BY id ASC LIMIT 100',[schema,'zh_security_events']);
 return importSkarbnikRows(rows as Array<{id:number|string;created_at:Date|string}>,async event=>{
  await db.insert(security_events).values({id:event.id,source:event.source,created_at:event.createdAt}).onConflictDoNothing();
 },async ids=>{
  await maria.query('DELETE FROM ??.?? WHERE id IN (?)',[schema,'zh_security_events',ids]);
 });
}
