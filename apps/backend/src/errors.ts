import type {FastifyInstance} from 'fastify';

export function registerErrorHandler(app:FastifyInstance){
 app.setErrorHandler((error:any,_req,reply)=>{
  const code=error.code??error.cause?.code;
  const status=error.name==='ZodError'?400:code==='23505'?409:error.statusCode??500;
  if(status>=500)app.log.error({code:error.code,name:error.name},'Request failed');
  const message=status>=500?'Operation failed; check platform health':
   code==='23505'?'Name already in use':error.name==='ZodError'?'Invalid input':error.message;
  reply.code(status).send({error:message});
 });
}
