import argon2 from 'argon2';

/** Old hashes retain their encoded cost. Limit native jobs, not their strength. */
export function createPasswordBudget(maxPending=8){
 if(!Number.isInteger(maxPending)||maxPending<0)throw new Error('Invalid password queue capacity');
 let active=false;
 const waiting:Array<()=>void>=[];
 return function run<T>(work:()=>Promise<T>):Promise<T>{
  if(active&&waiting.length>=maxPending){
   return Promise.reject(Object.assign(new Error('PASSWORD_BUSY'),{statusCode:503}));
  }
  return new Promise<T>((resolve,reject)=>{
   const start=()=>{
    active=true;
    void Promise.resolve().then(work).then(resolve,reject).finally(()=>{
     const next=waiting.shift();
     if(next)next();else active=false;
    });
   };
   if(active)waiting.push(start);else start();
  });
 };
}

// Every API path shares this gate, including recovery and account linking.
const runPasswordJob=createPasswordBudget();

export function hashPassword(password:string){
 return runPasswordJob(()=>argon2.hash(password,{
  type:argon2.argon2id,memoryCost:19456,timeCost:2,parallelism:1,
 }));
}

export function verifyPassword(hash:string,password:string){
 return runPasswordJob(()=>argon2.verify(hash,password).catch(()=>false));
}
