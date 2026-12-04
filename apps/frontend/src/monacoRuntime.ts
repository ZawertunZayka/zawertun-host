/// <reference types="vite/client" />
// Imported only by the lazy editor chunk. Use Monaco's complete ESM entry so
// existing languages and editor features remain available without an AMD/CDN loader.
import * as monaco from 'monaco-editor';
import {loader} from '@monaco-editor/react';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import JsonWorker from 'monaco-editor/languages/features/json/json.worker.js?worker';
import CssWorker from 'monaco-editor/languages/features/css/css.worker.js?worker';
import HtmlWorker from 'monaco-editor/languages/features/html/html.worker.js?worker';
import TypeScriptWorker from 'monaco-editor/languages/features/typescript/ts.worker.js?worker';

self.MonacoEnvironment={
 getWorker(_moduleId,label){
  switch(label){
   case 'json':return new JsonWorker();
   case 'css':case 'scss':case 'less':return new CssWorker();
   case 'html':case 'handlebars':case 'razor':return new HtmlWorker();
   case 'typescript':case 'javascript':return new TypeScriptWorker();
   default:return new EditorWorker();
  }
 },
};
loader.config({monaco});
