import {createHash} from 'node:crypto';
export const hashToken=(s:string)=>createHash('sha256').update(s).digest('hex');
export const fail=(statusCode:number,message:string)=>Object.assign(new Error(message),{statusCode});

export const sessionCookie='__Host-zh';
export const sessionCookieOptions={path:'/',httpOnly:true,secure:true,sameSite:'strict'} as const;
