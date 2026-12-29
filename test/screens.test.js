'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

// Replace electron and the config file with fakes, so display changes can be simulated without a real display.
const settings = { allowControl: true, allowSounds: true, allowOnScreenBeacon: true }
const windows = []
const listeners = {}
let displays = []

class FakeWindow {
	constructor({ x, y, width, height }) {
		Object.assign(this, { bounds: { x, y, width, height }, sent: [], visible: false, destroyed: false, handlers: {} })
		this.webContents = { send: (channel, ...args) => this.sent.push([channel, ...args]) }
		windows.push(this)
	}
	setIgnoreMouseEvents() {}
	setAlwaysOnTop() {}
	on(event, handler) {
		this.handlers[event] = handler
	}
	loadFile() {
		return Promise.resolve()
	}
	getBounds() {
		return this.bounds
	}
	setBounds(bounds) {
		this.bounds = bounds
	}
	showInactive() {
		this.visible = true
	}
	hide() {
		this.visible = false
	}
	isDestroyed() {
		return this.destroyed
	}
	destroy() {
		this.destroyed = true
		this.handlers.closed()
		assert.ok(openWindows().length > 0, 'closing the last window would quit the app on Windows and Linux')
	}
}

function stub(id, exports) {
	require.cache[id] = { id, filename: id, loaded: true, exports }
}

stub(require.resolve('electron'), {
	app: { name: 'beacon' },
	BrowserWindow: FakeWindow,
	screen: {
		getAllDisplays: () => displays,
		getPrimaryDisplay: () => displays.find((display) => display.primary) || displays[0],
		on: (event, handler) => (listeners[event] = handler),
	},
})
stub(require.resolve('../config.js'), { get: (key) => settings[key] })

const openWindows = () => windows.filter((win) => !win.destroyed)
const windowAt = (x) => openWindows().find((win) => win.bounds.x === x)
const settle = () => new Promise((resolve) => setImmediate(resolve))
const deviceIds = () => util.getDevices().map((device) => device.deviceId)

async function setDisplays(...next) {
	displays = next
	util.detectScreens()
	await settle()
}

async function send(beaconObj) {
	util.engageBeacon(beaconObj)
	util.playSound(beaconObj)
	await settle()
}

// The color each window was last told to show, or null if it was told nothing or turned off.
function colorOf(win) {
	const last = win.sent.filter(([channel]) => channel === 'beacon').at(-1)
	return last && last[1].beaconType === 'set' ? last[1].color : null
}

const LEFT = { id: 10, workArea: { x: -1000, y: 0, width: 1000, height: 800 } }
const MAIN = { id: 20, primary: true, workArea: { x: 0, y: 25, width: 1920, height: 1055 } }
const RIGHT = { id: 30, workArea: { x: 1920, y: 0, width: 1280, height: 720 } }
const LEFT_X = -300
const MAIN_X = 1620
const RIGHT_X = 2900

let util

test.beforeEach(() => {
	// Load fresh copies, as after an app launch.
	delete require.cache[require.resolve('../screens.js')]
	delete require.cache[require.resolve('../util.js')]
	util = require('../util.js')

	windows.length = 0
	settings.allowOnScreenBeacon = true
	global.DEVICES = []
	global.COLORS = [{ id: 'red', hex: '#ff0000' }]
	global.SOUNDS = [{ id: 'single', file: 'single.mp3' }]
	global.io = null
})

test('a single display has one window in its top right corner', async () => {
	await setDisplays(MAIN)

	assert.deepEqual(deviceIds(), ['all', 'screen-1'])
	assert.equal(openWindows().length, 1)
	assert.deepEqual(openWindows()[0].bounds, { x: MAIN_X, y: 25, width: 300, height: 300 })
	assert.equal(openWindows()[0].visible, false)
})

test('"all" shows on every display and "screen-N" on just that one, with the primary display first', async () => {
	await setDisplays(LEFT, MAIN, RIGHT)
	assert.deepEqual(deviceIds(), ['all', 'screen-1', 'screen-2', 'screen-3'])

	await send({ deviceId: 'all', beaconType: 'set', color: 'red' })
	assert.deepEqual(openWindows().map(colorOf), ['red', 'red', 'red'])

	await send({ deviceId: 'screen-1', beaconType: 'set', color: 'green' })
	assert.equal(colorOf(windowAt(MAIN_X)), 'green')
	assert.equal(colorOf(windowAt(LEFT_X)), 'red')
	assert.equal(colorOf(windowAt(RIGHT_X)), 'red')
})

test('a sound plays once, however many displays there are', async () => {
	await setDisplays(LEFT, MAIN, RIGHT)
	const soundsSent = () => windows.flatMap((win) => win.sent).filter(([channel]) => channel === 'sound').length

	await send({ deviceId: 'all', beaconType: 'set', playSound: true, soundId: 'single' })
	assert.equal(soundsSent(), 1)

	await send({ deviceId: 'screen-3', beaconType: 'sound', soundId: 'single' })
	assert.equal(soundsSent(), 2)
})

test('a display that comes back keeps its number and gets its beacon back', async () => {
	await setDisplays(MAIN, LEFT, RIGHT)
	await send({ deviceId: 'all', beaconType: 'set', color: 'red' })
	await send({ deviceId: 'screen-2', beaconType: 'set', color: 'green' })

	await setDisplays(MAIN, RIGHT)
	assert.deepEqual(deviceIds(), ['all', 'screen-1', 'screen-2'])
	assert.equal(windowAt(LEFT_X), undefined)

	await setDisplays(RIGHT, LEFT, MAIN)
	assert.equal(colorOf(windowAt(LEFT_X)), 'green')

	await send({ deviceId: 'screen-2', beaconType: 'set', color: 'blue' })
	assert.equal(colorOf(windowAt(LEFT_X)), 'blue')
})

test('a beacon turned off while a display is away stays off when it comes back', async () => {
	await setDisplays(MAIN, RIGHT)
	await send({ deviceId: 'screen-2', beaconType: 'set', color: 'red' })
	await setDisplays(MAIN)
	await send({ deviceId: 'all', beaconType: 'off' })
	await setDisplays(MAIN, RIGHT)

	assert.equal(colorOf(windowAt(RIGHT_X)), null)
	assert.equal(windowAt(RIGHT_X).visible, false)
})

test('windows follow displays that move or change size, and are not recreated', async () => {
	await setDisplays(MAIN, RIGHT)
	const before = openWindows()
	await setDisplays(MAIN, { ...RIGHT, workArea: { x: -640, y: 100, width: 640, height: 480 } })

	assert.deepEqual(openWindows(), before)
	assert.deepEqual(before[1].bounds, { x: -300, y: 100, width: 300, height: 300 })
})

test('one window always stays open while displays are replaced or all asleep', async () => {
	await setDisplays(MAIN)
	await setDisplays()
	assert.deepEqual(deviceIds(), ['all', 'screen-1'])

	await setDisplays(RIGHT) // FakeWindow.destroy checks that another window is open
	assert.deepEqual(deviceIds(), ['all', 'screen-1'])
	assert.equal(openWindows().length, 1)
})

test('display changes do not touch USB devices or duplicate screens', async () => {
	const usb = { deviceId: 'luxafor-1', deviceType: 'luxafor', deviceName: 'Luxafor 1' }
	global.DEVICES = [usb]
	await setDisplays(MAIN)
	await setDisplays(MAIN)

	assert.deepEqual(deviceIds(), ['all', 'screen-1', 'luxafor-1'])
	assert.equal(global.DEVICES[1], usb)
})

test('windows are hidden when on screen beacons are not allowed', async () => {
	await setDisplays(MAIN, RIGHT)
	await send({ deviceId: 'all', beaconType: 'set', color: 'red' })
	assert.ok(openWindows().every((win) => win.visible))

	settings.allowOnScreenBeacon = false
	await send({ deviceId: 'all', beaconType: 'set', color: 'red' })
	assert.ok(openWindows().every((win) => !win.visible))

	await setDisplays(MAIN, LEFT)
	assert.equal(windowAt(LEFT_X).visible, false)
})

test('a burst of display events causes one update', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] })
	let calls = 0
	require('../screens.js').onChange(() => calls++)

	listeners['display-removed']()
	listeners['display-added']()
	listeners['display-metrics-changed']()
	assert.equal(calls, 0)

	t.mock.timers.tick(500)
	assert.equal(calls, 1)
})
