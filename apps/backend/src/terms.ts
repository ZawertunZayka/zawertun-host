export const CURRENT_TERMS_VERSION='2026-10-06';

export function acceptedCurrentTerms(accepted:unknown,version:unknown):boolean{
 return (accepted===true||accepted==='true')&&version===CURRENT_TERMS_VERSION;
}
