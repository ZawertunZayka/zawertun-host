export async function api(path:string,method='GET',body?:unknown){
 const response=await fetch('/api'+path,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
 const result=await response.json();
 if(!response.ok)throw new Error(result.error||'Nie udało się wykonać operacji.');
 return result;
}
