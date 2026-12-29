'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

// util.js reads config via require('./config.js'), which is backed by electron-store
// and reads/writes a real file on disk. Stub it out so tests are deterministic and
// don't depend on (or mutate) whatever is currently persisted on this machine.
const configPath = require.resolve('../config.js')
require.cache[configPath] = {
	id: configPath,
	filename: configPath,
	loaded: true,
	exports: {
		get(key) {
			return { allowControl: true }[key]
		},
	},
}

// useLuxafor's custom-color branch calls a bare `rgbToHex` that isn't defined anywhere
// in this codebase (a pre-existing, separate bug from the one under test here). Stub it
// on the global object so tests exercising that branch don't crash with a ReferenceError.
global.rgbToHex = (r, g, b) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`

const util = require('../util.js')

function makeLuxaforDevice(calls) {
	return {
		deviceId: 'luxafor-1',
		deviceType: 'luxafor',
		color: (...args) => calls.push(['color', ...args]),
		fadeTo: (...args) => calls.push(['fadeTo', ...args]),
		flash: (...args) => calls.push(['flash', ...args]),
		off: (...args) => calls.push(['off', ...args]),
	}
}

function makeBlink1Device(calls) {
	return {
		deviceId: 'blink1-1',
		deviceType: 'blink1',
		setRGB: (...args) => calls.push(['setRGB', ...args]),
		fadeToRGB: (...args) => calls.push(['fadeToRGB', ...args]),
		writePatternLine: (...args) => calls.push(['writePatternLine', ...args]),
		playLoop: (...args) => calls.push(['playLoop', ...args]),
		off: (...args) => calls.push(['off', ...args]),
	}
}

function makeBusylightDevice(calls) {
	return {
		deviceId: 'busylight-1',
		deviceType: 'busylight',
		light: (...args) => calls.push(['light', ...args]),
		pulse: (...args) => calls.push(['pulse', ...args]),
		off: () => {},
	}
}

test.beforeEach(() => {
	global.COLORS = [{ id: 'red', label: 'Red', r: 255, g: 0, b: 0, hex: '#ff0000' }]
	global.io = { sockets: { emit: () => {} } }
})

test('engageBeacon does not leak per-device mutations across devices when targeting "all"', () => {
	const luxaforCalls = []
	const blinkCalls = []

	global.DEVICES = [makeLuxaforDevice(luxaforCalls), makeBlink1Device(blinkCalls)]

	// No speed given: useLuxafor defaults its own speed to 20. Before per-device
	// beaconObj copies were introduced, that 20 leaked into blink1's copy, which then
	// inverted it (255 - 20 = 235) instead of applying its own uninverted default of 20.
	util.engageBeacon({ deviceId: 'all', beaconType: 'fade', color: 'red' })

	assert.deepEqual(luxaforCalls, [['fadeTo', 'red', 20, 255]])
	assert.deepEqual(blinkCalls, [['fadeToRGB', 20, 255, 0, 0]])
})

test('useLuxafor converts color_r/color_g/color_b to a hex string when color is "custom"', () => {
	const luxaforCalls = []

	global.DEVICES = [makeLuxaforDevice(luxaforCalls)]

	util.engageBeacon({
		deviceId: 'luxafor-1',
		beaconType: 'set',
		color: 'custom',
		color_r: 10,
		color_g: 128,
		color_b: 255,
	})

	assert.deepEqual(luxaforCalls, [['color', '#0a80ff', 255]])
})

test('useLuxafor uses hex directly when color is "custom" and hex is given', () => {
	const luxaforCalls = []

	global.DEVICES = [makeLuxaforDevice(luxaforCalls)]

	util.engageBeacon({
		deviceId: 'luxafor-1',
		beaconType: 'set',
		color: 'custom',
		hex: '#abcdef',
	})

	assert.deepEqual(luxaforCalls, [['color', '#abcdef', 255]])
})

test('useBlink uses color_r/color_g/color_b directly when color is "custom"', () => {
	const blinkCalls = []

	global.DEVICES = [makeBlink1Device(blinkCalls)]

	util.engageBeacon({
		deviceId: 'blink1-1',
		beaconType: 'set',
		color: 'custom',
		color_r: 10,
		color_g: 20,
		color_b: 30,
	})

	assert.deepEqual(blinkCalls, [['setRGB', 10, 20, 30]])
})

test('useBlink converts hex to rgb when color is "custom" and hex is given', () => {
	const blinkCalls = []

	global.DEVICES = [makeBlink1Device(blinkCalls)]

	util.engageBeacon({
		deviceId: 'blink1-1',
		beaconType: 'set',
		color: 'custom',
		hex: '#0080ff',
	})

	assert.deepEqual(blinkCalls, [['setRGB', 0, 128, 255]])
})

test('notifyBeaconUsage reports the beaconObj actually applied to each device, not a shared/mutated one', () => {
	const luxaforCalls = []
	const blinkCalls = []
	const emitted = []

	global.DEVICES = [makeLuxaforDevice(luxaforCalls), makeBlink1Device(blinkCalls)]
	global.io = { sockets: { emit: (event, payload) => emitted.push({ event, payload }) } }

	util.engageBeacon({ deviceId: 'all', beaconType: 'fade', color: 'red' })

	assert.equal(emitted.length, 2)

	assert.equal(emitted[0].event, 'beacon_usage')
	assert.equal(emitted[0].payload.deviceId, 'luxafor-1')
	assert.equal(emitted[0].payload.beaconObj.speed, 20)

	assert.equal(emitted[1].event, 'beacon_usage')
	assert.equal(emitted[1].payload.deviceId, 'blink1-1')
	assert.equal(emitted[1].payload.beaconObj.speed, 20)
})

test('useLuxafor converts a custom color whose r channel is 0 instead of leaving color as "custom"', () => {
	const luxaforCalls = []

	global.DEVICES = [makeLuxaforDevice(luxaforCalls)]

	// r: 0 is a valid channel value but is falsy, so a `color_r && ...` guard would
	// skip the conversion entirely and pass the literal string 'custom' to the device.
	util.engageBeacon({
		deviceId: 'all',
		beaconType: 'set',
		color: 'custom',
		color_r: 0,
		color_g: 128,
		color_b: 255,
	})

	assert.deepEqual(luxaforCalls, [['color', '#0080ff', 255]])
})

test('useBlink builds a custom color whose r channel is 0 instead of leaving colorObj empty', () => {
	const blinkCalls = []

	global.DEVICES = [makeBlink1Device(blinkCalls)]

	util.engageBeacon({
		deviceId: 'all',
		beaconType: 'set',
		color: 'custom',
		color_r: 0,
		color_g: 128,
		color_b: 255,
	})

	assert.deepEqual(blinkCalls, [['setRGB', 0, 128, 255]])
})

test('useBusylight uses the name of a listed color and the hex value of a custom one', () => {
	const colors = [
		[{ color: 'red' }, 'red', '#ff0000'],
		[{ color: 'custom', color_r: 0, color_g: 128, color_b: 255 }, '#0080ff', '#0080ff'],
		[{ color: 'custom', hex: '#0080ff' }, '#0080ff', '#0080ff'],
	]

	for (const [color, light, pulse] of colors) {
		const calls = []
		global.DEVICES = [makeBusylightDevice(calls)]

		util.engageBeacon({ deviceId: 'busylight-1', beaconType: 'set', ...color })
		util.engageBeacon({ deviceId: 'busylight-1', beaconType: 'fade', ...color })
		util.engageBeacon({ deviceId: 'busylight-1', beaconType: 'flash', speed: 50, repeat: 0.001, ...color })

		assert.deepEqual(calls, [
			['light', light],
			['light', light],
			['pulse', [pulse], 50],
		])
	}
})
