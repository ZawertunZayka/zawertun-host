type SkarbnikRow={id:number|string;created_at:Date|string};
function utcDate(value:Date|string){
 if(value instanceof Date)return value;
 const normalized=value.includes('T')?value:value.replace(' ','T');
 return new Date(/[zZ]|[+-]\d\d:\d\d$/.test(normalized)?normalized:`${normalized}Z`);
}
export async function importSkarbnikRows(rows:SkarbnikRow[],insertEvent:(event:{id:string;source:'skarbnik';createdAt:Date})=>Promise<unknown>,deleteSourceRows:(ids:Array<number|string>)=>Promise<unknown>){
 const ordered=[...rows].sort((a,b)=>BigInt(a.id)<BigInt(b.id)?-1:BigInt(a.id)>BigInt(b.id)?1:0);
 const ids:Array<number|string>=[];
 for(const row of ordered){
  if(!/^\d+$/.test(String(row.id)))throw new Error('Invalid Skarbnik event row ID');
  const createdAt=utcDate(row.created_at);if(Number.isNaN(createdAt.getTime()))throw new Error('Invalid Skarbnik event timestamp');
  await insertEvent({id:`skarbnik:${row.id}`,source:'skarbnik',createdAt});ids.push(row.id);
 }
 if(ids.length)await deleteSourceRows(ids);
 return ids.length;
}
