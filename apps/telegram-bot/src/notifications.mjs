export async function deliverSecurityEvents({api,telegram,ownerChat}){
 const response=await api.request('GET','/security-events?limit=200');
 if(!Array.isArray(response.events))throw new Error('Invalid security event response');
 for(const event of response.events){
  if(!['host','skarbnik'].includes(event.source)||!Number.isInteger(event.attemptCount)||event.attemptCount<1||!Array.isArray(event.ids)||event.ids.length<1||event.ids.some(id=>typeof id!=='string'||id.length>80))throw new Error('Invalid security event batch');
  const date=new Date(event.windowStart);if(Number.isNaN(date.getTime()))throw new Error('Invalid security event time');
  const label=event.source==='skarbnik'?'Skarbnik':'Zawertun Host';
  await telegram.sendMessage(ownerChat,`Nieudane logowania — ${label}\nOkno: ${date.toLocaleString('pl-PL')}\nLiczba prób: ${event.attemptCount}`);
  await api.request('POST','/security-events/ack',{ids:event.ids});
 }
}

export async function deliverSupportMessages({api,telegram,ownerChat}){
 const response=await api.request('GET','/support/pending?limit=50');
 if(!Array.isArray(response.messages))throw new Error('Invalid support message response');
 const delivered=[];
 for(const item of response.messages){
  if(typeof item.conversationId!=='string'||typeof item.messageId!=='string'||typeof item.username!=='string'||typeof item.body!=='string'||item.body.length>2000)throw new Error('Invalid support message');
  const date=new Date(item.createdAt);if(Number.isNaN(date.getTime()))throw new Error('Invalid support message time');
  await telegram.sendMessage(ownerChat,`Nowa wiadomość pomocy · ${item.username}\n${date.toLocaleString('pl-PL')}\n\n${item.body}\n\nOdpowiedz: /reply ${item.conversationId} <wiadomość>`);
  delivered.push(item.messageId);
 }
 if(delivered.length)await api.request('POST','/support/ack',{ids:delivered});
 return delivered.length;
}
