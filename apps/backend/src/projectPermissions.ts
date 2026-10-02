export const PROJECT_PERMISSION_KEYS=['files','project_control','terminal','logs','databases','sftp'] as const;
export type ProjectPermission=typeof PROJECT_PERMISSION_KEYS[number];
export type ProjectPermissions=Record<ProjectPermission,boolean>;

const allPermissions=():ProjectPermissions=>({files:true,project_control:true,terminal:true,logs:true,databases:true,sftp:true});

export function normalizeProjectPermissions(input:unknown):ProjectPermissions{
 if(input===null||typeof input!=='object'||Array.isArray(input))throw new TypeError('Invalid permission object');
 const prototype=Object.getPrototypeOf(input);
 if(prototype!==Object.prototype&&prototype!==null)throw new TypeError('Invalid permission object');
 const value=input as Record<string,unknown>;
 for(const [key,permission] of Object.entries(value)){
  if(!(PROJECT_PERMISSION_KEYS as readonly string[]).includes(key))throw new TypeError(`Unknown permission: ${key}`);
  if(typeof permission!=='boolean')throw new TypeError(`Permission ${key} must be boolean`);
 }
 return Object.fromEntries(PROJECT_PERMISSION_KEYS.map(key=>[key,value[key]??false])) as ProjectPermissions;
}

export function effectiveProjectPermissions(input:unknown,identity:{owner?:boolean;admin?:boolean}={}):ProjectPermissions{
 return identity.owner||identity.admin?allPermissions():normalizeProjectPermissions(input);
}

export function hasProjectPermission(input:unknown,permission:ProjectPermission):boolean{
 try{return normalizeProjectPermissions(input)[permission];}catch{return false;}
}
