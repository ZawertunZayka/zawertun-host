import {sql,maria} from './db.js';
import {docker} from './dockerClient.js';
import {storage} from './storage.js';
import {createHealthMonitor} from './healthMonitor.js';
import {checkRustStaticService,readStaticDeliveryMode} from './staticTransport.js';

export const healthSnapshot=createHealthMonitor({
 postgres:async()=>sql`select 1`,
 mariadb:()=>maria.query('SELECT 1'),
 docker:()=>docker.ping(),
 storage:()=>storage({op:'health'}),
 ...(readStaticDeliveryMode(process.env)==='rust'?{staticReader:()=>checkRustStaticService()}:{}),
});
