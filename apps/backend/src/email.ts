import nodemailer from 'nodemailer';
import {config} from './config.js';

export function smtpConfigured():boolean{
 return Boolean(config.SMTP_HOST&&config.SMTP_FROM)&&Boolean(config.SMTP_USER)===Boolean(config.SMTP_PASSWORD);
}
export function verificationEmailConfigured():boolean{return Boolean(config.GMAIL_BRIDGE_URL&&config.GMAIL_BRIDGE_SECRET)||smtpConfigured();}

export async function sendVerificationEmail(to:string,username:string,token:string):Promise<void>{
 if(!verificationEmailConfigured())throw new Error('Email delivery is not configured');
 const url=new URL('/verify-email',config.PANEL_ORIGIN);
 url.searchParams.set('token',token);
 const safeName=username.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
 const link=url.toString();
 const text=`Cześć ${username},\n\nAby potwierdzić adres e-mail w Zawertun Host, otwórz link (ważny przez 24 godziny):\n${link}\n\nJeśli nie zakładałeś(-aś) konta, zignoruj tę wiadomość.`;
 const html=`<!doctype html><html lang="pl"><meta charset="utf-8"><title>Potwierdź e-mail</title><body style="margin:0;background:#f4f6f8;color:#202b37;font:16px Arial,sans-serif"><main style="max-width:560px;margin:32px auto;padding:28px;background:#fff;border:1px solid #dfe5eb;border-radius:8px"><p style="color:#16745c;font-weight:bold">ZAWERTUN HOST</p><h1 style="font-size:22px">Potwierdź adres e-mail</h1><p>Cześć ${safeName}, potwierdź swój adres, aby aktywować konto.</p><p><a href="${link}" style="display:inline-block;padding:12px 18px;background:#16745c;color:#fff;text-decoration:none;border-radius:6px">Potwierdź e-mail</a></p><p style="font-size:13px;color:#5f6d7b">Link jest ważny przez 24 godziny. Jeśli nie zakładałeś(-aś) konta, zignoruj tę wiadomość.</p></main></body></html>`;
 await sendAccountEmail(to,'Potwierdź adres e-mail · Zawertun Host',text,html);
}

export async function sendPasswordResetEmail(to:string,token:string):Promise<void>{
 const url=new URL('/reset-password',config.PANEL_ORIGIN);
 url.hash=new URLSearchParams({token}).toString();
 const text='Aby ustawić nowe hasło w Zawertun Host, otwórz link ważny przez 30 minut:\n'+url.toString()+
  '\n\nJeśli nie proszono o zmianę hasła, zignoruj tę wiadomość.';
 await sendAccountEmail(to,'Resetowanie hasła · Zawertun Host',text);
}

async function sendAccountEmail(to:string,subject:string,text:string,html?:string):Promise<void>{
 if(config.GMAIL_BRIDGE_URL&&config.GMAIL_BRIDGE_SECRET){
  const response=await fetch(config.GMAIL_BRIDGE_URL,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({secret:config.GMAIL_BRIDGE_SECRET,to,subject,text,html,name:config.SMTP_FROM_NAME}),signal:AbortSignal.timeout(20000),redirect:'follow'});
  if(!response.ok)throw Object.assign(new Error('Gmail bridge request failed'),{code:`gmail_bridge_http_${response.status}`});
  const result=await response.json().catch(()=>null) as any;
  if(!result?.ok)throw Object.assign(new Error('Gmail bridge rejected email'),{code:typeof result?.code==='string'&&/^[a-z0-9_-]{1,40}$/i.test(result.code)?`gmail_bridge_${result.code}`:'gmail_bridge_rejected'});
  return;
 }
 const secure=config.SMTP_PORT===465;
 const transport=nodemailer.createTransport({host:config.SMTP_HOST,port:config.SMTP_PORT,secure,requireTLS:!secure,...(config.SMTP_USER?{auth:{user:config.SMTP_USER,pass:config.SMTP_PASSWORD}}:{}),connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000,tls:{minVersion:'TLSv1.2'},disableFileAccess:true,disableUrlAccess:true});
 try{await transport.sendMail({from:{name:config.SMTP_FROM_NAME,address:config.SMTP_FROM},to,subject,text,html});}finally{transport.close();}
}
