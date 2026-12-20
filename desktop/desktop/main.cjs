const { app, BrowserWindow, powerMonitor, session, shell, dialog, Menu, net, nativeTheme, nativeImage, Notification } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')
const { startServer } = require('./server.cjs')
const { createLocalCredentials } = require('./local-credentials.cjs')

function createSystemCredentials(directory) {
  const { safeStorage } = require('electron')
  const filename = path.join(directory, 'credentials.bin')
  return {
    async save(value) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('系统密钥存储不可用，无法保存接口密钥')
      await fs.writeFile(filename, safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600 })
    },
    async load() {
      try { return JSON.parse(safeStorage.decryptString(await fs.readFile(filename))) }
      catch (error) {
        if (error.code === 'ENOENT') return {}
        throw new Error('无法读取本机接口密钥，请重新配置')
      }
    },
  }
}

app.setName('帧章')
app.setPath('userData', process.env.FRAMEMARK_DESKTOP_USER_DATA || path.join(app.getPath('appData'), 'FrameMark'))
if(process.platform==='win32')app.setAppUserModelId('com.flyingrtx.framemark.desktop')
let server, window
let unreadCount = 0
let badgeGeneration = 0
let baseDockIconDataUrl = ''
let baseDockIconImage = null
const dockIconPath = path.join(__dirname, '..', 'build', 'icon.png')
const dockBadgeCache = new Map()
function getBaseDockIconImage() {
  if (!baseDockIconImage) baseDockIconImage = nativeImage.createFromPath(dockIconPath)
  return baseDockIconImage
}
function isWindowFocused() {
  return Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() && window.isFocused())
}
async function getBaseDockIconDataUrl() {
  if (baseDockIconDataUrl) return baseDockIconDataUrl
  const bytes = await fs.readFile(dockIconPath)
  baseDockIconDataUrl = `data:image/png;base64,${bytes.toString('base64')}`
  return baseDockIconDataUrl
}
async function runBadgeCanvas(label, baseUrl) {
  const script = `(() => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const size = 256;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, size, size);
      const h = 74;
      const w = ${JSON.stringify(label)}.length > 2 ? 98 : ${JSON.stringify(label)}.length === 2 ? 84 : 74;
      const x = size - 8 - w;
      const y = 8;
      const r = h / 2;
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 3;
      const grad = ctx.createLinearGradient(0, y, 0, y + h);
      grad.addColorStop(0, '#FF453A');
      grad.addColorStop(1, '#FF3B30');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = (${JSON.stringify(label)}.length > 2 ? '700 38px ' : '600 44px ') + '-apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(${JSON.stringify(label)}, x + w / 2, y + h / 2 + 1.5);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('icon load failed'));
    img.src = ${JSON.stringify(baseUrl)};
  }))()`
  if (window && !window.isDestroyed() && !window.webContents.isLoadingMainFrame()) {
    return window.webContents.executeJavaScript(script)
  }
  const helper = new BrowserWindow({
    show: false, width: 1, height: 1, focusable: false, skipTaskbar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  try {
    await helper.loadURL('data:text/html,<!doctype html><meta charset="utf-8">')
    return await helper.webContents.executeJavaScript(script)
  } finally {
    if (!helper.isDestroyed()) helper.destroy()
  }
}
async function applyDarwinDockBadge(label, token) {
  try {
    let icon = dockBadgeCache.get(label)
    if (icon) {
      dockBadgeCache.delete(label)
      dockBadgeCache.set(label, icon)
    } else {
      const baseUrl = await getBaseDockIconDataUrl()
      const pngUrl = await runBadgeCanvas(label, baseUrl)
      icon = nativeImage.createFromDataURL(pngUrl)
      if (!icon.isEmpty()) {
        dockBadgeCache.set(label, icon)
        if (dockBadgeCache.size > 20) dockBadgeCache.delete(dockBadgeCache.keys().next().value)
      }
    }
    if (token === badgeGeneration && icon && !icon.isEmpty()) {
      app.dock?.setIcon(icon)
    }
  } catch (error) {
    console.warn('Dock 角标绘制失败', error.message)
  }
}
function updateUnreadBadge(count) {
  unreadCount = Math.max(0, Number(count) || 0)
  const token = ++badgeGeneration
  if (process.platform === 'darwin') {
    if (unreadCount <= 0) {
      app.dock?.setIcon(getBaseDockIconImage())
    } else {
      const label = unreadCount > 99 ? '99+' : String(unreadCount)
      void applyDarwinDockBadge(label, token)
    }
    return
  }
  app.setBadgeCount(unreadCount > 99 ? 99 : unreadCount)
}
function clearUnreadBadge() {
  if (unreadCount) updateUnreadBadge(0)
}
function recordUnreadNotification() {
  if (isWindowFocused()) return false
  updateUnreadBadge(unreadCount + 1)
  if (process.platform === 'darwin') app.dock?.bounce('informational')
  return true
}
// Only retry an interrupted native close, never a reload or a failed save.
function resumeSettingsClose(current) {
  let closing = false, quitting = false
  const markQuit = () => { quitting = true }
  app.on('before-quit', markQuit)
  current.once('closed', () => app.off('before-quit', markQuit))
  current.on('close', () => { closing = true })
  current.webContents.on('will-prevent-unload', async () => {
    if (!closing && !quitting) return
    const quit = quitting
    closing = quitting = false
    const saved = await current.webContents.executeJavaScript('window.frameMarkSettingsSave').catch(() => false)
    if (saved === true && !current.isDestroyed()) {
      if (quit) app.quit()
      else current.close()
    }
  })
}

async function openWindow(destination) {
  if (window) {
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    clearUnreadBadge()
    if (destination) await window.loadURL(server.origin + destination)
    return
  }
  const backgroundColor = nativeTheme.shouldUseDarkColors ? '#111214' : '#fafafa'
  const titleBar = process.platform === 'darwin' ? {
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 18, y: 22 },
    titleBarOverlay: true,
  } : {}
  const current = new BrowserWindow({ width: 1120, height: 760, minWidth: 900, minHeight: 640, center: true, title: '帧章', backgroundColor, icon:path.join(__dirname,'..','build','icon.png'), show: false, autoHideMenuBar: true, ...titleBar, webPreferences: { zoomFactor: 0.9, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } })
  window = current
  resumeSettingsClose(current)
  current.webContents.setWindowOpenHandler(({ url }) => { const target=new URL(url);if(target.origin===server.origin&&target.pathname.startsWith('/media/'))current.webContents.downloadURL(url);else if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' } })
  current.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== server.origin) { event.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url) } })
  function publishPower() {
    if (current.isDestroyed()) return
    const battery = powerMonitor.isOnBatteryPower()
    void current.webContents.executeJavaScript(
      `window.dispatchEvent(new CustomEvent('framemark-power',{detail:${battery}}))`
    ).catch(() => {})
  }
  current.webContents.on('did-finish-load', publishPower)
  powerMonitor.on('on-battery', publishPower)
  powerMonitor.on('on-ac', publishPower)
  current.once('closed', () => {
    powerMonitor.removeListener('on-battery', publishPower)
    powerMonitor.removeListener('on-ac', publishPower)
  })
  current.once('ready-to-show', () => current.show())
  current.on('focus', clearUnreadBadge)
  current.on('show', clearUnreadBadge)
  current.on('restore', clearUnreadBadge)
  current.once('closed', () => { window = null })
  await current.loadURL(server.origin + (destination || '/'))
}

function notifyVideoCompleted({ id, projectTitle, episodeId, segmentId, shotNumber }) {
  recordUnreadNotification()
  if (!Notification.isSupported()) return
  const details = [projectTitle, shotNumber && `镜头 ${shotNumber}`].filter(Boolean)
  const notification = new Notification({
    id: `video-${id}`,
    title: '视频生成完成',
    body: details.join(' · ') || '快速生成的视频已保存',
  })
  notification.once('click', () => {
    const destination = episodeId && segmentId
      ? `/studio/${encodeURIComponent(episodeId)}?step=shots&segment=${encodeURIComponent(segmentId)}`
      : '/history'
    openWindow(destination).catch(error => console.warn('无法打开视频', error.message))
  })
  notification.once('failed', (_event, error) => console.warn('系统通知发送失败', error))
  notification.show()
}

function notifyAgentCompleted({ chatId, title, summary, status } = {}) {
  const recorded = recordUnreadNotification()
  if (!recorded || !Notification.isSupported()) return
  const notification = new Notification({
    id: `agent-${chatId || 'chat'}-${unreadCount}`,
    title: status === 'FAILED' ? '创作 Agent 处理失败' : '创作 Agent 有新消息',
    body: summary || title || '创作 Agent 已完成处理',
  })
  notification.once('click', () => {
    openWindow().catch(error => console.warn('无法打开创作 Agent', error.message))
  })
  notification.once('failed', (_event, error) => console.warn('系统通知发送失败', error))
  notification.show()
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.whenReady().then(async () => {
    if (process.platform === 'darwin') {
      if (!app.isPackaged) app.dock.setIcon(path.join(__dirname, '..', 'build', 'icon.png'))
      Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu', label: '帧章' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]))
    }
    const directory = process.env.FRAMEMARK_DESKTOP_DATA || path.join(app.getPath('userData'), 'workspace')
    const vault = process.platform === 'darwin'
      ? createLocalCredentials(directory, app.getPath('userData'))
      : createSystemCredentials(directory)
    let port=0
    try { port=JSON.parse(await fs.readFile(path.join(directory,'server.json'),'utf8')).port || 0 } catch {}
    const ffmpeg=app.isPackaged?path.join(process.resourcesPath,process.platform==='win32'?'ffmpeg.exe':'ffmpeg'):require('ffmpeg-static')
    const checkUpdate = app.isPackaged && process.platform === 'win32' && process.arch === 'x64'
      ? () => require('./windows-updates.cjs').checkWindowsUpdate(app.getVersion(), (url, options) => net.fetch(url, options))
      : undefined
    server = await startServer({ directory, staticDirectory: path.join(__dirname, '..', 'dist'), vault, port, ffmpeg, checkUpdate,
      performanceSnapshot: () => app.getAppMetrics().reduce((sum,proc) => ({
        cpu:sum.cpu + proc.cpu.percentCPUUsage, memory:sum.memory + proc.memory.workingSetSize * 1024,
      }),{cpu:0,memory:0}),
      fetchVgenvAlternate: (url, options) => net.fetch(url, { ...options, credentials: 'omit' }),
      fetchPublic: (url, options) => net.fetch(url,options), onVideoCompleted:notifyVideoCompleted, onAgentCompleted:notifyAgentCompleted })
    await fs.writeFile(path.join(directory,'server.json'),JSON.stringify({port:Number(new URL(server.origin).port)}))
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      const allowed = ['fullscreen', 'media', 'clipboard-sanitized-write'].includes(permission)
        && contents === window?.webContents
        && details.isMainFrame
        && URL.canParse(details.requestingUrl)
        && new URL(details.requestingUrl).origin === server.origin
      callback(allowed)
    })
    const activate = () => { openWindow().catch(error => console.warn('无法打开帧章', error.message)) }
    app.on('activate', activate)
    app.on('second-instance', activate)
    await openWindow()
    if (checkUpdate) {
      checkUpdate().then(async update => {
        if (!update.available || !window || window.isDestroyed()) return
        const choice = await dialog.showMessageBox(window, {
          type: 'info', message: '帧章 ' + update.version + ' 已发布',
          buttons: ['前往官网下载', '稍后'], cancelId: 1,
        })
        if (choice.response === 0) await shell.openExternal(update.downloadPage)
      }).catch(() => {}) // Offline startup should stay quiet.
    }
  }).catch(error => { dialog.showErrorBox('帧章启动失败', error.message); app.quit() })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
  // Keep the local API available while a window flushes edits or cancels closing.
  app.on('will-quit', () => server?.close())
}
