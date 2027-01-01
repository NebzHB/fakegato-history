'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { api, hap, Service, create, read, signature, file, wait, until, T0, dir } = require('./outils');

const add = (history, ...entries) => entries.forEach((entry, i) => history.addEntry(Object.assign({ time: T0 + i * 600 }, entry)));
const values = (entries, tag) => entries.filter((e) => !e.reference).map((e) => e[tag]);

test('power : no overflow, no negative value turned into a huge one', async () => {
	const h = create('energy', {}, [new Service.Outlet('o')]);
	add(h, { power: 0 }, { power: 60.5 }, { power: 7000 }, { power: -500 });
	assert.deepStrictEqual(values(await read(h), '7'), [0, 605, 65535, 0]);
});

test('light level above 65535 lux is kept at the maximum', async () => {
	const h = create('custom', {}, [new Service.LightSensor('l')]);
	add(h, { lux: 300 }, { lux: 100000 });
	assert.deepStrictEqual(values(await read(h), '30'), [300, 65535]);
});

test('weather : only the received values, rounded, negative temperature', async () => {
	const h = create('weather');
	add(h, { temp: 21 }, { temp: 4.35 }, { temp: -3.5, humidity: 51.2, pressure: 1013.2 });
	const entries = (await read(h)).slice(1);
	assert.deepStrictEqual(entries.slice(1), [
		{ number: 3, time: 600, 1: 435, left: 0 },
		{ number: 4, time: 1200, 1: -350, 2: 5120, 3: 10132, left: 0 }
	]);
	assert.ok(!('2' in entries[0]));
});

test('complete entries are the same as before, byte for byte', async () => {
	const raw = async (type, entry) => {
		const h = create(type);
		add(h, entry, entry);
		h.sendHistory(3);
		const answer = await new Promise((resolve) => h.getCurrentS2R2((err, v) => resolve(v)));
		return Buffer.from(answer, 'base64').toString('hex');
	};
	assert.strictEqual(await raw('weather', { temp: 20, humidity: 50, pressure: 1000 }), '1003000000' + '58020000' + '07' + 'd007' + '8813' + '1027');
	assert.strictEqual(await raw('room', { temp: 20, humidity: 50, ppm: 800 }), '1303000000' + '58020000' + '0f' + 'd007' + '8813' + '2003' + '000000');
	assert.strictEqual(await raw('room2', { temp: 20, humidity: 50, voc: 800 }), '1503000000' + '58020000' + '7f' + 'd007' + '8813' + '2003' + '0054a80f01');
	assert.strictEqual(await raw('thermo', { currentTemp: 20, setTemp: 21, valvePosition: 50 }), '1103000000' + '58020000' + '1f' + 'd007' + '3408' + '32' + '0000');
	assert.strictEqual(await raw('energy', { power: 60 }), '1403000000' + '58020000' + '1f' + '00000000' + '5802' + '00000000');
	assert.strictEqual(await raw('motion', { status: 1 }), '0b03000000' + '58020000' + '02' + '01');
	assert.strictEqual(await raw('door', { status: true }), '0b03000000' + '58020000' + '01' + '01');
	assert.strictEqual(await raw('aqua', { status: 1 }), '0d03000000' + '58020000' + '05' + '01' + '300c');
	assert.strictEqual(await raw('aqua', { status: 0, waterAmount: 1500 }), '1503000000' + '58020000' + '07' + '00' + 'dc050000' + '00000000' + '300c');
});

test('thermo : the valve is left out when it is unknown', async () => {
	const h = create('thermo', {}, [new Service.Thermostat('t')]);
	add(h, { currentTemp: 20, setTemp: 21 }, { currentTemp: 20, setTemp: 21 });
	const entry = (await read(h)).pop();
	assert.strictEqual(entry[1], 2000);
	assert.strictEqual(entry[11], 2100);
	assert.ok(!('10' in entry));
	assert.strictEqual(entry.left, 0);
});

test('a temperature sent to a motion sensor does not add a false "no motion"', async () => {
	const h = create('motion', {}, [new Service.MotionSensor('m')]);
	add(h, { status: 1 }, { temp: 21 }, { humidity: 50 }, { status: 1 }, { status: undefined });
	assert.strictEqual(h.usedMemory, 3); // reference + 2
	assert.deepStrictEqual(values(await read(h), '1c'), [1, 1]);
});

test('false entries left by an older version are not shown as 0', async () => {
	const h = create('motion', {}, [new Service.MotionSensor('m')]);
	add(h, { status: 1 }, { status: 1 }, { status: 1 });
	h.history[3] = { time: T0 + 600 };
	delete h.history[4];
	const entries = await read(h);
	assert.deepStrictEqual(entries.map((e) => e.number), [1, 2, 3, 4]);
	assert.deepStrictEqual(values(entries, '1c'), [1]);
});

test('average : texts are numbers, empty values are ignored', () => {
	const h = create('weather', { disableTimer: false });
	const now = Math.round(Date.now() / 1000);
	h.addEntry({ time: now - 600, temp: '21.5' });
	h.addEntry({ time: now - 300, temp: '21.7', humidity: '' });
	h.addEntry({ time: now - 100, temp: null });
	api.globalFakeGatoTimer.executeCallbacks();
	api.globalFakeGatoTimer.stop();
	assert.strictEqual(h.history[2].temp, 21.6);
	assert.ok(!('humidity' in h.history[2]));
});

test('custom : ppm has its own tag, a value is announced once', async () => {
	const ppm = new Service.AirQualitySensor('q');
	ppm.addCharacteristic(new hap.Characteristic('PPM', 'E863F10B-079E-48FF-8F27-9C2605A29F52', { format: 'uint16', perms: ['pr', 'ev'] }));
	const h = create('custom', {}, [ppm]);
	add(h, { ppm: 800 }, { ppm: 900 });
	assert.strictEqual(signature(h), '0402');
	assert.deepStrictEqual(values(await read(h), '4'), [800, 900]);

	const two = create('custom', {}, [new Service.TemperatureSensor('a', 'a'), new Service.TemperatureSensor('b', 'b'), new Service.MotionSensor('m')]);
	add(two, { temp: 20 }, { motion: 1 }, { temp: 21 });
	assert.strictEqual(signature(two), '01021c01');
	assert.deepStrictEqual(values(await read(two), '1'), [2000, undefined, 2100]);
});

test('custom : leak sensor, alone or with a temperature', async () => {
	const alone = create('custom', {}, [new Service.LeakSensor('l')]);
	add(alone, { leak: 0 }, { leak: 1 }, { leak: 0 });
	assert.strictEqual(signature(alone), '2d01');
	assert.deepStrictEqual(values(await read(alone), '2d'), [0, 1, 0]);

	const both = create('custom', {}, [new Service.LeakSensor('l'), new Service.TemperatureSensor('t')]);
	add(both, { leak: 1 }, { temp: 20, leak: 1 });
	assert.strictEqual(signature(both), '01022d01');
	assert.deepStrictEqual((await read(both)).pop(), { number: 3, time: 600, 1: 2000, '2d': 1, left: 0 });
});

test('full memory : an old number starts from the oldest entry', async () => {
	const h = create('door', { size: 20 }, [new Service.ContactSensor('c')]);
	for (let i = 1; i <= 50; i++) h.addEntry({ time: T0 + i * 100, status: i % 2 });
	for (const from of [0, 1, 10, 32, 33]) {
		const entries = await read(h, from);
		assert.deepStrictEqual(entries.map((e) => e.number), Array.from({ length: 20 }, (x, i) => 33 + i), 'from ' + from);
		const times = entries.filter((e) => !e.reference).map((e) => e.time);
		assert.deepStrictEqual(times, [...times].sort((a, b) => a - b));
	}
	assert.strictEqual((await read(h, 51))[0].number, 51);
});

test('restart : the first entry asked by Eve is not lost', async () => {
	const options = { storage: 'fs', path: dir, saveMinutes: 0 };
	const h = create('door', options, [new Service.ContactSensor('c')], 'Restart');
	await until(() => h.isHistoryLoaded());
	add(h, { status: 1 }, { status: 0 });
	await until(() => fs.existsSync(file('Restart')) && fs.readFileSync(file('Restart'), 'utf8').includes('"lastEntry":3'));
	const again = create('door', options, [new Service.ContactSensor('c')], 'Restart');
	await until(() => again.isHistoryLoaded());
	again.addEntry({ time: T0 + 1800, status: 1 });
	assert.deepStrictEqual(await read(again, 4), [{ number: 4, time: 1800, 6: 1, left: 0 }]); // what Eve doesn't have yet
	assert.ok((await read(again, 0))[0].reference); // a new Eve still gets the reference time first
});

for (const [name, content] of [['empty', ''], ['cut', '{"firstEntry":0,"lastE'], ['incomplete', '{}'], ['null', 'null'], ['wrong', '{"firstEntry":0,"lastEntry":"x","usedMemory":1,"refTime":1,"history":[]}']])
	test('unusable file (' + name + ') : the history starts again', async () => {
		fs.writeFileSync(file('Bad' + name), content);
		const h = create('door', { storage: 'fs', path: dir, saveMinutes: 0 }, [new Service.ContactSensor('c')], 'Bad' + name);
		add(h, { status: 1 }, { status: 0 }); // before the end of the loading
		await until(() => h.isHistoryLoaded());
		assert.deepStrictEqual(values(await read(h), '6'), [1, 0]);
		await until(() => fs.readFileSync(file('Bad' + name), 'utf8').includes('"lastEntry":3'));
		assert.strictEqual(JSON.parse(fs.readFileSync(file('Bad' + name))).history.length, 4);
	});

test('restart : the history is announced at once, without waiting for an entry', async () => {
	for (const size of [100, 4]) { // not full, then full
		const name = 'announced' + size;
		const first = create('thermo', { storage: 'fs', path: dir, filename: name + '.json', size, saveMinutes: 0 });
		await until(() => first.isHistoryLoaded());
		for (let i = 0; i < 6; i++) first.addEntry({ time: T0 + i * 600, currentTemp: 20 + i, setTemp: 19, valvePosition: 50 });
		const status = first.service.getCharacteristic('S2R1').value;
		await until(() => fs.existsSync(path.join(dir, name + '.json')) && JSON.parse(fs.readFileSync(path.join(dir, name + '.json'))).lastEntry === first.lastEntry);
		const second = create('thermo', { storage: 'fs', path: dir, filename: name + '.json', size, saveMinutes: 0 });
		await until(() => second.isHistoryLoaded());
		assert.equal(second.service.getCharacteristic('S2R1').value, status);
		assert.deepEqual(await read(second), await read(first));
	}
});

test('restart : nothing is announced for a new history', async () => {
	const history = create('weather', { storage: 'fs', path: dir, filename: 'newone.json' });
	await until(() => history.isHistoryLoaded());
	assert.ok(!history.service.getCharacteristic('S2R1').value);
});

test('saves are grouped, and read again', async () => {
	const h = create('door', { storage: 'fs', path: dir, saveMinutes: 0.005 }, [new Service.ContactSensor('c')], 'Grouped');
	await until(() => h.isHistoryLoaded());
	let writes = 0;
	const storage = api.globalFakeGatoSafeStorage, write = storage._writeFile;
	storage._writeFile = function () { writes++; return write.apply(this, arguments); };
	add(h, { status: 1 }, { status: 0 }, { status: 1 });
	assert.ok(!fs.existsSync(file('Grouped')));
	await until(() => fs.existsSync(file('Grouped')));
	await wait(400);
	storage._writeFile = write;
	assert.strictEqual(writes, 1);
	const again = create('door', { storage: 'fs', path: dir }, [new Service.ContactSensor('c')], 'Grouped');
	await until(() => again.isHistoryLoaded());
	assert.deepStrictEqual(again.history, h.history);
	assert.ok(!fs.readdirSync(dir).some((name) => name.endsWith('.tmp')));
});

test('a name with a / is saved, cleaning removes the file and the waiting save', async () => {
	const h = create('door', { storage: 'fs', path: dir, saveMinutes: 0 }, [new Service.ContactSensor('c')], 'Porte / cave');
	await until(() => h.isHistoryLoaded());
	add(h, { status: 1 });
	await until(() => fs.existsSync(file('Porte _ cave')));
	assert.ok(fs.existsSync(file('Porte _ cave')));
	h.saveMinutes = 0.001;
	h.addEntry({ time: T0 + 600, status: 0 });
	h.cleanPersist();
	await wait(200);
	assert.ok(!fs.existsSync(file('Porte _ cave')));
});

test('what is waiting is saved when the process stops', () => {
	const script = `const o = require(${JSON.stringify(path.join(__dirname, 'outils.js'))});
		const h = o.create('door', { storage: 'fs', path: o.dir }, [new o.Service.ContactSensor('c')], 'Stop');
		o.until(() => h.isHistoryLoaded()).then(() => { h.addEntry({ time: o.T0, status: 1 }); console.log(require('fs').existsSync(o.file('Stop')) + '|' + o.file('Stop')); process.exit(0); });`;
	const { stdout } = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: Object.assign({}, process.env, { GARDER: '1' }) });
	const [before, saved] = stdout.trim().split('\n').pop().split('|');
	assert.strictEqual(before, 'false');
	assert.strictEqual(JSON.parse(fs.readFileSync(saved)).history[2].status, 1);
	fs.rmSync(path.dirname(saved), { recursive: true });
});
