import {randomUUID} from 'node:crypto';

export type LoginEventSource='host'|'skarbnik';
export function buildLoginEvent(source:LoginEventSource,at=new Date()){
 if(source!=='host'&&source!=='skarbnik')throw new Error('Invalid security event source');
 return {id:`${source}:${randomUUID()}`,source,createdAt:at};
}
