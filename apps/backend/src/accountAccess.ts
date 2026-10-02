export type AccountAccessState={disabled:boolean;banned:boolean;bannedUntil:Date|null};

export function isUserBlocked(account:AccountAccessState,now=new Date()):boolean{
 if(account.disabled)return true;
 if(!account.banned)return false;
 return account.bannedUntil===null||account.bannedUntil.getTime()>now.getTime();
}
