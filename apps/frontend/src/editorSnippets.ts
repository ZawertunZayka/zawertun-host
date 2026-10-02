export type EditorSnippet={abbreviation:string;description:string;text:string;cursorOffset:number};

const htmlSnippets:Record<string,{text:string;cursor?:number}>= {
 '!':{text:'<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n  <title>Document</title>\n</head>\n<body>\n  |\n</body>\n</html>'},
 'html:5':{text:'<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n  <title>Document</title>\n</head>\n<body>\n  |\n</body>\n</html>'},
 'link:css':{text:'<link rel="stylesheet" href="style.css">'},
 'script:src':{text:'<script src="script.js"></script>'},
 'meta:utf':{text:'<meta charset="UTF-8">'},
 '#app':{text:'<div id="app">|</div>'},
 '.container':{text:'<div class="container">|</div>'},
 'a':{text:'<a href="|"></a>'},
 'btn':{text:'<button type="button">|</button>'},
 'form':{text:'<form action="|" method="post">\n  \n</form>'},
 'img':{text:'<img src="|" alt="">'},
 'ul>li*3':{text:'<ul>\n  <li>|</li>\n  <li></li>\n  <li></li>\n</ul>'},
 'ol>li*3':{text:'<ol>\n  <li>|</li>\n  <li></li>\n  <li></li>\n</ol>'},
 'nav>ul>li*3':{text:'<nav>\n  <ul>\n    <li>|</li>\n    <li></li>\n    <li></li>\n  </ul>\n</nav>'},
};

const cssSnippets:Record<string,string>={
 df:'display: flex;',dg:'display: grid;',db:'display: block;',dib:'display: inline-block;',dn:'display: none;',
 'jc-sb':'justify-content: space-between;','jc-c':'justify-content: center;','ai-c':'align-items: center;',
 tac:'text-align: center;','pos-r':'position: relative;','pos-a':'position: absolute;',
 w100:'width: 100%;',h100:'height: 100%;',m0:'margin: 0;',p0:'padding: 0;',gap8:'gap: 8px;',gap16:'gap: 16px;',
};

function withCursor(raw:string):{text:string;cursorOffset:number}{
 const cursorOffset=raw.indexOf('|');
 return {text:raw.replace('|',''),cursorOffset:cursorOffset<0?raw.length:cursorOffset};
}

export function expandAbbreviation(abbreviation:string,language:string):{text:string;cursorOffset:number}|null{
 const key=abbreviation.trim();
 if(['html','php'].includes(language)){
  let raw=htmlSnippets[key]?.text;
  if(!raw){
   const tag=key.match(/^([a-z][a-z0-9-]*)(?:\.([a-z][\w-]*))$/i);
   if(tag)raw=`<${tag[1]} class="${tag[2]}">|</${tag[1]}>`;
  }
  if(!raw){const list=key.match(/^(ul|ol)>li\*(\d{1,2})$/);if(list){const count=Math.min(20,Math.max(1,Number(list[2])));raw=`<${list[1]}>\n${Array.from({length:count},(_,i)=>`  <li>${i===0?'|':''}</li>`).join('\n')}\n</${list[1]}>`;}}
  if(!raw)return null;
  return withCursor(raw);
 }
 if(['css','scss','less'].includes(language)){
  let value=cssSnippets[key];
  if(!value){
   const dimension=key.match(/^(w|h)(\d{1,3})p?$/);if(dimension)value=`${dimension[1]==='w'?'width':'height'}: ${dimension[2]}${key.endsWith('p')?'%':'px'};`;
   const spacing=key.match(/^(m|p)(t|b|l|r)?(\d{1,3})$/);if(spacing){const names:{[key:string]:string}={t:'top',b:'bottom',l:'left',r:'right'};value=`${spacing[1]==='m'?'margin':'padding'}${spacing[2]?`-${names[spacing[2]]}`:''}: ${spacing[3]}px;`;}
   const font=key.match(/^fz(\d{1,3})$/);if(font)value=`font-size: ${font[1]}px;`;
  }
  return value?{text:value,cursorOffset:value.length}:null;
 }
 return null;
}

export function closingTagForOpenTag(typed:string):string|null{
 const match=typed.match(/<([a-z][a-z0-9:-]*)(?:\s[^<>]*)?>$/i);
 if(!match||typed.endsWith('/>'))return null;
 const tag=match[1].toLowerCase();
 if(new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']).has(tag))return null;
 return `</${match[1]}>`;
}

export function listEditorSnippets(language:string):EditorSnippet[]{
 const keys=language==='php'?Object.keys(htmlSnippets):language==='html'?Object.keys(htmlSnippets):['css','scss','less'].includes(language)?[...Object.keys(cssSnippets),'w16','w100p','h100p','m16','mt16','mb16','p16','gap8','gap16','fz16']:[];
 return keys.flatMap(abbreviation=>{const item=expandAbbreviation(abbreviation,language);return item?[{abbreviation,description:`Rozwiń: ${abbreviation}`,...item}]:[]});
}
