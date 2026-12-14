import type {runtimeActivityClient} from './runtimeActivity.js';

export type TerminalRuntime=ReturnType<typeof runtimeActivityClient>;
type Binding={id:string;user_id:string;runtime:string;execution_mode:string;container_id:string|null};
type Actor={id:string;role:string};

export function terminalBindingCurrent(actor:Actor,current:Actor|null,initial:Binding,project:Binding){
 return current!==null&&actor.id===current.id&&actor.role===current.role&&
  initial.id===project.id&&initial.user_id===project.user_id&&
  initial.runtime===project.runtime&&initial.execution_mode===project.execution_mode&&
  initial.container_id===project.container_id;
}

// This adapter only receives an authorized, server-resolved target. The
// runtime owns the shell after attachment. Never complete it on socket close.
export function managedTerminal(acquire:TerminalRuntime,target:{project:string;owner:string},
 signal:AbortSignal,authorize:()=>Promise<unknown>,audit:()=>Promise<void>){
 let channel:Awaited<ReturnType<Awaited<ReturnType<TerminalRuntime>>['attachTerminal']>>|undefined;
 let started=false;
 return {
  async start(){
   if(started)throw Error('TERMINAL_ALREADY_STARTED');
   started=true;
   signal.throwIfAborted();
   const handle=await acquire({...target,kind:'terminal'});
   try{
    signal.throwIfAborted();
    await authorize();
    signal.throwIfAborted();
   }catch(error){
    // No attachment has been attempted, so there is no shell to drain.
    await handle.confirmFinished();
    throw error;
   }
   channel=await handle.attachTerminal(signal);
   return channel.io;
  },
  async resize(size:{w:number;h:number}){
   if(!channel)throw Error('TERMINAL_NOT_READY');
   await channel.resize(size);
  },
  audit,
 };
}
