// Only used by the disposable Electron fixture. No project .env or external fonts.
import { build } from 'vite';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
export async function buildFixture(outDir){
  const vars={FIREBASE_PROJECT_ID:'demo-reissue',FIREBASE_API_KEY:'demo-key',FIREBASE_APP_ID:'demo',
    FIREBASE_AUTH_DOMAIN:'demo-reissue.firebaseapp.com',
    FIREBASE_STORAGE_BUCKET:'', FIREBASE_MESSAGING_SENDER_ID:''};
  await build({configFile:false,envDir:false,base:'./',publicDir:false,logLevel:'error',
    resolve:{alias:{'@':fileURLToPath(new URL('../src',import.meta.url))}},
    define:Object.fromEntries(Object.entries(vars).map(([k,v])=>['import.meta.env.VITE_'+k,JSON.stringify(v)])),
    plugins:[react(),tailwind(),{name:'demo-only',enforce:'pre',
      transformIndexHtml:{order:'pre',handler:html=>html.replace(/<link[^>]*>/g,'')},
      transform(code,id){
        if(id.endsWith('/src/service/firebaseSyncService.ts')){
          if(!code.includes('isolatedSignup(firebaseConfig)'))throw Error('Missing signup emulator hook');
          code=code.replace('const fields = {...patch, lastActiveAt:', 'window.fixtureSummaries.push({uid,patch}); const fields = {...patch, lastActiveAt:');
          return "import {connectAuthEmulator} from 'firebase/auth';\n"+code.replace('isolatedSignup(firebaseConfig)',
            "isolatedSignup(firebaseConfig, a=>connectAuthEmulator(a,'http://127.0.0.1:19227',{disableWarnings:true}))");
        }
        if(id.endsWith('/src/service/firebaseConfig.ts')){
          if(!code.includes('return getFirestore(project);'))throw Error('Missing Firestore emulator hook');
          return code.replace('return getFirestore(project);',
            "const store=getFirestore(project);connectFirestoreEmulator(store,'127.0.0.1',18227);return store;")+`
          import {connectAuthEmulator} from 'firebase/auth';
          import {connectFirestoreEmulator} from 'firebase/firestore';
          if(firebaseConfig.projectId!=='demo-reissue' || !sparkAccounts) throw Error('Expected Spark demo defaults');
          connectAuthEmulator(auth,'http://127.0.0.1:19227',{disableWarnings:true});
          import {disableNetwork,enableNetwork} from 'firebase/firestore';
          window.fixtureSummaries=[];
          window.fixtureNetwork=async online=>{
            await (online?enableNetwork:disableNetwork)(db);
            window.dispatchEvent(new Event(online?'online':'offline'));
          };
        `;}
      }}],build:{outDir,emptyOutDir:false,rollupOptions:{external:['electron','electron-store']}}});
}
