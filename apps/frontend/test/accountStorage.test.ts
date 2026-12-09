import {test} from 'node:test';
import assert from 'node:assert/strict';
import {accountStorage,sharedProjectAdmission} from '../src/accountStorage.js';
const mib=1048576;
test('shared disk admits unequal usage without reserving equal project partitions',()=>{
 const disk=accountStorage({scope:'account',used:1034*mib,total:1200*mib,available:166*mib,files_available:200});
 assert.equal(sharedProjectAdmission(disk,2,5),true);
 assert.equal(sharedProjectAdmission(disk,4,5),true);
 assert.equal(sharedProjectAdmission(disk,5,5),false);
});
test('shared creation requires fresh valid space and free inode information',()=>{
 assert.equal(sharedProjectAdmission(null,0,5),false);
 assert.equal(sharedProjectAdmission({scope:'account',used:1200*mib,total:1200*mib,available:0,files_available:200},1,5),false);
 assert.equal(sharedProjectAdmission({scope:'account',used:0,total:1200*mib,available:1200*mib,files_available:1},1,5),false);
 for(const value of [null,{}, {scope:'project',used:0,total:1200*mib,available:1200*mib,files_available:200},{scope:'account',used:NaN,total:1200*mib,available:1200*mib,files_available:200}])assert.throws(()=>accountStorage(value));
});
test('first project accepts only an explicit empty unallocated pool without inode data',()=>{
 const fresh={scope:'account',allocated:false,used:0,total:1200*mib,available:1200*mib,files_available:null};
 const disk=accountStorage(fresh);
 assert.equal(sharedProjectAdmission(disk,0,5),true);
 assert.equal(sharedProjectAdmission(disk,5,5),false);
 for(const invalid of [{...fresh,allocated:undefined},{...fresh,allocated:true},{...fresh,used:1},{...fresh,available:100*mib},{...fresh,files_available:200}])assert.throws(()=>accountStorage(invalid));
});
