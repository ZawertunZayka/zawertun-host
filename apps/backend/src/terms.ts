export const CURRENT_TERMS_VERSION='2026-12-01';

export function acceptedCurrentTerms(accepted:unknown,version:unknown):boolean{
 return (accepted===true||accepted==='true')&&version===CURRENT_TERMS_VERSION;
}
