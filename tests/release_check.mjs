// Source validation only. This does not open a browser or contact the live app.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {execFileSync} from 'node:child_process';

const root=new URL('../',import.meta.url),html=await fs.readFile(new URL('index.html',root),'utf8');
const modules=[...html.matchAll(/<script src="([^"?]+)(?:\?[^\"]*)?"><\/script>/g)].map(m=>m[1]);
assert.equal(new Set(modules).size,modules.length,'Duplicate extension scripts would wrap every action twice');
for(const file of modules)new vm.Script(await fs.readFile(new URL(file,root),'utf8'),{filename:file});
for(const [i,m] of [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].entries())new vm.Script(m[1],{filename:'inline-'+i});
for(const m of html.matchAll(/<link[^>]*href="([^"?]+)(?:\?[^\"]*)?"/g))await fs.access(new URL(m[1],root));
const staticMarkup=html.replace(/<script>[\s\S]*?<\/script>/g,''),ids=[...staticMarkup.matchAll(/\bid="([^\"]+)"/g)].map(m=>m[1]);
assert.equal(new Set(ids).size,ids.length,'Duplicate static page IDs');
for(const id of ['playoffs','playoffBox','playoffSync','playoffsNav','seasoncalendar','seasonCalendarBox'])assert.ok(ids.includes(id));
const build=JSON.parse(await fs.readFile(new URL('app-version.json',root),'utf8')).version;
assert.ok((await fs.readFile(new URL('app_update.js',root),'utf8')).includes("const BUILD_VERSION = '"+build+"'"));
assert.ok(html.includes('app_update.js?v='+build+'"'), 'Update script cache-buster must match advertised build version');
assert.equal(html.includes(String.fromCharCode(92)+'n'),false,'index.html must use real newlines, not literal backslash-n text');
const mobileCss=await fs.readFile(new URL('mobile_polish.css',root),'utf8');
assert.ok(html.includes('mobile_polish.css'), 'mobile polish stylesheet must load');
assert.ok(html.includes('mobile_ux.css'), 'mobile UX stylesheet must load');
assert.ok(html.includes('league_scroll_fixes.css'), 'League Picks scroll fixes must load');
assert.ok(mobileCss.includes('#liveResultEntry [style*="grid-template-columns:1fr auto"]'));
assert.ok(mobileCss.includes('#commissionerBox .tablewrap'));

const coreSource=await fs.readFile(new URL('regular_scoring_core.js',root),'utf8');
const liveResultSource=await fs.readFile(new URL('live_weekend.js',root),'utf8');
const archiveSource=await fs.readFile(new URL('archived_week_editor.js',root),'utf8');
const tieAdminSource=await fs.readFile(new URL('commissioner_admin_tools.js',root),'utf8');
assert.ok(coreSource.includes("const tieResult = 'Tie / no winner'"));
const commissionerTieSource=await fs.readFile(new URL('commissioner_v2.js',root),'utf8');
for(const [name,source] of [['live_weekend.js',liveResultSource],['commissioner_v2.js',commissionerTieSource],['archived_week_editor.js',archiveSource],['commissioner_admin_tools.js',tieAdminSource]]){
  assert.ok(source.includes('tieEligible(q,opts)'),name+' must restrict tie results to eligible questions');
  assert.ok(source.includes('Tie / no winner'),name+' must offer the tied-game result');
}

const coreIndex=modules.indexOf('regular_scoring_core.js');
const commissionerIndex=modules.indexOf('commissioner_v2.js');
assert.ok(coreIndex>=0 && commissionerIndex>coreIndex,'Shared scoring core must load before commissioner scoring');
const commissionerSource=await fs.readFile(new URL('commissioner_v2.js',root),'utf8');
const archivedSource=await fs.readFile(new URL('archived_week_editor.js',root),'utf8');
const adminSource=await fs.readFile(new URL('commissioner_admin_tools.js',root),'utf8');
assert.ok(commissionerSource.includes('START NEXT WEEK'));
assert.ok(commissionerSource.includes('window.Postseason.createNext'));
assert.ok(commissionerSource.includes('blueprint'));
for(const [name,source] of [['commissioner_v2.js',commissionerSource],['archived_week_editor.js',archivedSource]]){
  assert.ok(source.includes('RegularScoringCore'),name+' must use the shared regular scoring engine');
  for(const legacy of ['manualTieOrder','tieResolverHtml','setManualTieOrder','setArchivedTieOrder']){
    assert.equal(source.includes(legacy),false,name+' still contains obsolete manual tie code: '+legacy);
  }
}
assert.equal(adminSource.includes('resolve the order in the panel below'),false,'Final correction flow still references removed manual tie UI');

// These existing push workflows must neither downgrade the build nor duplicate modules.
const installers=['patch_weekly_standings.py','patch_potential_unicorn.py','patch_admin_reliability.py','patch_path_to_win.py','patch_archived_week_editor.py','patch_finish_week_controls.py','patch_copy_standings.py','patch_quality_fixes.py'];
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'pickem-release-'));
const targets=['index.html','app_update.js','app-version.json','notifications.js'];
try{
  for(const file of [...targets,...installers])await fs.copyFile(new URL(file,root),path.join(temp,file));
  for(const file of installers)execFileSync('python',[file],{cwd:temp,stdio:'pipe'});
  for(const file of targets)assert.equal(await fs.readFile(path.join(temp,file),'utf8'),await fs.readFile(new URL(file,root),'utf8'),file+' changed after running existing installers');
}finally{await fs.rm(temp,{recursive:true,force:true});}
console.log(modules.length+' scripts parse; page IDs, assets, versions, and installer idempotence checked.');
