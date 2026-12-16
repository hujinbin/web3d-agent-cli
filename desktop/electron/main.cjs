const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const path = require('node:path');

// 应用显示名（窗口标题、任务栏与系统对话框）
app.setName('Verin');

const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173';

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: 'Verin · 项目与对话',
    // 无边框窗口：标题栏、菜单和窗口按钮由渲染层自绘
    frame: false,
    backgroundColor: '#edf1f7',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (process.env.NODE_ENV === 'production' || !process.env.VITE_DEV_SERVER_URL) {
    window.loadFile(path.join(__dirname, '../dist/index.html'));
  } else {
    window.loadURL(devUrl);
  }
}

ipcMain.handle('choose-directory', async () => {
  const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
  return result.canceled ? null : result.filePaths[0] || null;
});

// 自绘标题栏的窗口控制
function windowOf(event) {
  return BrowserWindow.fromWebContents(event.sender);
}

ipcMain.on('window:minimize', (event) => windowOf(event)?.minimize());
ipcMain.on('window:toggle-maximize', (event) => {
  const target = windowOf(event);
  if (!target) return;
  if (target.isMaximized()) target.unmaximize();
  else target.maximize();
});
ipcMain.on('window:close', (event) => windowOf(event)?.close());

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
