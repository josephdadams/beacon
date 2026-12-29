'use strict'
const { app, Tray, nativeImage } = require('electron')
/// const {autoUpdater} = require('electron-updater');
const { is } = require('electron-util')
const unhandled = require('electron-unhandled')
const debug = require('electron-debug')
const contextMenu = require('electron-context-menu')
const config = require('./config.js')
const util = require('./util.js')
const screens = require('./screens.js')
const API = require('./api.js')

global.tray = undefined

global.DEVICES = []
global.USB_DEVICES = 0

global.io = null

global.COLORS = config.get('colors')
global.SOUNDS = config.get('sounds')

global.sendControlStatus = function () {
	API.sendControlStatus()
}

unhandled()
//debug();
contextMenu()

// Note: Must match `build.appId` in package.json
app.setAppUserModelId(config.get('appUserModelId'))
if (process.platform == 'darwin') {
	app.dock.hide()
}

// Uncomment this before publishing your first version.
// It's commented out as it throws an error if there are no published versions.
// if (!is.development) {
// 	const FOUR_HOURS = 1000 * 60 * 60 * 4;
// 	setInterval(() => {
// 		autoUpdater.checkForUpdates();
// 	}, FOUR_HOURS);
//
// 	autoUpdater.checkForUpdates();
// }

// Prevent multiple instances of the app
if (!app.requestSingleInstanceLock()) {
	app.quit()
}

app.on('second-instance', () => {
	screens.restoreMinimized()
})

app.on('window-all-closed', () => {
	if (!is.macos) {
		app.quit()
	}
})

app.on('activate', () => {
	if (app.isReady()) {
		util.detectScreens()
	}
})

;(async () => {
	await app.whenReady()

	const icon = nativeImage.createFromDataURL(config.get('icon'))
	tray = new Tray(icon.resize({ width: 24, height: 24 }))

	tray.setToolTip('beacon')

	API.start(config.get('apiPort'))

	screens.onChange(() => util.detectScreens())
})()
