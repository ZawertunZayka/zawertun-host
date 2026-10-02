export async function enforceTerminalProjectAccess(socket:{close:(code:number)=>void},check:()=>Promise<unknown>):Promise<boolean>{
 try{await check();return true;}catch{socket.close(1008);return false;}
}
