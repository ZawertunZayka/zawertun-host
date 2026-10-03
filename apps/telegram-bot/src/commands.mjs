import {createHash,randomUUID} from 'node:crypto';

const commands=new Set(['start','help','status','users','user','ban','unban','role','inbox','reply','resolve']);
export function authorizeUpdate(update,ownerId){
 const privateId=String(ownerId??'');if(!/^\d+$/.test(privateId))return false;
 const message=update?.message;const callback=update?.callback_query;
 const from=message?.from??callback?.from;const chat=message?.chat??callback?.message?.chat;
 return Boolean(from&&chat&&chat.type==='private'&&String(from.id)===privateId&&String(chat.id)===privateId);
}
export function parseCommand(text){
 if(typeof text!=='string'||text.length>4000)return null;
 const match=text.trim().match(/^\/([a-z]+)(?:@[a-z0-9_]+)?(?:\s+([\s\S]*))?$/i);
 if(!match)return null;const name=match[1].toLowerCase();if(!commands.has(name))return null;
 const rawArgs=match[2]?.trim()??'';const args=rawArgs?rawArgs.split(/\s+/):[];
 if(name==='ban'&&args.length<2)return null;if(['user','unban'].includes(name)&&args.length!==1)return null;if(name==='role'&&args.length!==2)return null;
 if(['inbox','start','help','status'].includes(name)&&args.length)return null;
 if(name==='reply'){
  const reply=rawArgs.match(/^([0-9a-f-]{36})\s+([\s\S]+)$/i);if(!reply||!/^\w{8}-\w{4}-[1-8]\w{3}-[89ab]\w{3}-\w{12}$/i.test(reply[1])||!reply[2].trim()||reply[2].trim().length>2000)return null;
  return {name,args:[reply[1],reply[2].trim()]};
 }
 if(['resolve'].includes(name)&&(args.length!==1||!/^\w{8}-\w{4}-[1-8]\w{3}-[89ab]\w{3}-\w{12}$/i.test(args[0])))return null;
 if(!['ban','users','user','unban','role','inbox','reply','resolve','start','help','status'].includes(name))return null;
 return {name,args};
}
export function parseBanDuration(value,now=new Date()){
 if(value==='permanent')return {until:null,label:'na stałe'};
 const match=value.match(/^(\d{1,4})(m|h|d)$/);if(!match)throw new Error('Nieprawidłowy czas blokady. Użyj np. 30m, 12h, 7d albo permanent.');
 const amount=Number(match[1]);const multiplier={m:60000,h:3600000,d:86400000}[match[2]];const milliseconds=amount*multiplier;
 if(!Number.isSafeInteger(milliseconds)||amount<1||milliseconds>365*86400000)throw new Error('Czas blokady musi wynosić od 1 minuty do 365 dni.');
 return {until:new Date(now.getTime()+milliseconds).toISOString(),label:value};
}
const stableKey=(updateId,action)=>{const hex=createHash('sha256').update(`${updateId}:${action}`).digest('hex').slice(0,32);return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;};
const escapeText=(x)=>String(x).replace(/[<>]/g,'');

export function createBotHandler({ownerId,api,telegram,now=()=>new Date()}){
 const pending=new Map();
 async function send(chatId,text,options){await telegram.sendMessage(chatId,text,options);}
 async function findUser(username){
  if(!/^[a-zA-Z0-9_]{3,24}$/.test(username))throw new Error('Podaj poprawną nazwę użytkownika.');
  const result=await api.request('POST','/users/search',{query:username});
  const matches=(result.users??[]).filter(u=>u.username.toLowerCase()===username.toLowerCase());
  if(matches.length!==1)throw new Error('Nie znaleziono jednoznacznego użytkownika.');return matches[0];
 }
 async function confirm(chatId,updateId,action,text,button){
  const callbackId=randomUUID();pending.set(callbackId,{...action,chatId:String(chatId),ownerId:String(ownerId),expiresAt:now().getTime()+120000});
  await send(chatId,text,{reply_markup:{inline_keyboard:[[{text:button,callback_data:`confirm:${callbackId}`},{text:'Anuluj',callback_data:`cancel:${callbackId}`}]]}});
 }
 async function handleCallback(update){
  const query=update.callback_query;const [kind,id]=String(query.data??'').split(':');const action=pending.get(id);
  if(!action||action.expiresAt<now().getTime()||action.ownerId!==String(query.from.id)||action.chatId!==String(query.message.chat.id)){await telegram.answerCallbackQuery(query.id,'Potwierdzenie wygasło lub jest nieprawidłowe.');return;}
  pending.delete(id);await telegram.answerCallbackQuery(query.id,kind==='cancel'?'Anulowano.':'Wykonuję…');
  if(kind==='cancel'){await send(action.chatId,'Operacja anulowana.');return;}
  if(kind!=='confirm')return;
  try{await api.request(action.method,action.path,action.body);await send(action.chatId,action.success);}
  catch{await send(action.chatId,'Nie udało się wykonać operacji. Sprawdź stan konta i spróbuj ponownie.');}
 }
 async function handleMessage(update){
  const message=update.message;const parsed=parseCommand(message.text);if(!parsed){await send(message.chat.id,'Nie rozpoznaję polecenia. Użyj /help.');return;}
  const {name,args}=parsed;
  try{
   if(name==='start'||name==='help'){await send(message.chat.id,'Zawertun Host — panel administracyjny\n/status — stan platformy\n/users [fraza] — lista użytkowników\n/user <login> — szczegóły użytkownika\n/ban <login> <czas|permanent> [powód] — blokada\n/unban <login> — odblokowanie\n/role <login> admin|user — zmiana roli\n/inbox — otwarte zgłoszenia pomocy\n/reply <ID> <wiadomość> — odpowiedź użytkownikowi\n/resolve <ID> — zamknięcie zgłoszenia');return;}
   if(name==='status'){const s=await api.request('GET','/status');await send(message.chat.id,`Platforma: ${s.users} użytkowników, ${s.projects} projektów; działa ${s.running}, zatrzymane ${s.stopped}.`);return;}
   if(name==='users'){
    const result=await api.request('POST','/users/search',{query:args.join('')||undefined});
    if(!result.users?.length){await send(message.chat.id,'Nie znaleziono użytkowników.');return;}
    const text=result.users.slice(0,30).map(u=>`${u.username} · ${u.role}${u.disabled?' · wyłączone':''}${u.banned?' · zablokowane':''} · ${u.projects.length} projektów`).join('\n');await send(message.chat.id,text);return;
   }
   if(name==='user'){
    const u=await findUser(args[0]);const state=u.disabled?'wyłączone':u.banned?`zablokowane${u.bannedUntil?` do ${new Date(u.bannedUntil).toLocaleString('pl-PL')}`:''}`:'aktywne';
    const list=u.projects.length?u.projects.map(p=>`${p.slug}.zawertun.com · ${p.runtime} · ${p.status}`).join('\n'):'brak projektów';await send(message.chat.id,`${u.username} · ${u.role} · konto ${state}\n${list}`);return;
   }
   if(name==='ban'){
    const [username,duration,...reasonParts]=args;const durationInfo=parseBanDuration(duration,now());const user=await findUser(username);const reason=reasonParts.join(' ').slice(0,256)||undefined;
    const target=durationInfo.until?`do ${new Date(durationInfo.until).toLocaleString('pl-PL')}`:'na stałe';
    await confirm(message.chat.id,update.update_id,{method:'POST',path:`/users/${user.id}/ban`,body:{until:durationInfo.until,reason,idempotencyKey:stableKey(update.update_id,`ban:${user.id}:${durationInfo.until??'permanent'}`)},success:`Użytkownik ${user.username} zablokowany. Jego projekty i SFTP zatrzymano.`},`Zablokować ${user.username} ${target}? Projekty i SFTP zostaną zatrzymane.`, 'Potwierdź blokadę');return;
   }
   if(name==='unban'){
    const user=await findUser(args[0]);await api.request('POST',`/users/${user.id}/unban`,{idempotencyKey:stableKey(update.update_id,`unban:${user.id}`)});await send(message.chat.id,`Odblokowano ${user.username}. Zatrzymane projekty nie uruchomią się automatycznie.`);return;
   }
   if(name==='role'){
    const [username,role]=args;if(!['admin','user'].includes(role))throw new Error('Rola musi mieć wartość admin albo user.');const user=await findUser(username);
    await confirm(message.chat.id,update.update_id,{method:'POST',path:`/users/${user.id}/role`,body:{role,idempotencyKey:stableKey(update.update_id,`role:${user.id}:${role}`)},success:`Rola ${user.username} została zmieniona na ${role}.`},`Zmienić rolę ${user.username} na ${role}?`,'Potwierdź zmianę roli');return;
   }
   if(name==='inbox'){
    const result=await api.request('GET','/support/inbox?limit=30');
    if(!result.threads?.length){await send(message.chat.id,'Brak otwartych zgłoszeń.');return;}
    for(const t of result.threads)await send(message.chat.id,`Zgłoszenie ${t.username}\nID: ${t.conversationId}\n${String(t.lastMessage).slice(0,1200)}\nOdpowiedź: /reply ${t.conversationId} <wiadomość>`);
    return;
   }
   if(name==='reply'){
    const [conversationId,text]=args;const result=await api.request('POST',`/support/${conversationId}/reply`,{message:text});
    await send(message.chat.id,`Odpowiedź wysłana użytkownikowi ${result.username}.`);return;
   }
   if(name==='resolve'){
    const result=await api.request('POST',`/support/${args[0]}/resolve`,{});
    await send(message.chat.id,`Zgłoszenie ${result.username} zostało zamknięte.`);return;
   }
  }catch(error){await send(message.chat.id,error instanceof Error?escapeText(error.message):'Nie udało się wykonać operacji.');}
 }
 return async function handle(update){
  if(!authorizeUpdate(update,ownerId))return;
  if(update.callback_query)return handleCallback(update);
  if(update.message)return handleMessage(update);
 };
}
