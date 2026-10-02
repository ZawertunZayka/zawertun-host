type StoredAction={action:string;complete:boolean;result?:unknown};
type ActionStore={get:(key:string)=>Promise<StoredAction|undefined>;begin:(key:string,action:string)=>Promise<void>;complete:(key:string,result:unknown)=>Promise<void>};
export function createIdempotentActionRunner(store:ActionStore){
 let queue:Promise<unknown>=Promise.resolve();
 return {run<T>(key:string,action:string,execute:()=>Promise<T>,isComplete:(result:T)=>boolean=()=>true):Promise<T>{
  const result=queue.then(async()=>{
   const existing=await store.get(key);
   if(existing&&existing.action!==action)throw new Error('Idempotency key belongs to a different action');
   if(existing?.complete)return existing.result as T;
   if(!existing)await store.begin(key,action);
   const value=await execute();
   if(isComplete(value))await store.complete(key,value);
   return value;
  });
  queue=result.then(()=>undefined,()=>undefined);return result;
 }};
}
