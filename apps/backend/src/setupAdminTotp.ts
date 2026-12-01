import {randomBytes} from 'node:crypto';
import {z} from 'zod';
import {encrypt,migrate,sql} from './db.js';
import {base32} from './totp.js';

if(!process.stdout.isTTY)throw new Error('Interactive terminal required');
const username=z.string().regex(/^[A-Za-z0-9_]{3,24}$/).parse(process.argv[2]);
const key=randomBytes(20);
try{
 await migrate();
 const enrolled=await sql.begin(async tx=>{
  const [account]=await tx`select id from users where username=${username} and role='admin' for update`;
  if(!account)return false;
  await tx`insert into admin_totp(user_id,encrypted_key) values(${account.id},${encrypt(key.toString('hex'))})
   on conflict(user_id) do update set encrypted_key=excluded.encrypted_key,last_used_step=null`;
  await tx`delete from sessions where user_id=${account.id}`;
  return true;
 });
 if(!enrolled)throw new Error('Administrator account not found');
 console.log('Add this key to your authenticator. Choose time-based, SHA-1, 6 digits, 30 seconds.');
 console.log(base32(key));
 console.log('Previous sessions were revoked. Keep the key private.');
}finally{await sql.end();}
