import {createBotHandler} from './commands.mjs';
import {deliverSecurityEvents,deliverSupportMessages} from './notifications.mjs';

const token=process.env.TELEGRAM_BOT_TOKEN??'';
const ownerId=process.env.TELEGRAM_OWNER_ID??'';
const internalSecret=process.env.TELEGRAM_INTERNAL_API_SECRET??'';
const backendUrl=(process.env.BOT_API_URL??'http://backend:3000/internal/bot/v1').replace(/\/$/,'');
if(!token||!/^[0-9]{5,20}$/.test(ownerId)||!/^[a-f0-9]{64}$/i.test(internalSecret)){
 console.error('Telegram bot configuration is incomplete; set the token, numeric owner ID and 64-character internal secret.');
 process.exit(1);
}
const ownerChat=Number(ownerId);
if(!Number.isSafeInteger(ownerChat)){console.error('Telegram owner ID must be a safe integer.');process.exit(1);}
const telegramCall=async(method,body)=>{
 const response=await fetch(`https://api.telegram.org/bot${token}/${method}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(35000)});
 if(!response.ok)throw new Error(`Telegram ${method} returned ${response.status}`);
 const data=await response.json();if(!data.ok)throw new Error(`Telegram ${method} failed`);return data.result;
};
const api={request:async(method,path,body)=>{
 const response=await fetch(`${backendUrl}${path}`,{method,headers:{authorization:`Bearer ${internalSecret}`,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw new Error(`Host API returned ${response.status}`);return response.json();
}};
const telegram={
 sendMessage:(chatId,text,options)=>telegramCall('sendMessage',{chat_id:Number(chatId),text,...options}),
 answerCallbackQuery:(callbackQueryId,text)=>telegramCall('answerCallbackQuery',{callback_query_id:callbackQueryId,text})
};
const handleUpdate=createBotHandler({ownerId,api,telegram});
let offset=0,stopping=false,retryMs=1000;
process.on('SIGTERM',()=>{stopping=true;});process.on('SIGINT',()=>{stopping=true;});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
while(!stopping){
 try{
  const updates=await telegramCall('getUpdates',{offset,timeout:25,allowed_updates:['message','callback_query']});
  for(const update of updates){await handleUpdate(update);offset=update.update_id+1;}
  await deliverSecurityEvents({api,telegram,ownerChat});await deliverSupportMessages({api,telegram,ownerChat});retryMs=1000;
 }catch{
  console.error('Telegram bot polling or delivery failed; retrying with backoff.');
  await sleep(retryMs);retryMs=Math.min(30000,retryMs*2);
 }
}
