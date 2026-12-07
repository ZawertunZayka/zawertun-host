/** Operator configuration only; never choose a storage mode from request data. */
export type StorageMode='project'|'account';
export function readStorageMode(value=process.env.STORAGE_MODE):StorageMode{
 if(value===undefined||value==='project')return 'project';
 if(value==='account')return 'account';
 throw new Error('Invalid storage mode');
}
