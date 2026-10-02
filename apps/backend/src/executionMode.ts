export type ExecutionMode='docker'|'static'|'shared_php';

function invalid(message:string):Error&{statusCode:number}{return Object.assign(new Error(message),{statusCode:400});}

export function normalizeExecutionMode(runtime:'static'|'php',input?:unknown):ExecutionMode{
 const mode=input===undefined||input===null||input===''?(runtime==='php'?'shared_php':'static'):input;
 if(mode!=='docker'&&mode!=='static'&&mode!=='shared_php')throw invalid('Invalid execution mode');
 if(mode==='static'&&runtime!=='static')throw invalid('Static hosting requires Static runtime');
 if(mode==='shared_php'&&runtime!=='php')throw invalid('Shared PHP hosting requires PHP runtime');
 return mode;
}

export function supportsProjectDatabase(project:{runtime:string;execution_mode?:string}):boolean{
 const mode=project.execution_mode??'docker';
 return mode==='docker'||(mode==='shared_php'&&project.runtime==='php');
}
