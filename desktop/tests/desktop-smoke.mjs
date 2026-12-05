import {_electron as electron} from 'playwright-core'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import os from 'node:os'
import path from 'node:path'
const require=createRequire(import.meta.url)
import fs from 'node:fs/promises'
const root=fileURLToPath(new URL('..',import.meta.url)),data=await fs.mkdtemp(path.join(os.tmpdir(),'story-electron-flow-')),evidence=process.env.STORY_EVIDENCE_DIR||data
await fs.mkdir(evidence,{recursive:true})
const fixture=path.join(data,'fixture.mp4')
await promisify(execFile)(require('ffmpeg-static'),['-y','-f','lavfi','-i','color=c=orange:s=320x180:r=30','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','1','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',fixture])
let app,origin,episodeId;const errors=[],failures=[],external=[]
async function launch(){app=await electron.launch({executablePath:process.env.FRAMEMARK_DESKTOP_EXECUTABLE||require('electron'),args:process.env.FRAMEMARK_DESKTOP_EXECUTABLE?[]:[root],env:{...process.env,FRAMEMARK_DESKTOP_DATA:path.join(data,'workspace'),FRAMEMARK_DESKTOP_USER_DATA:data},timeout:60000});const page=await app.firstWindow();page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{if(r.url().includes('/api/')&&r.status()>=400)failures.push({path:new URL(r.url()).pathname,status:r.status()})});page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith('http://127.0.0.1:'))external.push(new URL(r.url()).origin)});await page.waitForLoadState('networkidle');origin=new URL(page.url()).origin;return page}

async function verifyAppearance(page) {
  await page.emulateMedia({colorScheme:null})
  const applyNativeAppearance = source => app.evaluate(({nativeTheme}, value) => {
    nativeTheme.themeSource = value
    return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  }, source)
  const waitForTheme = theme => page.waitForFunction(value => document.documentElement.dataset.theme === value, theme)
  const choose = async name => {
    await page.getByRole('button', {name:'外观', exact:true}).first().click()
    await page.getByRole('option', {name, exact:true}).click()
  }
  try {
    await waitForTheme(await applyNativeAppearance('system'))
    await page.evaluate(() => localStorage.setItem('story-color-theme','light'))
    await applyNativeAppearance('dark')
    await page.reload()
    await waitForTheme('dark')
    await applyNativeAppearance('light')
    await waitForTheme('light')
    await choose('深色')
    await waitForTheme('dark')
    await page.reload()
    await waitForTheme('dark')
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme),'dark')
    await choose('跟随系统')
    await waitForTheme('light')
  } finally {
    await applyNativeAppearance('system')
  }
}

try{
 let page=await launch();await verifyAppearance(page);await page.goto(origin+'/projects');await page.getByRole('button',{name:'新建项目',exact:true}).first().click();await page.getByPlaceholder('例如：最后一班地铁',{exact:true}).fill('桌面流程验收');await page.getByRole('button',{name:'创建项目',exact:true}).click();await page.waitForURL('**/studio/**');episodeId=new URL(page.url()).pathname.split('/').pop();
 const editor=page.locator('.script-editor-panel textarea');await editor.fill('场次1：城门 夜\n甲：出发。\n\n乙走进城门。');await page.getByRole('button',{name:'确认并拆分剧本',exact:true}).click();await page.locator('.workbench-assets').waitFor();
 for(const step of ['script','assets','shots','film']){await page.goto(origin+'/studio/'+episodeId+'?step='+step,{waitUntil:'networkidle'});await page.screenshot({path:path.join(evidence,'desktop-'+step+'.png')});if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error('Overflow '+step)}
 await page.goto(origin+'/studio/'+episodeId+'?step=shots',{waitUntil:'networkidle'});await page.getByRole('button',{name:'更多镜头操作',exact:true}).click();await page.getByRole('menuitem',{name:'导入本机视频',exact:true}).click();await page.locator('input[type=file][accept="video/mp4,video/webm"]').setInputFiles(fixture);await page.getByText('本机视频已导入',{exact:true}).waitFor();await page.locator('.shot-video-preview video').waitFor();
 for(const route of ['/','/projects','/characters','/scenes','/styles','/history','/profile','/profile?section=ai','/profile?section=storage','/profile?section=settings']){await page.goto(origin+route,{waitUntil:'networkidle'});if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error('Overflow '+route);await page.screenshot({path:path.join(evidence,'desktop-'+route.replace(/[^a-z]/g,'_')+'.png')})}
 await app.close();page=await launch();if(new URL(page.url()).origin!==origin)throw Error('Desktop origin was not persistent');await page.goto(origin+'/studio/'+episodeId+'?step=script',{waitUntil:'networkidle'});if(!(await page.locator('.script-editor-panel textarea').inputValue()).includes('甲：出发'))throw Error('Script lost on restart');
 await page.goto(origin+'/studio/'+episodeId+'?step=film',{waitUntil:'networkidle'});await page.getByRole('button',{name:'保存至成片',exact:true}).click();await page.getByRole('checkbox',{name:'确认按当前顺序合并以上视频',exact:true}).check();await page.getByRole('button',{name:'开始合并',exact:true}).click();await page.locator('.episode-export-result').waitFor({timeout:60000});await page.locator('.episode-export-player video').evaluate(async e=>{e.muted=true;await e.play()});await page.waitForFunction(()=>document.querySelector('.episode-export-player video').currentTime>.1);await page.screenshot({path:path.join(evidence,'desktop-export.png')});
 await page.getByRole('button',{name:'生成封面',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.cover-frame-player video')?.videoWidth>0);await page.getByPlaceholder('输入短剧标题',{exact:true}).fill('本机封面验收');await page.getByRole('dialog').getByRole('button',{name:'生成封面',exact:true}).click();await page.locator('.cover-result-preview img').waitFor();await page.screenshot({path:path.join(evidence,'desktop-cover.png')});await page.getByRole('button',{name:'关闭封面生成弹窗',exact:true}).click();
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1920,856));await page.goto(origin+'/',{waitUntil:'networkidle'});await page.evaluate(()=>document.fonts.ready);await page.addStyleTag({content:'*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}'});await page.screenshot({path:path.join(evidence,'desktop-home-1920.png')});
 if(errors.length||failures.length||external.length)throw Error(JSON.stringify({errors,failures,external}));console.log(JSON.stringify({passed:true,checks:['real Electron window','UI create project','local script splitting','four stages','local video import','10 platform routes','database restart and stable origin','actual MP4 export and playback','no external network at startup'],errors,failures,external}));
}catch(error){if(app){const page=app.windows()[0];if(page&&!page.isClosed()){console.error((await page.locator('body').innerText()).slice(-3500));await page.screenshot({path:path.join(evidence,'desktop-failure.png')})}}throw error
}finally{await app?.close();await fs.rm(data,{recursive:true,force:true})}
