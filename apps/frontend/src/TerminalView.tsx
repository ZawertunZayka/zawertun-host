import React,{useEffect,useRef,useState} from 'react';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import {RefreshCw} from 'lucide-react';
import '@xterm/xterm/css/xterm.css';

export default function TerminalView({id,name}:{id:string,name?:string}){
 const ref=useRef<HTMLDivElement>(null),termRef=useRef<Terminal|null>(null),[state,setState]=useState('Łączenie…'),[nonce,setNonce]=useState(0);
 useEffect(()=>{
  if(!ref.current)return;
  setState('Łączenie…');
  const term=new Terminal({fontSize:13,fontFamily:'ui-monospace,monospace',theme:{background:'#101820',foreground:'#d3e5dc'},cursorBlink:true,convertEol:true});
  const fit=new FitAddon();termRef.current=term;term.loadAddon(fit);term.open(ref.current);fit.fit();
  const ws=new WebSocket(`${location.protocol==='https:'?'wss':'ws'}://${location.host}/api/projects/${id}/terminal`);
  ws.onopen=()=>{setState('Połączono');ws.send(JSON.stringify({cols:term.cols,rows:term.rows}))};
  ws.onmessage=e=>term.write(e.data);ws.onerror=()=>setState('Błąd połączenia');ws.onclose=()=>setState('Rozłączono');
  term.onData(input=>{if(ws.readyState===1)ws.send(JSON.stringify({input}))});
  const resize=()=>{fit.fit();if(ws.readyState===1)ws.send(JSON.stringify({cols:term.cols,rows:term.rows}))};
  addEventListener('resize',resize);
  return()=>{removeEventListener('resize',resize);ws.close();term.dispose();termRef.current=null};
 },[id,nonce]);
 const clear=()=>termRef.current?.clear();
 return <section className="panel terminal-panel"><div className="section-heading"><div><h2>Terminal</h2><span>Projekt: {name||id.slice(0,8)}</span></div><div className="actions"><span className={`connection ${state==='Połączono'?'connected':''}`}>● {state}</span><button onClick={clear}>Wyczyść</button><button onClick={()=>setNonce(n=>n+1)}><RefreshCw size={14}/> Połącz ponownie</button></div></div><div ref={ref} className="terminal" aria-label="Terminal projektu"/><p className="terminal-caption">Terminal działa wyłącznie w kontenerze tego projektu · /var/www/html</p></section>
}
