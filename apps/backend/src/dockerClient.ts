import Docker from 'dockerode';

// Every caller, including maintenance CLIs, crosses the same policy boundary.
export const docker=new Docker({socketPath:'/run/zawertun-runtime/runtime.sock'});
