// Retire registrations installed by the removed messenger. New panels do not
// register this worker. Keep this URL available until older browsers update.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 try{
  const subscription=await self.registration.pushManager?.getSubscription();
  if(subscription)await subscription.unsubscribe();
 }finally{
  await self.registration.unregister();
 }
})()));
