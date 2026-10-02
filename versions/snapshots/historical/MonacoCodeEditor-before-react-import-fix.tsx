import {useEffect,useState} from 'react';
import MonacoEditor,{loader,type OnMount} from '@monaco-editor/react';
import {languageForFile} from './editorLanguage';

loader.config({paths:{vs:'/vendor/monaco/vs'}});

export default function MonacoCodeEditor({fileName,value,onChange,onSave,disabled}:{fileName:string,value:string,onChange:(value:string)=>void,onSave:()=>void,disabled:boolean}){
 const [theme,setTheme]=useState<'vs'|'vs-dark'>(()=>document.documentElement.dataset.theme==='dark'?'vs-dark':'vs');
 useEffect(()=>{
  const update=()=>setTheme(document.documentElement.dataset.theme==='dark'?'vs-dark':'vs');
  const observer=new MutationObserver(update);
  observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  return()=>observer.disconnect();
 },[]);
 const mount:OnMount=(editor,monaco)=>{editor.addCommand(monaco.KeyMod.CtrlCmd|monaco.KeyCode.KeyS,onSave);};
 return <div className="monaco-surface" role="region" aria-label={`Edytor kodu: ${fileName}`}>
  <MonacoEditor height="100%" language={languageForFile(fileName)} value={value} theme={theme} onChange={v=>onChange(v??'')} onMount={mount} loading={<div className="editor-loading" role="status">Ładowanie edytora…</div>} options={{automaticLayout:true,fontSize:13,fontFamily:'ui-monospace, SFMono-Regular, Consolas, monospace',minimap:{enabled:false},lineNumbers:'on',scrollBeyondLastLine:false,wordWrap:'on',tabSize:2,readOnly:disabled,renderWhitespace:'selection',padding:{top:12,bottom:12},smoothScrolling:true}} />
 </div>;
}
