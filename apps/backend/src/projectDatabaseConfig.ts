export function projectDatabaseConfig(source:string,database:string,user:string,password:string):string{
 const values={dsn:`mysql:host=database;dbname=${database};charset=utf8mb4`,db_user:user,db_password:password};
 let result=source;
 for(const [key,value] of Object.entries(values)){
  const pattern=new RegExp(`(['"]${key}['"]\\s*=>\\s*)(['"])(.*?)\\2`);
  if(!pattern.test(result))throw new Error(`Missing ${key} in PHP database configuration`);
  result=result.replace(pattern,(_match,prefix,quote)=>`${prefix}${quote}${value.replaceAll('\\','\\\\').replaceAll(quote,`\\${quote}`)}${quote}`);
 }
 return result;
}
