const { app, BrowserWindow, session, shell, dialog, Menu, net } = require('electron')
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
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.focus() } })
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
    server = await startServer({ directory, staticDirectory: path.join(__dirname, '..', 'dist'), vault, port, ffmpeg, fetchPublic: (url, options) => net.fetch(url,options) })
    await fs.writeFile(path.join(directory,'server.json'),JSON.stringify({port:Number(new URL(server.origin).port)}))
    await session.defaultSession.cookies.set({ url: server.origin, name: 'framemark_desktop_session', value: server.secret, httpOnly: true, sameSite: 'strict' })
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      const allowed = permission === 'fullscreen'
        && contents === window?.webContents
        && details.isMainFrame
        && URL.canParse(details.requestingUrl)
        && new URL(details.requestingUrl).origin === server.origin
      callback(allowed)
    })
    window = new BrowserWindow({ width: 1120, height: 760, minWidth: 900, minHeight: 640, center: true, title: '帧章', backgroundColor: '#fafafa', icon:path.join(__dirname,'..','build','icon.png'), show: false, autoHideMenuBar: true, webPreferences: { zoomFactor: 0.9, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } })
    window.webContents.setWindowOpenHandler(({ url }) => { const target=new URL(url);if(target.origin===server.origin&&target.pathname.startsWith('/media/'))window.webContents.downloadURL(url);else if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' } })
    window.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== server.origin) { event.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url) } })
    window.once('ready-to-show', () => window.show())
    await window.loadURL(server.origin)
  }).catch(error => { dialog.showErrorBox('帧章启动失败', error.message); app.quit() })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', () => server?.close())
}
