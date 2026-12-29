import {build} from 'esbuild';
import {zipSync,unzipSync} from 'fflate';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {Script} from 'node:vm';
import assert from 'node:assert/strict';
process.chdir(fileURLToPath(new URL('..',import.meta.url)));
const read=path=>readFileSync(path,'utf8');
const version=JSON.parse(read('package.json')).version;
const manifest=JSON.parse(read('plugin/manifest.json'));
assert.equal(manifest.version,version);
assert.equal(manifest.id,'model-providers');
assert.ok(manifest.author && manifest.repository);
const common={bundle:true,legalComments:'inline',charset:'utf8',target:'es2022',logLevel:'warning'};
await build({...common,entryPoints:['src/panel.js'],loader:{'.css':'text'},platform:'browser',
  format:'iife',outfile:'plugin/desktop.js'});
const license=read('node_modules/smol-toml/LICENSE').replaceAll('*/','* /');
await build({...common,entryPoints:['src/backend.mjs'],platform:'node',format:'esm',
  banner:{js:'/* Bundled smol-toml\n'+license+'\n*/'},outfile:'plugin/backend.mjs'});
const files={};
for (const name of ['manifest.json','backend.mjs','desktop.js','icon.png']) {
  const bytes=readFileSync('plugin/'+name);
  if (name!=='icon.png') {
    const text=bytes.toString('utf8');
    assert.doesNotMatch(text,/\bchild_process\b|\beval\s*\(|\bnew\s+Function\b|\/Users\/|\/var\/folders\/|sk-[a-z0-9_-]{18,}/iu,name+' failed the package preflight');
  }
  files[name]=bytes;
}
new Script('(function(define){"use strict";\n'+files['desktop.js']+'\n})');
assert.ok(files['icon.png'].length<=128*1024);
const zip=zipSync(files,{level:9,mtime:new Date(2020,0,1)});
const verify=unzipSync(zip);
for (const [k,v] of Object.entries(files)) assert.ok(v.equals(verify[k]));
mkdirSync('dist',{recursive:true});
writeFileSync('dist/model-providers.zip',zip);
writeFileSync('dist/icon.png',files['icon.png']);
const checksum=createHash('sha256').update(zip).digest('hex');
writeFileSync('dist/model-providers.zip.sha256',checksum+'  model-providers.zip\n');
console.log('model-providers '+version+'  '+zip.length+' bytes  '+checksum);
