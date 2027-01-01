'use strict';
// Plays the part of Homebridge (real HAP-NodeJS) and of the Eve app (asks for the history and decodes it)
const fs = require('fs');
const os = require('os');
const path = require('path');
const hap = require('@homebridge/hap-nodejs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fakegato-'));
process.on('exit', () => { if (!process.env.GARDER) fs.rmSync(dir, { recursive: true, force: true }); });
const api = { hap, user: { storagePath: () => dir } };
const FakeGatoHistory = require('..')(api);
const { Service } = hap;
const host = os.hostname().split('.')[0];
const T0 = Math.round(Date.now() / 1000) - 90000;
let count = 0;

function create(type, options = {}, services = [new Service.TemperatureSensor('t')], name = 'Acc' + count) {
	const accessory = new hap.Accessory(name, hap.uuid.generate(name + count++));
	accessory.log = { debug() { }, error() { } };
	services.forEach((service) => accessory.addService(service));
	return new FakeGatoHistory(type, accessory, Object.assign({ disableTimer: true }, options));
}
const file = (name) => path.join(dir, host + '_' + name + '_persist.json');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(test) {
	for (let i = 0; i < 200 && !test(); i++) await wait(10);
}
const signature = (history) => {
	const data = Buffer.from(history.service.getCharacteristic('S2R1').value, 'base64');
	return data.subarray(13, 13 + 2 * data[12]).toString('hex');
};
const SIGNED = [0x01, 0x11];
async function read(history, from = 1) {
	const request = Buffer.alloc(8);
	request.writeUInt32LE(from, 2);
	await new Promise((resolve) => history.setCurrentS2W1(request.toString('base64'), resolve));
	const tags = Buffer.from(signature(history), 'hex');
	const entries = [];
	for (;;) {
		const answer = await new Promise((resolve, reject) => history.getCurrentS2R2((err, value) => err ? reject(err) : resolve(value)));
		const data = Buffer.from(answer, 'base64');
		if (data.length < 2) return entries;
		for (let p = 0; p < data.length; p += data[p]) {
			const entry = { number: data.readUInt32LE(p + 1) };
			if (data[p + 9] === 0x81) entry.reference = true;
			else {
				entry.time = data.readInt32LE(p + 5);
				let offset = p + 10;
				for (let i = 0; i < tags.length / 2; i++) {
					if (!(data[p + 9] & (1 << i))) continue;
					const tag = tags[2 * i], length = tags[2 * i + 1];
					if (length === 1) entry[tag.toString(16)] = data[offset];
					if (length === 2) entry[tag.toString(16)] = SIGNED.includes(tag) ? data.readInt16LE(offset) : data.readUInt16LE(offset);
					offset += length;
				}
				entry.left = p + data[p] - offset;
			}
			entries.push(entry);
		}
	}
}
module.exports = { api, hap, Service, create, read, signature, file, wait, until, T0, dir };
