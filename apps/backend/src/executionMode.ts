export type ExecutionMode='docker'|'static'|'shared_php';

function invalid(message:string):Error&{statusCode:number}{return Object.assign(new Error(message),{statusCode:400});}

export function normalizeExecutionMode(runtime:'static'|'php',input?:unknown):Exclude<ExecutionMode,'shared_php'>{
 const mode=input===undefined||input===null||input===''?(runtime==='php'?'docker':'static'):input;
 if(mode!=='docker'&&mode!=='static')throw invalid('Invalid or unavailable execution mode');
 if(mode==='static'&&runtime!=='static')throw invalid('Static hosting requires Static runtime');
 return mode;
}

export function supportsProjectDatabase(project:{runtime:string;execution_mode?:string}):boolean{
 const mode=project.execution_mode??'docker';
 return mode==='docker'||(mode==='shared_php'&&project.runtime==='php');
}
