'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { api, Service, create, T0 } = require('./outils');

// Plays a scenario with a simulated clock : [minute, entry] or [minute] for the 10 minutes timer
function play(t, type, steps, options = {}, services = [new Service.Outlet('o')]) {
	t.mock.timers.enable({ apis: ['Date'], now: T0 * 1000 });
	const history = create(type, Object.assign({ disableTimer: false }, options), services);
	for (const [minute, entry] of steps) {
		t.mock.timers.setTime((T0 + minute * 60) * 1000);
		if (entry) history.addEntry(Object.assign({ time: T0 + minute * 60 }, entry));
		else api.globalFakeGatoTimer.getSubscriber(history).previousAvrg = api.globalFakeGatoTimer.getSubscriber(history).callback({
			backLog: api.globalFakeGatoTimer.getSubscriber(history).backLog,
			previousAvrg: api.globalFakeGatoTimer.getSubscriber(history).previousAvrg,
			timer: api.globalFakeGatoTimer, immediate: false
		});
	}
	api.globalFakeGatoTimer.stop();
	return history.history.slice(2);
}
const power = (entries) => entries.map((e) => e.power);

test('power : each value counts for its duration, even if only the changes are sent', (t) => {
	assert.deepStrictEqual(power(play(t, 'energy', [
		[0, { power: 0 }], [10],
		[10, { power: 2000 }], [19, { power: 0 }], [20], // 2000 W during 9 minutes
		[29, { power: 2000 }], [30], // 1 minute
		[31, { power: 0 }], [40], // 1 minute
		[50], // nothing received
		[50, { power: 2000 }], [60], [69, { power: 0 }], [70]
	])), [0, 1800, 200, 200, 0, 2000, 1800]);
});

test('nothing received : the last value is repeated, not the last average', (t) => {
	assert.deepStrictEqual(power(play(t, 'energy', [[0, { power: 1000 }], [5, { power: 100 }], [10], [20], [30]])), [550, 100, 100]);
});

test('disableRepeatLastData : nothing is added nor carried over', (t) => {
	assert.deepStrictEqual(power(play(t, 'energy', [[0, { power: 1000 }], [10], [20], [28, { power: 50 }], [30]], { disableRepeatLastData: true })), [1000, 50]);
});

test('regular values give the same average as before', (t) => {
	assert.strictEqual(play(t, 'weather', [[0, { temp: 20 }], [2, { temp: 21 }], [4, { temp: 22 }], [6, { temp: 23 }], [8, { temp: 24 }], [10]])[0].temp, 22);
});

test('each value has its own average, a missing one stays missing', (t) => {
	const entries = play(t, 'weather', [[0, { temp: 20 }], [5, { temp: 22 }], [10], [15, { humidity: 50 }], [20]]);
	assert.strictEqual(entries[0].temp, 21);
	assert.ok(!('humidity' in entries[0]));
	assert.strictEqual(entries[1].temp, 22);
	assert.strictEqual(entries[1].humidity, 50);
});

test('value received at the very moment of the timer', (t) => {
	assert.deepStrictEqual(power(play(t, 'energy', [[10, { power: 300 }], [10]])), [300]);
});

test('clock changes : no absurd value', (t) => {
	for (const entry of play(t, 'energy', [[1000, { power: 100 }], [1010], [20, { power: 200 }], [30], [40], [90000, { power: 300 }], [90010]]))
		assert.ok(entry.power >= 100 && entry.power <= 300, String(entry.power));
});

test('custom : a state is added at once and repeated, the measures are averaged', (t) => {
	const entries = play(t, 'custom', [[0, { temp: 20, motion: 1 }], [4, { temp: 22, motion: 0 }], [8, { motion: 1 }], [10], [12, { humidity: 50 }], [20]], {},
		[new Service.TemperatureSensor('t'), new Service.HumiditySensor('h'), new Service.MotionSensor('m')]);
	assert.deepStrictEqual(entries.map((e) => [e.motion, e.temp, e.humidity]), [
		[1, undefined, undefined], [0, undefined, undefined], [1, undefined, undefined], [1, 21.2, undefined], [1, 22, 50]
	]);
});

test('custom : states alone are repeated, unless disabled', (t) => {
	const services = () => [new Service.ContactSensor('c'), new Service.MotionSensor('m')];
	const steps = [[0, { contact: 1 }], [1, { motion: 0 }], [10], [20]];
	assert.deepStrictEqual(play(t, 'custom', steps, {}, services()).map((e) => [e.contact, e.motion]), [[1, undefined], [undefined, 0], [1, 0], [1, 0]]);
	t.mock.timers.reset();
	assert.strictEqual(play(t, 'custom', steps, { disableRepeatLastData: true }, services()).length, 2);
});

test('thermo : goes through the timer, and is repeated', (t) => {
	const entries = play(t, 'thermo', [[0, { currentTemp: 20 }], [0, { setTemp: 21 }], [5, { currentTemp: 22 }], [10], [20]], {}, [new Service.Thermostat('t')]);
	assert.deepStrictEqual(entries.map((e) => [e.currentTemp, e.setTemp]), [[21, 21], [22, 21]]);
});
