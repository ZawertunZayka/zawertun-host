// Shared by registration, Caddy generation and the private PHP reader.
const reserved=new Set(['www','db','admin','api','dashboard','mail','host','sftp','pgadmin']);
export function projectLabel(value:string){
 return /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(value)&&!reserved.has(value);
}
