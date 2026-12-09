export type AccountStorage={scope:'account';used:number;total:number;available:number}&({allocated:false;files_available:null}|{allocated?:true;files_available:number});

// Fail closed when the broker's fresh account summary is missing or malformed.
export function accountStorage(value:unknown):AccountStorage{
 const data=value as AccountStorage;
 if(!data||data.scope!=='account'||![data.used,data.total,data.available].every(n=>Number.isSafeInteger(n)&&n>=0)||data.total===0||data.used>data.total||data.available>data.total)throw new Error('Nie udało się sprawdzić wspólnego dysku konta.');
 const fresh=data.allocated===false&&data.used===0&&data.available===data.total&&data.files_available===null;
 const mounted=(data.allocated===undefined||data.allocated===true)&&Number.isSafeInteger(data.files_available)&&data.files_available!==null&&data.files_available>=0;
 if(!fresh&&!mounted)throw new Error('Nie udało się sprawdzić wspólnego dysku konta.');
 return data;
}
export function sharedProjectAdmission(storage:AccountStorage|null,projectCount:number,maxProjects:number){
 // The root broker checks physical capacity when allocating a first account pool.
 return Boolean(storage&&projectCount<maxProjects&&storage.available>=65536&&(storage.allocated===false||storage.files_available>=2));
}
