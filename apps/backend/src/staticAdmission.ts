import type {StaticDeliveryMode} from './staticTransport.js';

// Wait before SQL so a suspended site cannot reuse an old authorization.
// Round robin across project IDs. One slot covers the complete response.
export function staticAdmission(mode:StaticDeliveryMode,waitMs=1000){
 const slots=mode==='rust'?32:3; // Leave room for broker maintenance.
 type Entry={grant:()=>void};
 const queues=new Map<string,Set<Entry>>();
 let waiting=0,running=0;
 function release(){
  const first=queues.entries().next().value;
  if(!first){running--;return;}
  const [id,queue]=first;
  const entry=queue.values().next().value!;
  queues.delete(id);
  queue.delete(entry);
  if(queue.size)queues.set(id,queue);
  waiting--;
  entry.grant();
 }
 async function enter(id:string){
  if(running<slots){running++;return true;}
  const queue=queues.get(id)??new Set<Entry>();
  if(waiting>=300-slots||queue.size>=64)return false;
  return new Promise<boolean>(resolve=>{
   const timer=setTimeout(()=>{
    queue.delete(entry);
    if(!queue.size)queues.delete(id);
    waiting--;
    resolve(false);
   },waitMs);
   const entry={grant(){clearTimeout(timer);resolve(true);}};
   queues.set(id,queue);
   queue.add(entry);
   waiting++;
  });
 }
 return async function run<T>(id:string,serve:()=>Promise<T>,busy:()=>T){
  if(!await enter(id))return busy();
  try{return await serve();}
  finally{release();}
 };
}
