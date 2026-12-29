'use strict'

// One beacon window per display.
const path = require('path')
const { app, BrowserWindow, screen } = require('electron')

const WINDOW_SIZE = 300

const windows = new Map() // display id -> { win, loaded }

// Every display seen since launch, in numbering order. Disconnected displays stay in the list,
// so a monitor that sleeps, or is unplugged and plugged back in, gets its old number back.
let knownDisplayIds = []

// The beacon each display should currently be showing, so it can be shown again on a display that comes back.
let beaconForAll = null
const beaconByDisplay = new Map() // display id -> beaconObj, or null if turned off

// The top right corner of the display, below any menu bar or taskbar.
function getWindowBounds(display) {
	const { x, y, width } = display.workArea
	return { x: Math.floor(x + width - WINDOW_SIZE), y, width: WINDOW_SIZE, height: WINDOW_SIZE }
}

function boundsMatch(a, b) {
	return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

function placeWindow(win, display) {
	const bounds = getWindowBounds(display)

	// The first call can come out the wrong size when it moves the window between displays with
	// different scale factors, so check the result and set it once more if needed.
	for (let i = 0; i < 2 && !boundsMatch(win.getBounds(), bounds); i++) {
		win.setBounds(bounds)
	}
}

function createWindow(display) {
	const win = new BrowserWindow({
		webPreferences: {
			nodeIntegration: true,
			contextIsolation: false,
		},
		title: app.name,
		show: false,
		...getWindowBounds(display),
		frame: false,
		transparent: true,
		shadow: false,
		skipTaskbar: windows.size > 0, // one taskbar entry is enough, however many displays there are
	})

	win.setIgnoreMouseEvents(true)
	win.setAlwaysOnTop(true, 'floating', 1)

	win.on('closed', () => {
		if (windows.get(display.id)?.win === win) {
			windows.delete(display.id)
		}
	})

	const loaded = win.loadFile(path.join(__dirname, 'index.html')).catch((error) => {
		if (!win.isDestroyed()) {
			console.log(error)
		}
	})

	windows.set(display.id, { win, loaded })
	send(display.id, 'colors', global.COLORS)

	return win
}

// Messages sent before the page has loaded would be lost, so wait for it. Order is preserved.
function send(displayId, channel, ...args) {
	const entry = windows.get(displayId)
	if (!entry) {
		return
	}

	entry.loaded.then(() => {
		if (!entry.win.isDestroyed()) {
			entry.win.webContents.send(channel, ...args)
		}
	})
}

// Creates, moves and closes windows to match the connected displays.
// Returns the connected display ids in order: the first is screen-1, the second screen-2, etc.
function refresh() {
	const displays = screen.getAllDisplays()

	// Keep what we have if no displays are reported (e.g. all of them are asleep). Closing the last window would quit the app on Windows and Linux.
	if (displays.length > 0) {
		if (knownDisplayIds.length === 0) {
			knownDisplayIds.push(screen.getPrimaryDisplay().id)
		}

		for (const display of displays) {
			if (!knownDisplayIds.includes(display.id)) {
				knownDisplayIds.push(display.id)
			}

			const entry = windows.get(display.id)
			if (entry) {
				placeWindow(entry.win, display)
			} else {
				placeWindow(createWindow(display), display)

				const beaconObj = beaconByDisplay.has(display.id) ? beaconByDisplay.get(display.id) : beaconForAll
				if (beaconObj) {
					deliver(display.id, beaconObj)
				}
			}
		}

		// Only after the new windows exist, so there is always at least one open.
		for (const [displayId, { win }] of [...windows]) {
			if (!displays.some((display) => display.id === displayId)) {
				windows.delete(displayId)
				win.destroy()
			}
		}
	}

	return knownDisplayIds.filter((displayId) => windows.has(displayId))
}

function deliver(displayId, beaconObj) {
	// There is nothing to see when turning a beacon off, so don't bring up a hidden window for it.
	if (beaconObj.beaconType !== 'off') {
		windows.get(displayId)?.win.showInactive()
	}

	send(displayId, 'beacon', beaconObj)
}

function remember(displayId, beaconObj) {
	// Only these stay on screen. Flashes end by themselves and everything else turns the beacon off.
	const lasting = ['set', 'fade'].includes(beaconObj?.beaconType) ? beaconObj : null

	if (!beaconObj || beaconObj.deviceId === 'all') {
		beaconForAll = lasting
		beaconByDisplay.clear()
	} else {
		beaconByDisplay.set(displayId, lasting)
	}
}

module.exports = {
	refresh,

	// Calls back once things settle, as one physical change usually causes several events.
	onChange(callback) {
		let timer = null
		const schedule = () => {
			clearTimeout(timer)
			timer = setTimeout(callback, 500)
		}

		screen.on('display-added', schedule)
		screen.on('display-removed', schedule)
		screen.on('display-metrics-changed', schedule)
	},

	showBeacon(displayId, beaconObj) {
		remember(displayId, beaconObj)
		deliver(displayId, beaconObj)
	},

	// Used when on screen beacons are not allowed.
	hide(displayId) {
		remember(displayId, null)
		windows.get(displayId)?.win.hide()
	},

	// Every window shares the computer's audio output, so only one of them plays the sound.
	playSound(beaconObj, soundObj) {
		const [displayId] = windows.keys()
		send(displayId, 'sound', beaconObj, soundObj)
	},

	restoreMinimized() {
		for (const { win } of windows.values()) {
			if (win.isMinimized()) {
				win.restore()
			}
		}
	},
}
