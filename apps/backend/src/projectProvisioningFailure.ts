/** A timeout/failed acknowledgement is not proof that provisioning rolled back. */
export type ProvisioningPhase={runtimeConfirmed:boolean;finalizationAttempted:boolean};
type FailureActions={rollback:()=>Promise<unknown>;reconcileProxy:()=>Promise<unknown>;cleanupPending:()=>void;proxyPending:()=>void;preserved:()=>void};
export async function reconcileProvisioningFailure(phase:ProvisioningPhase,error:unknown,actions:FailureActions){
 const code=error&&typeof error==='object'&&'code' in error?String(error.code):'';
 const preserve=phase.runtimeConfirmed||phase.finalizationAttempted||/^(?:RUNTIME|SFTP)_CONFIGURATION_/.test(code)||code==='PROJECT_PROVISIONING_PERSISTENCE_UNCERTAIN';
 if(preserve)actions.preserved();
 else {try{await actions.rollback();}catch{actions.cleanupPending();}}
 try{await actions.reconcileProxy();}catch{actions.proxyPending();}
 return {preserved:preserve};
}
