export function postgresAdminRoleSql(action:'create'|'alter',password:string):string{
 if(!['create','alter'].includes(action)||! /^[a-f0-9]{64}$/.test(password))throw new Error('Invalid PostgreSQL admin password format');
 const verb=action==='create'?'CREATE':'ALTER';
 return `${verb} ROLE zh_pgadmin WITH LOGIN PASSWORD '${password}'`;
}
