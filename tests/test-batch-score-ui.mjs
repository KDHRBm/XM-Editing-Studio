import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

test('batch scoring reuses recommendations and aligns draft subtitles before rendering a draggable track', {
  skip: process.env.XM_PLAYWRIGHT ? false : 'Set XM_PLAYWRIGHT to the local Playwright entry point'
}, async t=>{
  const { chromium } = await import(pathToFileURL(process.env.XM_PLAYWRIGHT).href);
  const browser = await chromium.launch({headless:true,executablePath:process.env.XM_CHROME});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1450,height:960}});
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  const root = path.resolve(process.env.XM_CLIENT_DIR || 'app/dist/client');
  await page.route('**/*',async route=>{
    const u = new URL(route.request().url());
    if (u.origin!=='https://xm.local') return route.abort();
    if (u.pathname==='/seed') return route.fulfill({contentType:'text/html',body:'<!doctype html>'});
    const file = path.resolve(root,'.'+u.pathname);
    if (!file.startsWith(root+path.sep) || u.pathname.startsWith('/api/')) return route.abort();
    try { await route.fulfill({path:file}); } catch { await route.abort(); }
  });
  await page.goto('https://xm.local/seed');
  await page.evaluate(async()=>{
    const segments = ['重逢','离别'].map((title,i)=>({
      id:'segment-'+i,title,summary:title,keywords:['古风'],startLine:i?3:1,endLine:i?3:2,
      matches:(i?['sunset']:['piano','flute']).map(id=>({id,reason:'与本段情绪相符'}))
    }));
    const task = {
      id:'episode-1',projectId:'story',episodeNumber:1,title:'第1集',status:'complete',
      settings:{analyzerKey:'webai:dsh::公司 DSH',subtitleLanguage:'zh',segmented:true,segmentCount:2},
      script:'第1集\n春晓：好久不见！\n林青：我该走了。',
      result:{analysis:{summary:'重逢之后的离别。',keywords:['重逢','离别']},matches:segments.flatMap(s=>s.matches),segments}
    };
    await new Promise((resolve,reject)=>{
      const db=indexedDB.open('xm-batch-analysis',1);
      db.onupgradeneeded=()=>db.result.createObjectStore('state');
      db.onerror=()=>reject(db.error);
      db.onsuccess=()=>{
        const tx=db.result.transaction('state','readwrite');
        tx.objectStore('state').put({version:2,projects:[{id:'story',name:'山河'}],activeProjectId:'story',tasks:[task]},'queue');
        tx.oncomplete=()=>{db.result.close();resolve();};
        tx.onabort=()=>reject(tx.error);
      };
    });
  });
  await page.addInitScript(()=>{
    window.calls=[];
    const draft={ready:true,projectId:'draft-1',projectName:'山河-1',durationUs:60000000};
    window.blackObsidian={
      getMusicLibrary:async()=>({tracks:[{id:'piano',title:'温柔钢琴'},{id:'flute',title:'春日长笛'},{id:'sunset',title:'日落山河'}],directories:[{path:'fixture'}],revision:'demo'}),
      jianyingMcp:async request=>{
        calls.push(request);
        if(request.action==='state') return draft;
        if(request.action==='subtitles' && request.projectId===draft.projectId)
          return {...draft,srt:'1\n00:00:02,000 --> 00:00:04,000\n好久不见\n\n2\n00:00:31,500 --> 00:00:35,000\n我该走了'};
        throw Error('Unexpected draft operation');
      },
      batchScore:async(action,input)=>{
        calls.push({action,input});
        if(action==='render') return {path:'C:/fixture/山河配乐.wav',duration:60};
        throw Error('Unexpected score operation');
      },
      prepareMusicDrag:async({filePath,libraryId})=>({ready:true,token:'fixture',name:filePath?'山河配乐.wav':libraryId,path:filePath||libraryId}),
    };
  });
  const shot=async name=>{
    if(process.env.XM_MCP_SCREENSHOTS) await page.screenshot({path:path.join(process.env.XM_MCP_SCREENSHOTS,name+'.png'),animations:'disabled'});
  };
  try {
    await page.goto('https://xm.local/index.html');
    await page.getByRole('button',{name:'查看第1集字幕与音乐',exact:true}).click();
    const dialog=page.locator('.bos-batch-dialog');
    await dialog.getByRole('button',{name:/本地音乐推荐/}).click();
    assert.deepEqual(await page.evaluate(()=>calls),[]);
    await dialog.getByRole('button',{name:/自动配乐/}).click();
    await page.waitForFunction(()=>calls.some(x=>x.action==='subtitles'));
    const first=dialog.getByLabel('第 1 段曲目');
    assert.equal(await first.inputValue(),'piano');
    await first.selectOption('flute');
    const render=dialog.getByRole('button',{name:/生成整集音轨/});
    await render.scrollIntoViewIfNeeded();
    await shot('score-desktop');
    await page.setViewportSize({width:1024,height:710});
    await render.scrollIntoViewIfNeeded();
    await shot('score-small');
    assert.ok(await dialog.locator('.bos-batch-dialog-body').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.equal(await page.evaluate(()=>calls.filter(x=>x.action==='render').length),0);
    await render.click();
    await dialog.getByRole('button',{name:'拖入剪映：山河配乐.wav'}).waitFor();
    const requests=await page.evaluate(()=>calls.filter(x=>x.action==='render'));
    assert.equal(requests.length,1);
    assert.deepEqual(requests[0].input.segments.map(({libraryId,start,end})=>[libraryId,start,end]),[['flute',0,31.5],['sunset',31.5,60]]);
    assert.deepEqual(errors,[]);
  }catch(error){
    await shot('score-failure');
    console.log(errors,await page.evaluate(()=>window.calls));
    throw error;
  }
});
