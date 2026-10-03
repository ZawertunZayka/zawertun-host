export const MAX_AVATAR_BYTES=512*1024;

function invalid():Error&{statusCode:number}{return Object.assign(new Error('AVATAR_FORMAT_INVALID'),{statusCode:400});}

export function validateAvatarDataUrl(value:string):string{
 const match=/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
 if(!match)throw invalid();
 const [,format,payload]=match,bytes=Buffer.from(payload,'base64');
 if(bytes.length===0||bytes.length>MAX_AVATAR_BYTES||bytes.toString('base64')!==payload)throw invalid();
 const valid=format==='jpeg'
  ?bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff
  :format==='png'
   ?bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
   :bytes.length>=12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
 if(!valid)throw invalid();
 return value;
}
