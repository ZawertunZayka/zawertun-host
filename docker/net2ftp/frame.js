// Adapt the pinned Shinra skin's form controls without executing generated JS.
(() => {
 const proof = '__PROOF__';
 const send = (form, changes = {}) => {
  const data = new FormData(form);
  for (const [k,v] of Object.entries(changes)) data.set(k,v);
  const fields = [];
  for (const [key,value] of data) {
   if (/^(password|username|ftpserver|protocol|sshfingerprint|archive)/i.test(key)) continue;
   if (value instanceof File && !value.name) continue;
   fields.push([key,value]);
  }
  parent.postMessage({kind:'net2ftp.submit',proof,fields},location.origin);
 };
 document.addEventListener('submit', event => {
  event.preventDefault();
  send(event.target);
 }, true);
 document.addEventListener('DOMContentLoaded', () => {
  const browse = document.forms.namedItem('BrowseForm');
  const selected = () => [...browse.querySelectorAll('input[type=checkbox]')];
  for (const input of document.querySelectorAll('input[name^="archive"],#textareaSelect')) input.disabled = true;
  for (const el of document.querySelectorAll('[data-zh-action],a[href]')) {
   const code = (el.getAttribute('data-zh-action') || el.getAttribute('href') || '').replace(/^javascript:/, '');
   el.removeAttribute('data-zh-action');
   if (el.matches('a')) {
    el.removeAttribute('href');
    if (el.closest('td[data-action]')) continue;
   }
   if (el.matches('[type=checkbox],[type=file]')) continue;
   const action = /^submitBrowseForm\('([^']*)',\s*'([^']*)',\s*'(\w+)',\s*'(\w*)'\);/.exec(code);
   const sort = /^do_sort\('(\w+)','(ascending|descending)'\);$/.exec(code);
   const submit = /document\.forms\['(NewDirForm|UploadForm|EditForm|RenameForm|CopyMoveDeleteForm|StatusbarForm)'\]\.submit\(\);$/.exec(code);
   let handler;
   if (browse && action) {
    const [,directory,entry,op,state2] = action;
    if (['browse','upload','newdir','edit','rename','downloadfile'].includes(op) || (op==='copymovedelete' && state2==='delete')) {
     handler = () => {
      if (['rename','copymovedelete'].includes(op) && !selected().some(c=>c.checked)) {
       document.getElementById('zh-message').textContent='Zaznacz plik lub katalog.';
       return;
      }
      send(browse,{directory:directory==='/'||directory==='%2F'?'/files':directory,
        entry,state:op==='downloadfile'?'edit':op,state2});
     };
     if (op==='downloadfile') el.title='Edytuj plik';
    }
   } else if (browse && sort) {
    handler = () => send(browse,{sort:sort[1],sortorder:sort[2]});
   } else if (browse && code==='CheckAll(document.BrowseForm);') {
    handler = () => selected().forEach(c=>{c.checked=!c.checked});
   } else if (submit && !code.includes("'bookmark'")) {
    const form=document.forms.namedItem(submit[1]);
    if (form) handler = () => {
     if (code.includes("'logout'")) send(form,{state:'logout'});
     else if (code.includes("'browse'")) send(form,{state:'browse',state2:'main',screen:'1'});
     else send(form,code.includes('.screen.value=3')?{screen:'3'}:{});
    };
   } else if (browse && code==='window.location.reload();') {
    handler=()=>send(browse);
   }
   if (!handler) {
    if (el.matches('a,input[type=button]')) el.hidden=true;
    else el.style.cursor='default';
    continue;
   }
   el.dataset.action='true';
   el.addEventListener('click', e=>{e.preventDefault();e.stopPropagation();handler()});
   if (el.matches('a,td,th')) {
    el.tabIndex=0;
    el.setAttribute('role','button');
    el.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();el.click()}});
   }
  }
  const msg=document.createElement('p');
  msg.id='zh-message';msg.setAttribute('role','status');
  document.body.prepend(msg);
 });
})();
