import React,{lazy,Suspense,useEffect,useState} from 'react';
import {ArrowLeft,ArrowUp,Check,ChevronRight,CircleAlert,File,FilePlus2,Folder,FolderPlus,LoaderCircle,MoreHorizontal,RefreshCw,Upload,X} from 'lucide-react';
import {api} from './api';
import {Modal,formatBytes} from './ui';

const MonacoCodeEditor=lazy(()=>import('./MonacoCodeEditor'));
type DocumentState={value:string;saved:string};
type UploadItem={file:globalThis.File;status:'queued'|'uploading'|'done'|'error';message?:string};
type EditorBoundaryProps={fileName:string;value:string;disabled:boolean;onChange:(value:string)=>void;onSave:()=>void;children:React.ReactNode};

class EditorBoundary extends React.Component<EditorBoundaryProps,{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true}}
 render(){
  if(!this.state.failed)return this.props.children;
  return <div className="editor-fallback" role="alert">
   <div><strong>Edytor kodu nie uruchomił się.</strong><p>Plik pozostał otwarty. Możesz edytować go w trybie tekstowym i zapisać przyciskiem u góry.</p></div>
   <textarea aria-label={`Edytuj plik ${this.props.fileName}`} spellCheck={false} value={this.props.value} disabled={this.props.disabled} onChange={e=>this.props.onChange(e.currentTarget.value)} onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();this.props.onSave()}}}/>
  </div>;
 }
}

export default function Files({id,name,run}:any){
 const [path,setPath]=useState(''),[files,setFiles]=useState<any[]>([]),[edit,setEdit]=useState<string|null>(null),[documents,setDocuments]=useState<Record<string,DocumentState>>({});
 const [loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[loadError,setLoadError]=useState(''),[history,setHistory]=useState<string[]>([]);
 const [uploadQueue,setUploadQueue]=useState<UploadItem[]>([]);
 const [menuFile,setMenuFile]=useState<any>(null),[operation,setOperation]=useState<any>(null),[nameInput,setNameInput]=useState(''),[moveTarget,setMoveTarget]=useState(''),[operationError,setOperationError]=useState('');
 const [pendingLeave,setPendingLeave]=useState<(()=>void)|null>(null);
 const dirs=path?path.split('/'):[],join=(n:string)=>path?path+'/'+n:n;
 const active=edit?documents[edit]:undefined,text=active?.value??'',activeDirty=!!active&&active.value!==active.saved;
 const dirty=Object.values(documents).some(doc=>doc.value!==doc.saved);

 async function load(){setLoading(true);setLoadError('');try{const x=await api(`/projects/${id}/files?path=${encodeURIComponent(path)}`);setFiles(x.files)}catch(e:any){setLoadError(e.message);throw e}finally{setLoading(false)}}
 useEffect(()=>{run(load)},[id,path]);
 useEffect(()=>{
  if(!dirty)return;
  const unload=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=''};
  const navigate=(e:Event)=>{e.preventDefault();setPendingLeave(()=>(e as CustomEvent).detail.proceed)};
  addEventListener('beforeunload',unload);addEventListener('zh:navigate',navigate);
  return()=>{removeEventListener('beforeunload',unload);removeEventListener('zh:navigate',navigate)};
 },[dirty]);
 const leave=(next:()=>void)=>{if(dirty)setPendingLeave(()=>next);else next()};
 function removeTab(file:string){const next={...documents};delete next[file];setDocuments(next);if(edit===file)setEdit(Object.keys(next).at(-1)??null)}
 function closeTab(file:string){if(documents[file]?.value!==documents[file]?.saved)setPendingLeave(()=>()=>removeTab(file));else removeTab(file)}
 function navigate(next:string,record=true){if(record)setHistory(h=>[...h,path]);setPath(next)}
 const openFile=(f:any)=>{
  if(f.symlink)return;
  const file=join(f.name);
  if(f.directory){setHistory(h=>[...h,path]);setPath(file);return}
  if(documents[file]){setEdit(file);return}
  run(async()=>{const x=await api(`/projects/${id}/files?read=1&path=${encodeURIComponent(file)}`);setDocuments(prev=>({...prev,[file]:{value:x.content,saved:x.content}}));setEdit(file)});
 };
 const changeText=(value:string)=>{if(edit)setDocuments(prev=>({...prev,[edit]:{...prev[edit],value}}))};
 const save=(close=false)=>{
  if(!edit||!documents[edit])return;
  const file=edit,doc=documents[edit];
  return run(async()=>{setSaving(true);try{
   await api(`/projects/${id}/files`,'POST',{op:'write',path:file,content:doc.value});
   const next={...documents,[file]:{...doc,saved:doc.value}};
   if(close){delete next[file];setEdit(Object.keys(next).at(-1)??null)}
   setDocuments(next);await load();
  }finally{setSaving(false)}},'Plik zapisany.');
 };
 const upload=(selected:globalThis.File[])=>{
  const initial:UploadItem[]=selected.map(file=>file.size>20*1048576?{file,status:'error',message:'Maksymalny rozmiar pliku to 20 MB'}:{file,status:'queued'});
  setUploadQueue(initial);
  return run(async()=>{
   setSaving(true);let sent=0;const failed:string[]=[];
   try{
    for(let i=0;i<initial.length;i++){
     const item=initial[i];if(item.status==='error'){failed.push(`${item.file.name}: ${item.message}`);continue}
     setUploadQueue(queue=>queue.map((entry,index)=>index===i?{...entry,status:'uploading'}:entry));
     try{
      const base64=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('Nie udało się odczytać pliku.'));reader.readAsDataURL(item.file)});
      const target=join(item.file.name);await api(`/projects/${id}/files`,'POST',{op:'write',path:target,base64});
      if(item.file.name.toLowerCase().endsWith('.zip'))await api(`/projects/${id}/files`,'POST',{op:'extract',path:target});
      sent++;setUploadQueue(queue=>queue.map((entry,index)=>index===i?{...entry,status:'done'}:entry));
     }catch(e:any){const message=String(e?.message||'Nie udało się przesłać pliku.');failed.push(`${item.file.name}: ${message}`);setUploadQueue(queue=>queue.map((entry,index)=>index===i?{...entry,status:'error',message}:entry))}
    }
    await load();
    if(failed.length)throw new Error(`Przesłano ${sent} z ${initial.length} plików. ${failed.join(' · ')}`);
   }finally{setSaving(false)}
  },selected.length===1?'Plik został przesłany.':`Przesłano ${selected.length} plików.`)
 };
 const startOperation=(kind:string,file?:any)=>{setMenuFile(null);setNameInput(kind==='rename'?file.name:'');setMoveTarget('');setOperationError('');setOperation({kind,file})};
 async function submitOperation(e:React.FormEvent){e.preventDefault();await run(async()=>{setSaving(true);setOperationError('');try{
  const target=join(nameInput);
  if(operation.kind==='delete'){const source=join(operation.file.name);await api(`/projects/${id}/files?path=${encodeURIComponent(source)}`,'DELETE');if(documents[source])removeTab(source)}
  else if(operation.kind==='rename'||operation.kind==='move'){
   const source=join(operation.file.name);let destination=target;
   if(operation.kind==='move'){
    const folder=moveTarget.trim().replace(/\/+$/,'');
    if(folder.startsWith('/')||folder.includes('\\')||(folder&&folder.split('/').some((part:string)=>part==='.'||part==='..'||part==='')))throw new Error('Podaj poprawną ścieżkę folderu wewnątrz projektu.');
    destination=folder?`${folder}/${operation.file.name}`:operation.file.name;
    if(destination===source)throw new Error('Element znajduje się już w tym folderze.');
    if(operation.file.directory&&(destination===source||destination.startsWith(source+'/')))throw new Error('Nie można przenieść folderu do niego samego ani do jego wnętrza.');
    const destinationListing=await api(`/projects/${id}/files?path=${encodeURIComponent(folder)}`);
    if(destinationListing.files.some((entry:any)=>entry.name===operation.file.name))throw new Error('W folderze docelowym istnieje już element o tej nazwie. Wybierz inny folder.');
   }
   await api(`/projects/${id}/files`,'POST',{op:'rename',path:source,to:destination});
   const next:Record<string,DocumentState>={};for(const [file,doc] of Object.entries(documents)){const moved=file===source||file.startsWith(source+'/')?destination+file.slice(source.length):file;next[moved]=doc}setDocuments(next);
   if(edit&&(edit===source||edit.startsWith(source+'/')))setEdit(destination+edit.slice(source.length));
  }else{
   await api(`/projects/${id}/files`,'POST',{op:operation.kind==='folder'?'mkdir':'write',path:target,content:''});
   if(operation.kind==='file'){setDocuments(prev=>({...prev,[target]:{value:'',saved:''}}));setEdit(target)}
  }
  setOperation(null);await load();
 }catch(e:any){setOperationError(e.message);throw e}finally{setSaving(false)}},'Zmiany zostały zapisane.')}
 const picker=<label className="upload" title="Możesz zaznaczyć do 500 plików naraz"><Upload size={15}/> Prześlij pliki<input type="file" aria-label="Prześlij do 500 plików" multiple disabled={saving} onChange={e=>{const selected=Array.from(e.currentTarget.files??[]);e.currentTarget.value='';if(selected.length>500){setLoadError('Możesz przesłać maksymalnie 500 plików jednocześnie.');return}if(selected.length)leave(()=>upload(selected))}}/></label>;
 const entry=(f:any)=><div className="explorer-entry" key={f.name}>
  <button className={`explorer-file ${edit===join(f.name)?'selected':''}`} disabled={f.symlink} title={f.name} onClick={()=>openFile(f)}>{f.directory?<Folder size={15}/>:<File size={15}/>}<span>{f.name}</span></button>
  <button className="icon-button explorer-more" aria-label={`Akcje dla ${f.name}`} title="Akcje pliku" onClick={()=>setMenuFile(f)}><MoreHorizontal size={16}/></button>
 </div>;

 return <section className="panel file-panel">
  <div className="file-toolbar"><div className="file-toolbar-actions"><button aria-label="Wstecz" title="Wstecz" disabled={!history.length} onClick={()=>{setPath(history.at(-1)||'');setHistory(h=>h.slice(0,-1))}}><ArrowLeft/></button><button aria-label="Folder nadrzędny" title="Folder nadrzędny" disabled={!path} onClick={()=>navigate(dirs.slice(0,-1).join('/'))}><ArrowUp/></button><button onClick={()=>startOperation('file')} disabled={saving}><FilePlus2/> Nowy plik</button><button onClick={()=>startOperation('folder')} disabled={saving}><FolderPlus/> Nowy folder</button>{picker}<button aria-label="Odśwież pliki" title="Odśwież" onClick={()=>run(load)} disabled={loading}><RefreshCw/></button></div></div>
  {uploadQueue.length>0&&<section className="upload-queue" aria-label="Kolejka przesyłania plików" aria-live="polite"><div className="upload-queue-heading"><strong>{saving?'Przesyłanie plików':'Wynik przesyłania'}</strong><span>{uploadQueue.filter(item=>item.status==='done').length} / {uploadQueue.length} wysłano</span><button type="button" disabled={saving} onClick={()=>setUploadQueue([])}>Wyczyść</button></div><ul>{uploadQueue.map((item,index)=><li key={`${item.file.name}-${index}`}><File size={15}/><span className="upload-queue-name" title={item.file.name}>{item.file.name}</span><small>{formatBytes(item.file.size)}</small><span className={`upload-item-status ${item.status}`}>{item.status==='queued'?'W kolejce':item.status==='uploading'?<><LoaderCircle className="spin" size={14}/> Wysyłanie</>:item.status==='done'?<><Check size={14}/> Gotowe</>:<span title={item.message}><CircleAlert size={14}/> Błąd</span>}</span></li>)}</ul></section>}
  <nav className="breadcrumbs" aria-label="Ścieżka plików"><button onClick={()=>navigate('')}><Folder size={14}/> Katalog główny</button>{dirs.map((part,i)=><React.Fragment key={i}><ChevronRight size={14}/><button onClick={()=>navigate(dirs.slice(0,i+1).join('/'))}>{part}</button></React.Fragment>)}</nav><p className="upload-hint">Wybierz do 500 plików naraz · ZIP rozpakowuje się automatycznie · limit 20 MB na plik</p>
  {edit!==null&&<div className="code-workspace">
   <aside className="code-explorer" aria-label="Pliki projektu">
    <div className="code-explorer-heading"><span>EKSPOLORER</span><strong>{name||id.slice(0,8)}</strong></div>
    <div className="code-explorer-list">{loading?<div className="explorer-loading"><LoaderCircle className="spin" size={15}/> Ładowanie…</div>:files.length?files.map(entry):<div className="explorer-empty">Ten folder jest pusty</div>}</div>
   </aside>
   <div className="code-editor-main">
    <div className="code-tabs" role="tablist" aria-label="Otwarte pliki">{Object.keys(documents).map(file=><div className={`code-tab ${edit===file?'active':''}`} key={file}>
     <button role="tab" aria-selected={edit===file} title={file} onClick={()=>setEdit(file)}>{documents[file].value!==documents[file].saved&&<span className="tab-dirty" aria-label="Niezapisane zmiany"/>}{file.split('/').pop()}</button>
     <button className="close-code-tab" aria-label={`Zamknij ${file.split('/').pop()}`} title="Zamknij kartę" onClick={()=>closeTab(file)}><X size={13}/></button>
    </div>)}</div>
    <div className="editor-heading"><div className="editor-file-title"><strong>{edit}</strong>{activeDirty&&<span className="unsaved">● Niezapisane zmiany</span>}</div><div className="actions"><button disabled={saving} onClick={()=>closeTab(edit)}>Zamknij plik</button><button disabled={saving||!activeDirty} onClick={()=>save()}>{saving?'Zapisywanie…':'Zapisz'}</button><button className="primary" disabled={saving||!activeDirty} onClick={()=>save(true)}>Zapisz i zamknij</button></div></div>
    <EditorBoundary key={edit} fileName={edit} value={text} onChange={changeText} onSave={()=>{if(!saving&&activeDirty)save()}} disabled={saving}>
     <Suspense fallback={<div className="editor-loading" role="status"><LoaderCircle className="spin" size={16}/> Ładowanie edytora…</div>}><MonacoCodeEditor fileName={edit} value={text} onChange={changeText} onSave={()=>{if(!saving&&activeDirty)save()}} disabled={saving}/></Suspense>
    </EditorBoundary>
   </div>
  </div>}
  {loadError?<div role="alert" className="error">{loadError}<button onClick={()=>run(load)}>Spróbuj ponownie</button></div>:edit===null&&<div className="file-table-wrap"><table className="file-table"><thead><tr><th>Nazwa</th><th>Rozmiar</th><th>Zmodyfikowano</th><th>Akcje</th></tr></thead><tbody>{loading?<tr><td colSpan={4}><span className="inline-loading"><LoaderCircle className="spin" size={16}/> Ładowanie plików…</span></td></tr>:files.map(f=><tr key={f.name} onDoubleClick={e=>{if(!(e.target as HTMLElement).closest('button'))openFile(f)}}><td><button className="file-name" disabled={f.symlink} onClick={()=>openFile(f)}>{f.directory?<Folder size={17}/>:<File size={17}/>}<span>{f.name}{f.symlink?' (link symboliczny)':''}</span></button></td><td>{f.directory?'—':formatBytes(f.size)}</td><td>{f.modified?new Date(f.modified).toLocaleString('pl-PL',{dateStyle:'short',timeStyle:'short'}):'—'}</td><td><button className="icon-button" aria-label={`Akcje dla ${f.name}`} title="Akcje pliku" onClick={()=>setMenuFile(f)}><MoreHorizontal size={18}/></button></td></tr>)}</tbody></table>{!loading&&!files.length&&<div className="empty compact-empty"><Folder size={24}/><h2>Ten folder jest pusty</h2><p>Prześlij pliki lub utwórz nowy dokument.</p>{picker}</div>}</div>}
  {menuFile&&<Modal title={menuFile.name} onClose={()=>setMenuFile(null)}><div className="file-context-actions"><button disabled={menuFile.symlink} onClick={()=>{openFile(menuFile);setMenuFile(null)}}>{menuFile.directory?'Otwórz folder':'Edytuj plik'}</button>{!menuFile.directory&&<button disabled={menuFile.symlink} onClick={()=>run(async()=>{const x=await api(`/projects/${id}/files?read=1&format=base64&path=${encodeURIComponent(join(menuFile.name))}`);const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([Uint8Array.from(atob(x.base64),c=>c.charCodeAt(0))]));a.download=menuFile.name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);setMenuFile(null)})}>Pobierz</button>}<button onClick={()=>startOperation('move',menuFile)}>Przenieś do folderu</button><button onClick={()=>startOperation('rename',menuFile)}>Zmień nazwę</button><button className="danger" onClick={()=>startOperation('delete',menuFile)}>Usuń</button></div></Modal>}
  {operation&&<Modal title={({file:'Nowy plik',folder:'Nowy folder',rename:'Zmień nazwę',move:'Przenieś element',delete:'Usuń element'} as Record<string,string>)[operation.kind]} onClose={()=>{if(!saving)setOperation(null)}}><form onSubmit={submitOperation}>{operation.kind==='delete'?<p>Usunąć „{operation.file.name}”? {operation.file.directory?'Folder musi być pusty.':'Tej operacji nie można cofnąć.'}</p>:operation.kind==='move'?<><p>Element „{operation.file.name}” zostanie przeniesiony bezpośrednio do wskazanego folderu.</p><label>Folder docelowy<input autoFocus value={moveTarget} onChange={e=>setMoveTarget(e.target.value)} placeholder="np. public/assets" aria-describedby="move-folder-help"/><small id="move-folder-help">Ścieżka względna od katalogu głównego projektu. Zostaw puste, aby przenieść do katalogu głównego.</small></label></>:<label>Nazwa<input autoFocus required value={nameInput} onChange={e=>setNameInput(e.target.value)} pattern="[^/\\]+" maxLength={255}/></label>}{operationError&&<p className="error" role="alert">{operationError}</p>}<div className="actions"><button type="button" disabled={saving} onClick={()=>setOperation(null)}>Anuluj</button><button className={operation.kind==='delete'?'danger':'primary'} disabled={saving}>{saving?'Zapisywanie…':operation.kind==='delete'?'Usuń':operation.kind==='move'?'Przenieś':'Zapisz'}</button></div></form></Modal>}
  {pendingLeave&&<Modal title="Niezapisane zmiany" onClose={()=>setPendingLeave(null)}><p>Zapisz plik przed opuszczeniem edytora albo odrzuć zmiany.</p><div className="actions"><button onClick={()=>setPendingLeave(null)}>Wróć do edytora</button><button className="danger" onClick={()=>{const next=pendingLeave;setPendingLeave(null);next()}}>Odrzuć zmiany</button></div></Modal>}
 </section>;
}
