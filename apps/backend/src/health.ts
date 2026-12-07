import {sql,maria} from './db.js';
import {docker} from './dockerClient.js';
import {storage} from './storage.js';
import {readStorageMode} from './storageMode.js';
import {createHealthMonitor} from './healthMonitor.js';
import {checkRustStaticService,readStaticDeliveryMode} from './staticTransport.js';

export const healthSnapshot=createHealthMonitor({
 postgres:async()=>sql`select 1`,
 mariadb:()=>maria.query('SELECT 1'),
 docker:()=>docker.ping(),
 storage:async()=>{const result=await storage({op:'health'});if(readStorageMode()==='account'&&result.storage_mode!=='account')throw new Error('Storage mode mismatch');return result;},
 ...(readStaticDeliveryMode(process.env)==='rust'?{staticReader:()=>checkRustStaticService()}:{}),
});
