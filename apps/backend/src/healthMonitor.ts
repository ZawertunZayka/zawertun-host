type Probe=()=>Promise<unknown>;

/** Slow dependencies must not hang health checks or fill their connection pools. */
export function createHealthMonitor(probes:Record<string,Probe>,{timeoutMs=2500,ttlMs=10000}={}){
 const pending=new Map<string,{result:Promise<boolean>;deadline:number}>();
 let cached:Promise<Record<string,string>>|undefined;
 let expires=0;
 async function check(name:string,probe:Probe){
  let entry=pending.get(name);
  if(!entry){
   const result=Promise.resolve().then(probe).then(()=>true,()=>false);
   entry={result,deadline:Date.now()+timeoutMs};
   pending.set(name,entry);
   void result.then(()=>{if(pending.get(name)===entry)pending.delete(name);});
  }
  const remaining=entry.deadline-Date.now();
  if(remaining<=0)return 'unavailable';
  const result=entry.result;
  const ok=await new Promise<boolean>(resolve=>{
   const timer=setTimeout(()=>resolve(false),remaining);
   void result.then(value=>{clearTimeout(timer);resolve(value);});
  });
  return ok?'ok':'unavailable';
 }
 return function snapshot(){
  if(!cached||Date.now()>=expires){
   expires=Date.now()+ttlMs;
   cached=Promise.all(Object.entries(probes).map(async([name,probe])=>[name,await check(name,probe)]))
    .then(entries=>({backend:'ok',...Object.fromEntries(entries),checkedAt:new Date().toISOString()}));
  }
  return cached;
 };
}
