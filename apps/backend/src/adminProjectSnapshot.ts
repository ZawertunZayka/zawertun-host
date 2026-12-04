// Leave two of the storage broker's four workers free for normal traffic.
const concurrency=2;
let active=0;
const waiting:Array<()=>void>=[];

async function withPermit<T>(operation:()=>Promise<T>):Promise<T>{
 if(active>=concurrency)await new Promise<void>(resolve=>waiting.push(resolve));
 else active++;
 try{return await operation();}
 finally{
  const next=waiting.shift();
  if(next)next();
  else active--;
 }
}

/** Preserve project ordering while sharing a process-wide broker budget across admin requests. */
export async function adminProjectSnapshots<T,R>(projects:readonly T[],snapshot:(project:T)=>Promise<R>):Promise<R[]>{
 const result=new Array<R>(projects.length);
 let next=0;
 async function worker(){
  while(next<projects.length){
   const index=next++;
   result[index]=await withPermit(()=>snapshot(projects[index]));
  }
 }
 await Promise.all(Array.from({length:Math.min(concurrency,projects.length)},()=>worker()));
 return result;
}
