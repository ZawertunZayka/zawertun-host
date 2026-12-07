import React,{useEffect,useRef,useState} from 'react';
import MonacoEditor,{type OnMount} from '@monaco-editor/react';
import './monacoRuntime';
import {languageForFile} from './editorLanguage';
import {closingTagForOpenTag,expandAbbreviation,listEditorSnippets} from './editorSnippets';

const providers=new WeakMap<object,Set<string>>();

function installSnippetProvider(monaco:any,language:string){
 let registered=providers.get(monaco);
 if(!registered){registered=new Set();providers.set(monaco,registered)}
 if(registered.has(language))return;
 const snippets=listEditorSnippets(language);
 if(!snippets.length)return;
 registered.add(language);
 monaco.languages.registerCompletionItemProvider(language,{
  provideCompletionItems(model:any,position:any){
   const word=model.getWordUntilPosition(position);
   const range=new monaco.Range(position.lineNumber,position.column-word.word.length,position.lineNumber,position.column);
   return {suggestions:snippets.map(item=>({label:item.abbreviation,kind:monaco.languages.CompletionItemKind.Snippet,detail:item.description,insertText:item.text.slice(0,item.cursorOffset)+'$0'+item.text.slice(item.cursorOffset),insertTextRules:monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,range,sortText:`0-${item.abbreviation}`}))};
  }
 });
}

export default function MonacoCodeEditor({fileName,value,onChange,onSave,disabled}:{fileName:string,value:string,onChange:(value:string)=>void,onSave:()=>void,disabled:boolean}){
 const saveRef=useRef(onSave);saveRef.current=onSave;
 const [theme,setTheme]=useState<'vs'|'vs-dark'>(()=>document.documentElement.dataset.theme==='dark'?'vs-dark':'vs');
 useEffect(()=>{
  const update=()=>setTheme(document.documentElement.dataset.theme==='dark'?'vs-dark':'vs');
  const observer=new MutationObserver(update);
  observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  return()=>observer.disconnect();
 },[]);
 const mount:OnMount=(editor,monaco)=>{
  const language=languageForFile(fileName);
  const markup=['html','php'].includes(language);
  installSnippetProvider(monaco,language);
  editor.addCommand(monaco.KeyMod.CtrlCmd|monaco.KeyCode.KeyS,()=>saveRef.current());
  editor.onKeyDown(event=>{
   if(event.keyCode!==monaco.KeyCode.Tab)return;
   const model=editor.getModel(),position=editor.getPosition(),selection=editor.getSelection();
   if(!model||!position||selection&&!selection.isEmpty())return;
   const prefix=model.getLineContent(position.lineNumber).slice(0,position.column-1);
   const match=prefix.match(/\S+$/);
   if(!match)return;
   const expansion=expandAbbreviation(match[0],language);
   if(!expansion)return;
   event.preventDefault();event.stopPropagation();
   const startColumn=position.column-match[0].length;
   const startOffset=model.getOffsetAt({lineNumber:position.lineNumber,column:startColumn});
   editor.executeEdits('zawertun.expand-abbreviation',[{range:new monaco.Range(position.lineNumber,startColumn,position.lineNumber,position.column),text:expansion.text,forceMoveMarkers:true}]);
   editor.setPosition(model.getPositionAt(startOffset+expansion.cursorOffset));
  });
  if(markup)editor.onDidChangeModelContent(change=>{
   if(change.changes.length!==1||change.changes[0].text!=='>'||change.changes[0].rangeLength!==0)return;
   const model=editor.getModel(),position=editor.getPosition();
   if(!model||!position||!editor.getSelection()?.isEmpty())return;
   const line=model.getLineContent(position.lineNumber),prefix=line.slice(0,position.column-1);
   const closing=closingTagForOpenTag(prefix);
   if(!closing||line.slice(position.column-1).startsWith(closing))return;
   editor.executeEdits('zawertun.auto-close-tag',[{range:new monaco.Range(position.lineNumber,position.column,position.lineNumber,position.column),text:closing,forceMoveMarkers:true}]);
   editor.setPosition(position);
  });
 };
 return <div className="monaco-surface" role="region" aria-label={`Edytor kodu: ${fileName}`}>
  <MonacoEditor height="100%" language={languageForFile(fileName)} value={value} theme={theme} onChange={v=>onChange(v??'')} onMount={mount} loading={<div className="editor-loading" role="status">Ładowanie edytora…</div>} options={{automaticLayout:true,fontSize:13,fontFamily:'ui-monospace, SFMono-Regular, Consolas, monospace',minimap:{enabled:false},lineNumbers:'on',scrollBeyondLastLine:false,wordWrap:'on',tabSize:2,readOnly:disabled,renderWhitespace:'selection',padding:{top:12,bottom:12},smoothScrolling:true}} />
 </div>;
}
