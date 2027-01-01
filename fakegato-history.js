/*jshint esversion: 6,node: true,-W041: false */
'use strict';

const Format = require('util').format;
const FakeGatoTimer = require('./fakegato-timer').FakeGatoTimer;
const FakeGatoStorage = require('./fakegato-storage').FakeGatoStorage;

const EPOCH_OFFSET = 978307200;

const TYPE_ENERGY = 'energy',
	TYPE_ROOM = 'room',
	TYPE_ROOM2 = 'room2',
	TYPE_WEATHER = 'weather',
	TYPE_DOOR = 'door',
	TYPE_MOTION = 'motion',
	TYPE_SWITCH = 'switch',
	TYPE_THERMO = 'thermo',
	TYPE_AQUA = 'aqua',
	TYPE_CUSTOM = 'custom';

var homebridge;
var Characteristic, Service, Formats, Perms;

module.exports = function (pHomebridge) {
	if (pHomebridge && !homebridge) {
		homebridge = pHomebridge;
		Characteristic = homebridge.hap.Characteristic;
		Service = homebridge.hap.Service;
		Formats = homebridge.hap.Formats;
		Perms = homebridge.hap.Perms;
	}


	var hexToBase64 = function (val) {
		return Buffer.from(('' + val).replace(/[^0-9A-F]/ig, ''), 'hex').toString('base64');
	},
		base64ToHex = function (val) {
			if (!val)
				return val;
			return Buffer.from(val, 'base64').toString('hex');
		},
		swap16 = function (val) {
			return ((val & 0xFF) << 8)
				| ((val >>> 8) & 0xFF);
		},
		swap32 = function (val) {
			return ((val & 0xFF) << 24)
				| ((val & 0xFF00) << 8)
				| ((val >>> 8) & 0xFF00)
				| ((val >>> 24) & 0xFF);
		},
		hexToHPA = function (val) { //unused
			return parseInt(swap16(val), 10);
		},
		hPAtoHex = function (val) { //unused
			return swap16(Math.round(val)).toString(16);
		},
		numToHex = function (val, len) {
			var s = Number(val >>> 0).toString(16);
			if (s.length % 2 != 0) {
				s = '0' + s;
			}
			if (len) {
				return ('0000000000000' + s).slice(-1 * len);
			}
			return s;
		},
		ucfirst = function (val) {
			return val.charAt(0).toUpperCase() + val.substr(1);
		},
		precisionRound = function (number, precision) {
			var factor = Math.pow(10, precision);
			return Math.round(number * factor) / factor;
		},
		toNumber = function (val) { // undefined when there is no usable value
			if (val === undefined || val === null || val === '') return undefined;
			val = Number(val);
			return Number.isFinite(val) ? val : undefined;
		},
		encode = function (val, factor, bytes, signed) { // little-endian hex, kept within what the field can hold (no overflow)
			var bits = bytes * 8;
			var min = signed ? -Math.pow(2, bits - 1) : 0;
			var max = Math.pow(2, signed ? bits - 1 : bits) - 1;
			val = Math.min(max, Math.max(min, Math.round(precisionRound((toNumber(val) || 0) * factor, 6))));
			switch (bytes) {
				case 1: return numToHex(val & 0xFF, 2);
				case 2: return numToHex(swap16(val), 4);
				default: return numToHex(swap32(val), 8);
			}
		};

	// Values of each type, in the order of its signature. bit: position in the mask that tells Eve which values the entry holds
	const FIELDS = {
		[TYPE_WEATHER]: [
			{ entry: 'temp', bit: 0x01, factor: 100, bytes: 2, signed: true },
			{ entry: 'humidity', bit: 0x02, factor: 100, bytes: 2 },
			{ entry: 'pressure', bit: 0x04, factor: 10, bytes: 2 }
		],
		[TYPE_ROOM]: [
			{ entry: 'temp', bit: 0x01, factor: 100, bytes: 2, signed: true },
			{ entry: 'humidity', bit: 0x02, factor: 100, bytes: 2 },
			{ entry: 'ppm', bit: 0x04, factor: 1, bytes: 2 }
		],
		[TYPE_ROOM2]: [
			{ entry: 'temp', bit: 0x01, factor: 100, bytes: 2, signed: true },
			{ entry: 'humidity', bit: 0x02, factor: 100, bytes: 2 },
			{ entry: 'voc', bit: 0x04, factor: 1, bytes: 2 }
		],
		[TYPE_THERMO]: [
			{ entry: 'currentTemp', bit: 0x01, factor: 100, bytes: 2, signed: true },
			{ entry: 'setTemp', bit: 0x02, factor: 100, bytes: 2, signed: true },
			{ entry: 'valvePosition', bit: 0x04, factor: 1, bytes: 1 }
		],
		[TYPE_ENERGY]: [{ entry: 'power' }],
		[TYPE_DOOR]: [{ entry: 'status' }],
		[TYPE_MOTION]: [{ entry: 'status' }],
		[TYPE_SWITCH]: [{ entry: 'status' }],
		[TYPE_AQUA]: [{ entry: 'status' }, { entry: 'waterAmount' }]
	};
	// Values that are states, when they are averaged with others (custom type)
	const STATES = ['status', 'contact', 'motion', 'leak'];
	// Fixed end of the entries of these types, always sent (bits of the mask, bytes)
	const TAILS = {
		[TYPE_WEATHER]: [0x00, ''],
		[TYPE_ROOM]: [0x08, '000000'],
		[TYPE_ROOM2]: [0x78, '0054a80f01'],
		[TYPE_THERMO]: [0x18, '0000']
	};

	class S2R1Characteristic extends Characteristic {
		constructor() {
			super('S2R1', S2R1Characteristic.UUID);
			this.setProps({
				format: Formats.DATA,
				perms: [
					Perms.PAIRED_READ, Perms.NOTIFY, Perms.HIDDEN
				]
			});
		}
	}

	S2R1Characteristic.UUID = 'E863F116-079E-48FF-8F27-9C2605A29F52';

	class S2R2Characteristic extends Characteristic {
		constructor() {
			super('S2R2', S2R2Characteristic.UUID);
			this.setProps({
				format: Formats.DATA,
				perms: [
					Perms.PAIRED_READ, Perms.NOTIFY, Perms.HIDDEN
				]
			});
		}
	}

	S2R2Characteristic.UUID = 'E863F117-079E-48FF-8F27-9C2605A29F52';

	class S2W1Characteristic extends Characteristic {
		constructor() {
			super('S2W1', S2W1Characteristic.UUID);
			this.setProps({
				format: Formats.DATA,
				perms: [
					Perms.PAIRED_WRITE, Perms.HIDDEN
				]
			});
		}
	}

	S2W1Characteristic.UUID = 'E863F11C-079E-48FF-8F27-9C2605A29F52';

	class S2W2Characteristic extends Characteristic {
		constructor() {
			super('S2W2', S2W2Characteristic.UUID);
			this.setProps({
				format: Formats.DATA,
				perms: [
					Perms.PAIRED_WRITE, Perms.HIDDEN
				]
			});
		}
	}

	S2W2Characteristic.UUID = 'E863F121-079E-48FF-8F27-9C2605A29F52';

	class FakeGatoHistoryService extends Service {
		constructor(displayName, subtype) {
			super(displayName, FakeGatoHistoryService.UUID, subtype);

			this.addCharacteristic(S2R1Characteristic);
			this.addCharacteristic(S2R2Characteristic);
			this.addCharacteristic(S2W1Characteristic);
			this.addCharacteristic(S2W2Characteristic);
		}
	}

	FakeGatoHistoryService.UUID = 'E863F007-079E-48FF-8F27-9C2605A29F52';
	var thisAccessory = {};
	class FakeGatoHistory extends Service {
		constructor(accessoryType, accessory, optionalParams) {

			super(accessory.displayName + " History", FakeGatoHistoryService.UUID);

			var entry2address = function (val) { // not used ?
				var temp = val % this.memorySize;
				return temp;
			}.bind(this);

			thisAccessory = accessory;
			this.accessoryName = thisAccessory.displayName;
			this.signatures = [];
			this.uuid = require('./lib/uuid.js');

			if (typeof (optionalParams) === 'object') {
				this.size = optionalParams.size || 4032;
				this.minutes = optionalParams.minutes || 10; // Optional timer length
				this.storage = optionalParams.storage; // 'fs' or 'googleDrive'
				this.path = optionalParams.path || optionalParams.folder || (this.storage == 'fs' ? homebridge.user.storagePath() : undefined);
				this.filename = optionalParams.filename;
				this.disableTimer = optionalParams.disableTimer || false;
				this.disableRepeatLastData = optionalParams.disableRepeatLastData || false;
				this.saveMinutes = toNumber(optionalParams.saveMinutes);
				this.log = optionalParams.log || thisAccessory.log || {};		// workaround for typescript blocking of changing of accessory object definition
			} else {
				this.size = 4032;
				this.minutes = 10;
				this.disableTimer = false;
				this.log = thisAccessory.log || {};
			}
			if (this.saveMinutes === undefined) this.saveMinutes = 60;
			this.pendingEntries = []; // received before the end of the loading

			if (!this.log.debug) {
				this.log.debug = function () { };
			}

			if (!this.disableTimer) {
				if (homebridge.globalFakeGatoTimer === undefined)
					homebridge.globalFakeGatoTimer = new FakeGatoTimer({
						minutes: this.minutes,
						log: this.log
					});
			}

			if (this.storage !== undefined) {
				this.loaded = false;
				// homebridge is shared between the plugins : another one may bring the original fakegato-history, whose storage is different
				if (homebridge.globalFakeGatoSafeStorage === undefined) {
					homebridge.globalFakeGatoSafeStorage = new FakeGatoStorage({
						log: this.log
					});
				}
				homebridge.globalFakeGatoSafeStorage.addWriter(this, {
					storage: this.storage,
					path: this.path,
					filename: this.filename,
					keyPath: optionalParams.keyPath || homebridge.user.storagePath() || undefined,
					onReady: function () {

						this.load(function (err, loaded) {
							//this.log.debug("**Fakegato-history  Loaded",loaded);
							//this.registerEvents();
							// without a usable file, the history starts from zero : it must never stay blocked
							if (err) this.log.debug('**Fakegato-history  Load error, starting a new history :', err);
							else if (loaded) {
								this.log.debug('**Fakegato-history  History Loaded from Persistant Storage');
								// Eve can read it at once, without waiting for the first entry (up to 10 minutes with an average)
								const last = this.history[this.lastEntry % this.memorySize];
								if (last && toNumber(last.time) !== undefined && this.refTime) this._announce(last);
							}
							this.loaded = true;
							this.pendingEntries.splice(0).forEach((entry) => this._addEntry(entry));
							if (this.saveRequested) this.save();
						}.bind(this));
					}.bind(this)
				});
			}


			switch (accessoryType) {
				case TYPE_WEATHER:
					this.accessoryType116 = "03 0102 0202 0302";
					this.accessoryType117 = "07";
					if (!this.disableTimer) {
						homebridge.globalFakeGatoTimer.subscribe(this, this.calculateAverage);
					}
					break;
				case TYPE_ENERGY:
					this.accessoryType116 = "04 0102 0202 0702 0f03";
					this.accessoryType117 = "1f";
					if (!this.disableTimer) {
						homebridge.globalFakeGatoTimer.subscribe(this, this.calculateAverage);
					}
					break;
				case TYPE_ROOM:
					this.accessoryType116 = "04 0102 0202 0402 0f03";
					this.accessoryType117 = "0f";
					if (!this.disableTimer) {
						homebridge.globalFakeGatoTimer.subscribe(this, this.calculateAverage);
					}
					break;
				case TYPE_ROOM2:
					this.accessoryType116 = "07 0102 0202 2202 2901 2501 2302 2801";
					this.accessoryType117 = "7f";
					if (!this.disableTimer) {
						homebridge.globalFakeGatoTimer.subscribe(this, this.calculateAverage);
					}
					break;
				case TYPE_DOOR:
					this.accessoryType116 = "01 0601";
					this.accessoryType117 = "01";
					if (!this.disableTimer) {
						homebridge.globalFakeGatoTimer.subscribe(this, function (params) { // callback
							var backLog = params.backLog || [];
							var immediate = params.immediate;

							var fakegato = this.service;
							var actualEntry = {};

							if (backLog.length) {
								if (!immediate) {
									actualEntry.time = Math.round(new Date().valueOf() / 1000);
									actualEntry.status = backLog[0].status;
								}
								else {
									actualEntry.time = backLog[0].time;
									actualEntry.status = backLog[0].status;
								}
								fakegato.log.debug('**Fakegato-timer callbackDoor: ', fakegato.accessoryName, ', immediate: ', immediate, ', entry: ', actualEntry);

								fakegato._addEntry(actualEntry);
							}
						});
					}
					break;
				case TYPE_MOTION:
					this.accessoryType116 = "02 1301 1c01";
					this.accessoryType117 = "02";
					if (!this.disableTimer) {
						homebridge.globalFakeGatoTimer.subscribe(this, function (params) { // callback
							var backLog = params.backLog || [];
							var immediate = params.immediate;

							var fakegato = this.service;
							var actualEntry = {};

							if (backLog.length) {
								if (!immediate) {
									actualEntry.time = Math.round(new Date().valueOf() / 1000);
									actualEntry.status = backLog[0].status;
								}
								else {
									actualEntry.time = backLog[0].time;
									actualEntry.status = backLog[0].status;
								}
								fakegato.log.debug('**Fakegato-timer callbackMotion: ', fakegato.accessoryName, ', immediate: ', immediate, ', entry: ', actualEntry);

								fakegato._addEntry(actualEntry);
							}
						});
					}
					break;
				case TYPE_SWITCH:
					this.accessoryType116 = "01 0e01";
					this.accessoryType117 = "01";
					if (!this.disableTimer) {
						homebridge.globalFakeGatoTimer.subscribe(this, function (params) { // callback
							var backLog = params.backLog || [];
							var immediate = params.immediate;

							var fakegato = this.service;
							var actualEntry = {};

							if (backLog.length) {
								if (!immediate) {
									actualEntry.time = Math.round(new Date().valueOf() / 1000);
									actualEntry.status = backLog[0].status;
								}
								else {
									actualEntry.time = backLog[0].time;
									actualEntry.status = backLog[0].status;
								}
								fakegato.log.debug('**Fakegato-timer callbackSwitch: ', fakegato.accessoryName, ', immediate: ', immediate, ', entry: ', actualEntry);

								fakegato._addEntry(actualEntry);
							}
						});
					}
					break;
				case TYPE_CUSTOM:
					thisAccessory.services.forEach((service, i) => {
						service.characteristics.forEach((characteristic, i) => {
							// console.log('**Fakegato-history characteristics', characteristic.displayName, characteristic.UUID);
							switch(this.uuid.toLongFormUUID(characteristic.UUID)) {
								case Characteristic.CurrentTemperature.UUID: // Temperature
									this.signatures.push({ signature: '0102', length: 4, uuid: this.uuid.toShortFormUUID(characteristic.UUID), factor: 100, signed: true, entry: "temp" });
									break;
								case Characteristic.VOCDensity.UUID: // VOC Density
									this.signatures.push({ signature: '2202', length: 4, uuid: this.uuid.toShortFormUUID(characteristic.UUID), factor: 1, entry: "voc" });
									break;
								case Characteristic.CurrentRelativeHumidity.UUID: // Humidity
									this.signatures.push({ signature: '0202', length: 4, uuid: this.uuid.toShortFormUUID(characteristic.UUID), factor: 100, entry: "humidity" });
									break;
								case 'E863F10F-079E-48FF-8F27-9C2605A29F52': // CustomCharacteristic.AtmosphericPressureLevel.UUID
									this.signatures.push({ signature: '0302', length: 4, uuid: this.uuid.toShortFormUUID(characteristic.UUID), factor: 10, entry: "pressure" });
									break;
								case 'E863F10B-079E-48FF-8F27-9C2605A29F52': // PPM
									this.signatures.push({ signature: '0402', length: 4, uuid: this.uuid.toShortFormUUID(characteristic.UUID), factor: 1, entry: "ppm" });
									break;
								case Characteristic.ContactSensorState.UUID: // Contact Sensor State
									this.signatures.push({ signature: '0601', length: 2, uuid: this.uuid.toShortFormUUID(characteristic.UUID), factor: 1, entry: "contact" });
									break;
								case 'E863F10D-079E-48FF-8F27-9C2605A29F52': // Power
									this.signatures.push({ signature: '0702', length: 4, uuid: this.uuid.toShortFormUUID(characteristic.UUID), factor: 10, entry: "power" });
									break;
								case Characteristic.On.UUID: // Switch On
									this.signatures.push({ signature: '0e01', length: 2, uuid: this.uuid.toShortFormUUID(characteristic.UUID), factor: 1, entry: "status" });
									break;
								case Characteristic.MotionDetected.UUID: // Motion Detected
									this.signatures.push({ signature: '1c01', length: 2, uuid: this.uuid.toShortFormUUID(characteristic.UUID), factor: 1, entry: "motion" });
									break;
								case Characteristic.LeakDetected.UUID: // Leak Detected (Eve Water Guard)
									this.signatures.push({ signature: '2d01', length: 2, uuid: this.uuid.toShortFormUUID(characteristic.UUID), factor: 1, entry: "leak" });
									break;
								case Characteristic.TargetTemperature.UUID: // Target Temperature
									this.signatures.push({ signature: '1102', length: 4, uuid: this.uuid.toShortFormUUID(characteristic.UUID), factor: 100, signed: true, entry: "setTemp" });
									break;
								case 'E863F12E-079E-48FF-8F27-9C2605A29F52': // Valve Position
									this.signatures.push({ signature: '1001', length: 2, uuid: this.uuid.toShortFormUUID(characteristic.UUID), factor: 1, entry: "valvePosition" });
									break;
								case '0000006B-0000-1000-8000-0026BB765291': // CurrentAmbiantLightLevel
									this.signatures.push({ signature: '3002', length: 4, uuid: this.uuid.toShortFormUUID(characteristic.UUID), factor: 1, entry: "lux" });
									break;
								}
							});
						});
						// a value is announced once (two temperature sensors...) and the mask has room for 7 values
					this.signatures = this.signatures.filter((a, i, all) => all.findIndex((b) => b.entry === a.entry) === i).slice(0, 7);
					this.accessoryType116 = (' 0' + this.signatures.length.toString() + ' ' + this.signatures.sort((a, b) => (a.signature > b.signature) ? 1 : -1).map(a => a.signature).join(' ') + ' ');
						if (!this.disableTimer) {
							homebridge.globalFakeGatoTimer.subscribe(this, this.calculateAverage);
						}
					break;
				case TYPE_AQUA:
					this.accessoryType116 = "03 1f01 2a08 2302";
					this.accessoryType117 = "05";
					this.accessoryType117bis = "07";
					break;
				case TYPE_THERMO:
					this.accessoryType116 = "05 0102 1102 1001 1201 1d01";
					this.accessoryType117 = "1f";
					if (!this.disableTimer) {
						homebridge.globalFakeGatoTimer.subscribe(this, this.calculateAverage);
					}
					break;
			}

			this.accessoryType = accessoryType;
			this.firstEntry = 0;
			this.lastEntry = 0;
			this.history = ["noValue"];
			this.memorySize = this.size;
			this.usedMemory = 0;
			this.currentEntry = 1;
			this.transfer = false;
			this.restarted = true;
			this.refTime = 0;
			this.memoryAddress = 0;
			this.dataStream = '';

			this.saving = false;

			this.registerEvents();
			if (this.storage === undefined) {
				this.loaded = true;
			}
		}

		// Average of each value since the last call, weighted by how long the value lasted : a plugin may only send the changes,
		// 2000 W during 9 minutes then 0 W during 1 minute is 1800 W, not 1000 W
		calculateAverage(params) { // callback
			var backLog = params.backLog || [];
			var timer = params.timer;

			var fakegato = this.service;
			var now = new Date().valueOf() / 1000;
			var start = fakegato.averageTime;
			var lastValues = fakegato.lastValues || {};
			var received = {};
			var avrg = {};

			backLog.forEach((entry) => {
				var time = toNumber(entry.time);
				for (const key of Object.keys(entry)) {
					var value = key == 'time' ? undefined : toNumber(entry[key]);
					if (value === undefined) continue;
					if (!received[key]) received[key] = [];
					received[key].push({ time: time === undefined ? now : time, value: value });
				}
			});

			// the value of the previous period lasts until the first one received, or is repeated if nothing was received
			if (!fakegato.disableRepeatLastData) {
				for (const key of Object.keys(lastValues)) {
					received[key] = [{ time: start, value: lastValues[key] }].concat(received[key] || []);
				}
			}

			for (const key of Object.keys(received)) {
				var values = received[key];
				var last = values[values.length - 1].value;
				lastValues[key] = last;
				if (STATES.includes(key)) { // a state has no average
					avrg[key] = last;
					continue;
				}
				var sum = 0, duration = 0, previous = -Infinity;
				values.forEach((val, i) => {
					// never backwards nor in the future, even if the clock changes
					var from = Math.min(now, Math.max(previous, val.time));
					var to = i + 1 < values.length ? Math.min(now, Math.max(from, values[i + 1].time)) : now;
					previous = from;
					sum += val.value * (to - from);
					duration += to - from;
				});
				avrg[key] = precisionRound(duration > 0 ? sum / duration : last, 2);
				if (key == 'voc') // VOC expects integers
					avrg[key] = Math.round(avrg[key]);
			}

			fakegato.lastValues = lastValues;
			fakegato.averageTime = now;
			avrg.time = Math.round(now); // set the time of the avrg

			if (Object.keys(avrg).length > 1) {
				fakegato._addEntry(avrg);
				timer.emptyData(fakegato);
			}
			return avrg;
		}

		registerEvents() {
			this.log.debug('**Fakegato-history  Registring Events', thisAccessory.displayName);
			if (typeof thisAccessory.getService === "function") {
				// Platform API
				this.log.debug('**Fakegato-history  Platform', thisAccessory.displayName);

				this.service = thisAccessory.getService(FakeGatoHistoryService);
				if (this.service === undefined) {
					this.service = thisAccessory.addService(FakeGatoHistoryService, ucfirst(thisAccessory.displayName) + ' History', this.accessoryType);
				}

				this.service.getCharacteristic(S2R2Characteristic)
					.on('get', this.getCurrentS2R2.bind(this));

				this.service.getCharacteristic(S2W1Characteristic)
					.on('set', this.setCurrentS2W1.bind(this));

				this.service.getCharacteristic(S2W2Characteristic)
					.on('set', this.setCurrentS2W2.bind(this));

			}
			else {
				// Accessory API
				this.log.debug('**Fakegato-history  Accessory', thisAccessory.displayName);

				this.addCharacteristic(S2R1Characteristic);

				this.addCharacteristic(S2R2Characteristic)
					.on('get', this.getCurrentS2R2.bind(this));

				this.addCharacteristic(S2W1Characteristic)
					.on('set', this.setCurrentS2W1.bind(this));

				this.addCharacteristic(S2W2Characteristic)
					.on('set', this.setCurrentS2W2.bind(this));
			}
		}

		sendHistory(address) {
			// once the memory has rolled, the older entries don't exist anymore : start from the oldest one
			var oldest = this.usedMemory < this.memorySize ? 1 : this.firstEntry + 1;
			this.currentEntry = Math.max(address, oldest);
			this.transfer = true;
		}

		// Keeps the values this type of accessory can show. Returns undefined if there is none (a temperature sent to a motion sensor...)
		_cleanEntry(entry) {
			var fields = this.accessoryType === TYPE_CUSTOM ? this.signatures : FIELDS[this.accessoryType];
			if (!fields || !entry) return entry;
			var time = toNumber(entry.time);
			var clean = { time: time === undefined ? Math.round(new Date().valueOf() / 1000) : time };
			fields.forEach((field) => {
				var val = toNumber(entry[field.entry]);
				if (val !== undefined) clean[field.entry] = val;
			});
			return Object.keys(clean).length > 1 ? clean : undefined;
		}

		addEntry(entry) {
			entry = this._cleanEntry(entry);
			if (!entry) return;
			switch (this.accessoryType) {
				case TYPE_DOOR:
				case TYPE_MOTION:
				case TYPE_SWITCH:
					if (!this.disableTimer)
						homebridge.globalFakeGatoTimer.addData({ entry: entry, service: this, immediateCallback: true });
					else
						this._addEntry({ time: entry.time, status: entry.status });
					break;
				case TYPE_AQUA:
					this._addEntry({ time: entry.time, status: entry.status, waterAmount: entry.waterAmount });
					break;
				case TYPE_WEATHER:
					if (!this.disableTimer)
						homebridge.globalFakeGatoTimer.addData({ entry: entry, service: this });
					else
						this._addEntry({ time: entry.time, temp: entry.temp, humidity: entry.humidity, pressure: entry.pressure });
					break;
				case TYPE_ROOM:
					if (!this.disableTimer)
						homebridge.globalFakeGatoTimer.addData({ entry: entry, service: this });
					else
						this._addEntry({ time: entry.time, temp: entry.temp, humidity: entry.humidity, ppm: entry.ppm });
					break;
				case TYPE_ROOM2:
					if (!this.disableTimer)
						homebridge.globalFakeGatoTimer.addData({ entry: entry, service: this });
					else
						this._addEntry({ time: entry.time, temp: entry.temp, humidity: entry.humidity, voc: entry.voc });
					break;
				case TYPE_ENERGY:
					if (!this.disableTimer)
						homebridge.globalFakeGatoTimer.addData({ entry: entry, service: this });
					else
						this._addEntry({ time: entry.time, power: entry.power });
					break;
				case TYPE_THERMO:
					if (!this.disableTimer)
						homebridge.globalFakeGatoTimer.addData({ entry: entry, service: this });
					else
						this._addEntry(entry);
					break;
				case TYPE_CUSTOM:
					if (!this.disableTimer) {
						// the states are added at once then repeated by the timer, the other values are averaged
						const states = { time: entry.time }, measures = { time: entry.time };
						for (const key of Object.keys(entry)) {
							if (key != 'time') (STATES.includes(key) ? states : measures)[key] = entry[key];
						}
						if (Object.keys(states).length > 1) {
							this.lastValues = Object.assign(this.lastValues || {}, states);
							delete this.lastValues.time;
							this._addEntry(states);
							if (!homebridge.globalFakeGatoTimer.running) homebridge.globalFakeGatoTimer.start();
						}
						if (Object.keys(measures).length > 1)
							homebridge.globalFakeGatoTimer.addData({ entry: measures, service: this });
					} else
						this._addEntry(entry);
					break;
				default:
					this._addEntry(entry);
					break;
			}
		}

		// Tells Eve what the history holds (number of entries, time of the last one)
		_announce(entry) {
			var val;
			if (this.usedMemory < this.memorySize) {
				val = Format(
					'%s00000000%s%s%s%s%s000000000101',
					numToHex(swap32(entry.time - this.refTime - EPOCH_OFFSET), 8),
					numToHex(swap32(this.refTime), 8),
					this.accessoryType116,
					numToHex(swap16(this.usedMemory + 1), 4),
					numToHex(swap16(this.memorySize), 4),
					numToHex(swap32(this.firstEntry), 8));
			} else {
				val = Format(
					'%s00000000%s%s%s%s%s000000000101',
					numToHex(swap32(entry.time - this.refTime - EPOCH_OFFSET), 8),
					numToHex(swap32(this.refTime), 8),
					this.accessoryType116,
					numToHex(swap16(this.usedMemory), 4),
					numToHex(swap16(this.memorySize), 4),
					numToHex(swap32(this.firstEntry + 1), 8));
			}

			if (this.service === undefined) { // Accessory API
				this.getCharacteristic(S2R1Characteristic).setValue(hexToBase64(val));
			}
			else { // Platform API
				this.service.getCharacteristic(S2R1Characteristic).setValue(hexToBase64(val));
			}
			return val;
		}

		//in order to be consistent with Eve, entry address start from 1
		_addEntry(entry) {
			if (this.loaded) {
				var entry2address = function (val) {
					return val % this.memorySize;
				}
					.bind(this);

				if (this.usedMemory < this.memorySize) {
					this.usedMemory++;
					this.firstEntry = 0;
					this.lastEntry = this.usedMemory;
				} else {
					this.firstEntry++;
					this.lastEntry = this.firstEntry + this.usedMemory;
					if (this.restarted == true) {
						this.history[entry2address(this.lastEntry)] = {
							time: entry.time,
							setRefTime: 1
						};
						this.firstEntry++;
						this.lastEntry = this.firstEntry + this.usedMemory;
						this.restarted = false;
					}
				}

				if (this.refTime == 0) {
					this.refTime = entry.time - EPOCH_OFFSET;
					this.history[this.lastEntry] = {
						time: entry.time,
						setRefTime: 1
					};
					this.initialTime = entry.time;
					this.lastEntry++;
					this.usedMemory++;
				}

				this.history[entry2address(this.lastEntry)] = (entry);

				var val = this._announce(entry);

				this.log.debug("**Fakegato-history  First entry %s: %s", this.accessoryName, this.firstEntry.toString(16));
				this.log.debug("**Fakegato-history  Last entry %s: %s", this.accessoryName, this.lastEntry.toString(16));
				this.log.debug("**Fakegato-history  Used memory %s: %s", this.accessoryName, this.usedMemory.toString(16));
				this.log.debug("**Fakegato-history  Val 116 %s: %s", this.accessoryName, val);

				if (this.storage !== undefined) this.save();
			} else { // added once loaded
				this.pendingEntries.push(entry);
				if (this.pendingEntries.length > this.memorySize) this.pendingEntries.shift();
			}
		}
		getInitialTime() {
			return this.initialTime;
		}

		setExtraPersistedData(extra) {
			this.extra = extra;
		}

		getExtraPersistedData() {
			return this.extra;
		}

		isHistoryLoaded() {
			return this.loaded;
		}

		// Asks for a save. On the local disk the saves are grouped (the whole file is written each time) : at most one every saveMinutes,
		// and the storage writes what is waiting when the process stops
		save() {
			if (!this.loaded) {
				this.saveRequested = true;
				return;
			}
			this.saveRequested = false;
			homebridge.globalFakeGatoSafeStorage.scheduleWrite(this, this.saveMinutes);
		}
		_serialize() {
			return JSON.stringify({
				firstEntry: this.firstEntry,
				lastEntry: this.lastEntry,
				usedMemory: this.usedMemory,
				refTime: this.refTime,
				initialTime: this.initialTime,
				history: this.history,
				extra: this.extra
			});
		}
		load(cb) {
			this.log.debug("**Fakegato-history  Loading...");
			homebridge.globalFakeGatoSafeStorage.read({
				service: this,
				callback: function (err, data) {
					if (err) { // file don't exists
						cb(null, false);
						return;
					}
					try {
						this.log.debug("**Fakegato-history  read data from", this.accessoryName, ":", data);
						let jsonFile = typeof (data) === "object" ? data : JSON.parse(data);
						if (!jsonFile || !Array.isArray(jsonFile.history) ||
							['firstEntry', 'lastEntry', 'usedMemory', 'refTime'].some((key) => !Number.isFinite(jsonFile[key])))
							throw new Error('incomplete data');

						this.firstEntry = jsonFile.firstEntry;
						this.lastEntry = jsonFile.lastEntry;
						this.usedMemory = jsonFile.usedMemory;
						this.refTime = jsonFile.refTime;
						this.initialTime = jsonFile.initialTime;
						this.history = jsonFile.history;
						this.extra = jsonFile.extra;
					} catch (e) {
						this.log.debug("**Fakegato-history  ERROR fetching persisting data restart from zero - invalid JSON**", e);
						cb(e, false);
						return;
					}
					cb(null, true);
				}.bind(this)
			});
		}
		cleanPersist() {
			this.log.debug("**Fakegato-history  Cleaning...");
			homebridge.globalFakeGatoSafeStorage.remove({
				service: this
			});
		}

		// Entry with only the values received : a missing one is left out of the mask, it isn't a 0
		_encodeEntry(entry) {
			var mask = TAILS[this.accessoryType][0];
			var values = '';
			FIELDS[this.accessoryType].forEach((field) => {
				if (toNumber(entry[field.entry]) === undefined) return;
				mask |= field.bit;
				values += encode(entry[field.entry], field.factor, field.bytes, field.signed);
			});
			var data = numToHex(swap32(this.currentEntry), 8) +
				numToHex(swap32(entry.time - this.refTime - EPOCH_OFFSET), 8) +
				numToHex(mask, 2) + values + TAILS[this.accessoryType][1];
			return ',' + numToHex(data.length / 2 + 1, 2) + data;
		}

		getCurrentS2R2(callback) {
			var entry2address = function (val) {
				return val % this.memorySize;
			}.bind(this);

			if ((this.currentEntry <= this.lastEntry) && (this.transfer == true)) {
				this.memoryAddress = entry2address(this.currentEntry);
				for (var i = 0; i < 11; i++) {
					// an entry without any value (added by an older version) only repeats the reference time, instead of showing a false 0
					if (!this._cleanEntry(this.history[this.memoryAddress]) || (this.history[this.memoryAddress].setRefTime == 1) ||
						(this.currentEntry == this.firstEntry + 1)) {
						this.dataStream += Format(
							",15%s 0100 0000 81%s0000 0000 00 0000",
							numToHex(swap32(this.currentEntry), 8),
							numToHex(swap32(this.refTime), 8));
					}
					else {
						this.log.debug("**Fakegato-history  %s Entry: %s, Address: %s", this.accessoryName, this.currentEntry, this.memoryAddress);
						switch (this.accessoryType) {
							case TYPE_WEATHER:
							case TYPE_ROOM:
							case TYPE_ROOM2:
							case TYPE_THERMO:
								this.dataStream += this._encodeEntry(this.history[this.memoryAddress]);
								break;
							case TYPE_ENERGY:
								this.dataStream += Format(
									",14 %s%s-%s:0000 0000 %s 0000 0000",
									numToHex(swap32(this.currentEntry), 8),
									numToHex(swap32(this.history[this.memoryAddress].time - this.refTime - EPOCH_OFFSET), 8),
									this.accessoryType117,
									encode(this.history[this.memoryAddress].power, 10, 2));
								break;
							case TYPE_DOOR:
							case TYPE_MOTION:
							case TYPE_SWITCH:
								this.dataStream += Format(
									",0b %s%s%s%s",
									numToHex(swap32(this.currentEntry), 8),
									numToHex(swap32(this.history[this.memoryAddress].time - this.refTime - EPOCH_OFFSET), 8),
									this.accessoryType117,
									encode(this.history[this.memoryAddress].status, 1, 1));
								break;
							case TYPE_AQUA:
								if (this.history[this.memoryAddress].status == true)
									this.dataStream += Format(
										",0d %s%s%s%s 300c",
										numToHex(swap32(this.currentEntry), 8),
										numToHex(swap32(this.history[this.memoryAddress].time - this.refTime - EPOCH_OFFSET), 8),
										this.accessoryType117,
										encode(this.history[this.memoryAddress].status, 1, 1));
								else
									this.dataStream += Format(
										",15 %s%s%s%s%s 00000000 300c",
										numToHex(swap32(this.currentEntry), 8),
										numToHex(swap32(this.history[this.memoryAddress].time - this.refTime - EPOCH_OFFSET), 8),
										this.accessoryType117bis,
										encode(this.history[this.memoryAddress].status, 1, 1),
										encode(this.history[this.memoryAddress].waterAmount, 1, 4));
								break;
							case TYPE_CUSTOM:
								var result = [];
								var bitmask = 0;
								var dataStream = Format("%s%s",
								numToHex(swap32(this.currentEntry), 8),
								numToHex(swap32(this.history[this.memoryAddress].time - this.refTime - EPOCH_OFFSET), 8));
								for (const [key, value] of Object.entries(this.history[this.memoryAddress])) {
									switch (key) {
										case 'time':
											break;
										default:
											for (var x = 0, iLen = this.signatures.length; x < iLen; x++) {
												if (this.signatures[x].entry === key && toNumber(value) !== undefined) {
													result[x] = encode(value, this.signatures[x].factor, this.signatures[x].length / 2, this.signatures[x].signed);
													bitmask += Math.pow(2, x);
												}
											}
									}
								}
							var results = dataStream + ' ' + numToHex(bitmask, 2) + ' ' + result.map(a => a).join(' ');
							// console.log('**Fakegato-history  results', numToHex((results.replace(/[^0-9A-F]/ig, '').length) / 2 + 1) + ' ' + results);
							this.dataStream += (' ' + numToHex((results.replace(/[^0-9A-F]/ig, '').length) / 2 + 1) + ' ' + results + ',');
							break;
						}
					}
					this.currentEntry++;
					this.memoryAddress = entry2address(this.currentEntry);
					if (this.currentEntry > this.lastEntry)
						break;
				}
				this.log.debug("**Fakegato-history  Data %s: %s", this.accessoryName, this.dataStream);
				callback(null, hexToBase64(this.dataStream));
				this.dataStream = '';
			}
			else {
				this.transfer = false;
				callback(null, hexToBase64('00'));
			}
		}


		setCurrentS2W1(val, callback) {
			callback(null);
			this.log.debug("**Fakegato-history  Data request %s: %s", this.accessoryName, base64ToHex(val));
			var valHex = base64ToHex(val);
			var substring = valHex.substring(4, 12);
			var valInt = parseInt(substring, 16);
			var address = swap32(valInt);
			var hexAddress = address.toString('16');

			this.log.debug("**Fakegato-history  Address requested %s: %s", this.accessoryName, hexAddress);
			this.sendHistory(address);

		}

		setCurrentS2W2(val, callback) {
			this.log.debug("**Fakegato-history  Clock adjust %s: %s", this.accessoryName, base64ToHex(val));
			callback(null);
		}

	}

	FakeGatoHistoryService.UUID = 'E863F007-079E-48FF-8F27-9C2605A29F52';

	return FakeGatoHistory;
};
