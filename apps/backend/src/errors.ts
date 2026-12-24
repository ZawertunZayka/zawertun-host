import type {FastifyInstance} from 'fastify';

const publicServiceErrors=new Set(['WORDPRESS_INSTALL_FAILED','UPLOAD_BUSY','REPORT_CAPACITY_REACHED','Storage is busy','PASSWORD_BUSY','SFTP_CONFIGURATION_UNCERTAIN','SFTP_CONFIGURATION_PERSISTENCE_UNCERTAIN','SFTP_POLICY_UNAVAILABLE','SFTP_POLICY_DRIFT','SFTP_RUNTIME_UNCONFIRMED']);

export function registerErrorHandler(app:FastifyInstance){
 app.setErrorHandler((error:any,_req,reply)=>{
  const code=error.code??error.cause?.code;
  const status=error.name==='ZodError'?400:code==='23505'?409:error.statusCode??500;
  if(status>=500)app.log.error({code:error.code,name:error.name},'Request failed');
  const message=status>=500?(publicServiceErrors.has(error.message)?error.message:'Operation failed; check platform health'):
   code==='23505'?'Name already in use':error.name==='ZodError'?'Invalid input':error.message;
  reply.code(status).send({error:message});
 });
}
