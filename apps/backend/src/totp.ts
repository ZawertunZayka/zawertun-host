import {createHmac,timingSafeEqual} from 'node:crypto';

const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(bytes:Buffer):string{
 let bits=0,value=0,result='';
 for(const byte of bytes){
  value=(value<<8)|byte;
  bits+=8;
  while(bits>=5){result+=alphabet[(value>>>(bits-5))&31];bits-=5;}
 }
 if(bits)result+=alphabet[(value<<(5-bits))&31];
 return result;
}

export function codeForStep(key:Buffer,step:number):string{
 const counter=Buffer.alloc(8);
 counter.writeBigUInt64BE(BigInt(step));
 const digest=createHmac('sha1',key).update(counter).digest();
 const offset=digest[digest.length-1]&15;
 const number=(digest.readUInt32BE(offset)&0x7fffffff)%1000000;
 return String(number).padStart(6,'0');
}

export function matchingStep(key:Buffer,code:string,now=Date.now()):number|null{
 if(!/^\d{6}$/.test(code))return null;
 const supplied=Buffer.from(code);
 const current=Math.floor(now/30000);
 for(const step of [current,current-1,current+1]){
  if(step>=0&&timingSafeEqual(supplied,Buffer.from(codeForStep(key,step))))return step;
 }
 return null;
}
