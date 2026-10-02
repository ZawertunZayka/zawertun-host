export type ProjectRuntime='static'|'php';
export type ProjectExecutionMode='docker'|'static';
export function defaultExecutionMode(runtime:ProjectRuntime):ProjectExecutionMode{
 return runtime==='static'?'static':'docker';
}
export function projectModeCapabilities(runtime:ProjectRuntime,mode:ProjectExecutionMode){
 const allowed=runtime==='static'||mode==='docker';
 const containerTools=mode==='docker';
 return {allowed,containerTools,files:true,website:true,database:containerTools};
}
