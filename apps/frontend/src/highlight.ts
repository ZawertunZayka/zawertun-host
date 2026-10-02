const tokenPattern=/(\/\/[^\n]*|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|<\/?[A-Za-z][^>]*>|\b(?:function|return|const|let|var|if|else|for|while|class|new|echo|print|public|private|protected|true|false|null|async|await|import|export|from|<?php|\?>)\b|\b\d+(?:\.\d+)?\b)/g;
const escapeHtml=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');

export function highlightCode(source:string):string{
 let html='',offset=0;
 for(const match of source.matchAll(tokenPattern)){
  const index=match.index??0,token=match[0];html+=escapeHtml(source.slice(offset,index));
  const kind=token.startsWith('//')||token.startsWith('/*')||token.startsWith('<!--')?'comment':token.startsWith('"')||token.startsWith("'")||token.startsWith('`')?'string':token.startsWith('<')?'tag':/^\d/.test(token)?'number':'keyword';
  html+=`<span class="code-${kind}">${escapeHtml(token)}</span>`;offset=index+token.length;
 }
 return html+escapeHtml(source.slice(offset));
}
