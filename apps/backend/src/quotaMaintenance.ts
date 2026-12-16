/** Offline SQL only. Never log the input, PostgreSQL errors or connection values. */
import {createHash} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {join,resolve} from 'node:path';
import postgres from 'postgres';
import {verifyQuotaSource,executeQuotaMaintenance,prepareQuotaMaintenance} from './accountQuotaReconcile.js';

const maxPlanBytes=32*1024*1024;
const sha=/^[a-f0-9]{64}$/;
function refuse():never{throw new Error('Invalid maintenance request');}

async function readPlan(digest:string,database:string,prepare:boolean){
 const chunks:Buffer[]=[];
 let size=0;
 for await(const chunk of process.stdin){
  size+=chunk.length;
  if(size>maxPlanBytes)refuse();
  chunks.push(chunk);
 }
 const raw=Buffer.concat(chunks);
 if(createHash('sha256').update(raw).digest('hex')!==digest)refuse();
 const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);
 const plan=JSON.parse(text);
 // Compact JSON is part of the interchange format. Reject duplicate keys.
 if(JSON.stringify(plan)!==text||!plan||plan.format!==(prepare?'quota-inputs-v1':'quota-maintenance-v1')||plan.database!==database||
    Object.keys(plan).sort().join(',')!=='batch,database,existing,format,plans,sourceConfigSha256'||
    !Array.isArray(plan.plans)||!Array.isArray(plan.existing))refuse();
 return plan;
}

async function main(){
 const [action,digest,summary,...extra]=process.argv.slice(2);
 if(process.getuid?.()===0||process.stdin.isTTY||process.stdout.isTTY||extra.length||
    !['prepare','verify-source','apply','verify-apply','rollback','verify-rollback'].includes(action)||!sha.test(digest)||
    (['prepare','verify-source','apply'].includes(action)?summary!==undefined:!sha.test(summary)))refuse();
 const {PGHOST:host,PGDATABASE:database,PGUSER:username}=process.env;
 if(!host||resolve(host)!==host||!database||!username||!lstatSync(host).isDirectory())refuse();
 const path=join(host,'.s.PGSQL.5432');
 if(!lstatSync(path).isSocket())refuse();
 const plan=await readPlan(digest,database,action==='prepare');
 const sql=postgres({path,database,username,max:1,connect_timeout:5,onnotice:()=>{}});
 try{
  if(action==='prepare'){
   const snapshots=await prepareQuotaMaintenance(sql,plan.plans,plan.existing,plan.sourceConfigSha256,plan.batch);
   const output=JSON.stringify({...plan,format:'quota-maintenance-v1',...snapshots});
   if(Buffer.byteLength(output)>maxPlanBytes)refuse();
   process.stdout.write(output);
   return;
  }
  if(action==='verify-source'){
   // Recheck the approved preimage, including absence of both transaction markers.
   await verifyQuotaSource(sql,plan.plans,plan.existing,plan.sourceConfigSha256,plan.batch);
   process.stdout.write(createHash('sha256').update(['quota-source-v1',plan.batch,plan.sourceConfigSha256,digest].join('\n')).digest('hex'));
   return;
  }
  const result=await executeQuotaMaintenance(sql,plan.plans,plan.existing,plan.sourceConfigSha256,
   plan.batch,action as Parameters<typeof executeQuotaMaintenance>[5],summary);
  process.stdout.write(result);
 }finally{
  await sql.end({timeout:5});
 }
}

function failed(){
 process.stderr.write('Quota operation failed or outcome unknown. Keep writers stopped and verify the saved batch.\n');
 process.exitCode=1;
}
process.stdout.on('error',failed);
main().catch(failed);
