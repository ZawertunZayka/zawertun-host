import type {FastifyInstance} from 'fastify';

/** Limit memory retained by JSON/base64 uploads before parsing request bodies. */
export function registerRequestBudgets(app:FastifyInstance){
 const active=new Set<string>();
 app.addHook('onRequest',async(req,reply)=>{
  const fileRead=req.method==='GET'&&req.routeOptions.url==='/api/projects/:id/files'&&(req.query as any)?.read==='1';
  if(!fileRead&&(!['POST','PUT','PATCH'].includes(req.method)||req.routeOptions.bodyLimit<1024*1024))return;
  if(active.size>=1){
   reply.header('Retry-After','2');
   throw Object.assign(new Error('UPLOAD_BUSY'),{statusCode:503});
  }
  active.add(req.id);
  const release=()=>active.delete(req.id);
  reply.raw.once('close',release);
 });
 app.addHook('onResponse',async(req)=>{active.delete(req.id);});
}
