/*jshint esversion: 6,node: true,-W041: false */
'use strict';

const DEBUG = true;

var fs = require('fs');
var os = require('os');
var path = require('path');
var hostname = os.hostname().split(".")[0];

// googleapis is heavy (250 MB on disk, 100 MB in memory): it is an optional dependency, only loaded when Google Drive is used
var googleDrive;
function loadGoogleDrive() {
	if (!googleDrive)
		googleDrive = require('./lib/googleDrive').drive;
	return googleDrive;
}

var fileSuffix = '_persist.json';

var thisStorage;

class FakeGatoStorage {
	constructor(params) {
		if (!params)
			params = {};

		this.writers = [];

		this.log = params.log || {};
		if (!this.log.debug) {
			this.log.debug = DEBUG ? console.log : function () { };
		}
		thisStorage = this;
		this.addingWriter = false;
		this.fsQueue = Promise.resolve(); // one file at a time
		process.once('exit', () => this.flushSync());
	}

	addWriter(service, params) {
		if (!this.addingWriter) {
			this.addingWriter = true;
			if (!params)
				params = {};

			this.log.debug("** Fakegato-storage AddWriter :", service.accessoryName);

			let newWriter = {
				'service': service,
				'callback': params.callback,
				'storage': params.storage || 'fs',
				'fileName': params.filename || hostname + "_" + String(service.accessoryName).replace(/\//g, '_') + fileSuffix		// Unique filename per homebridge server.  Allows test environments on other servers not to break prod.
			};
			var onReady = typeof (params.onReady) == 'function' ? params.onReady : function () { }.bind(this);

			if (newWriter.storage == 'googleDrive') {
				try {
					loadGoogleDrive();
				} catch (e) { // not installed: keep the history on the local disk instead of losing it
					this._logError("** Fakegato-storage Google Drive can't be used (is the 'googleapis' package installed?), the history is saved on the local disk :", String(e.message).split("\n")[0]);
					newWriter.storage = 'fs';
					params = Object.assign({}, params, { path: params.keyPath }); // params.path is a Google Drive folder
				}
			}

			switch (newWriter.storage) {
				case 'fs':
					newWriter.storageHandler = fs;
					newWriter.path = params.path || path.join(os.homedir(), '.homebridge');
					this.writers.push(newWriter);
					this.addingWriter = false;
					onReady();
					break;
				case 'googleDrive':
					newWriter.path = params.path || 'fakegato';
					newWriter.keyPath = params.keyPath || path.join(os.homedir(), '.homebridge');
					newWriter.storageHandler = new (loadGoogleDrive())({
						keyPath: newWriter.keyPath, callback: function () {
							this.addingWriter = false;
							onReady(arguments);
						}.bind(this), folder: newWriter.path
					});
					this.writers.push(newWriter);
					break;
				/*
				case 'memcached' :

				break;
				*/
			}
		} else {
			setTimeout(function () {
				this.addWriter(service, params);
			}.bind(this), 100);
		}
	}
	_logError() {
		let logger = typeof (this.log.error) == 'function' ? this.log.error.bind(this.log) : console.error;
		logger.apply(null, arguments);
	}
	getWriter(service) {
		let findServ = function (element) {
			return element.service === service;
		};
		return this.writers.find(findServ);
	}
	_getWriterIndex(service) {
		let findServ = function (element) {
			return element.service === service;
		};
		return this.writers.findIndex(findServ);
	}
	getWriters() {
		return this.writers;
	}
	delWriter(service) {
		let index = this._getWriterIndex(service);
		if (index === -1) return;
		clearTimeout(this.writers[index].saveTimer);
		this.writers.splice(index, 1);
	}

	// Groups the writes of a service on the local disk. Google Drive can't be written when the process stops : it is written at once
	scheduleWrite(service, minutes) {
		let writer = this.getWriter(service);
		if (!writer) return;
		if (writer.storage != 'fs' || !(minutes > 0)) {
			this.write({ service: service, data: service._serialize() });
			return;
		}
		if (writer.saveTimer) return; // already planned, with the data of that moment
		writer.saveTimer = setTimeout(() => {
			writer.saveTimer = null;
			this.write({ service: service, data: service._serialize() });
		}, Math.min(minutes * 60 * 1000, 0x7FFFFFFF));
		writer.saveTimer.unref(); // doesn't keep the process alive
	}
	// Writes what is waiting, when the process stops
	flushSync() {
		this.writers.forEach((writer) => {
			if (writer.storage != 'fs' || !(writer.saveTimer || writer.writing)) return;
			clearTimeout(writer.saveTimer);
			writer.saveTimer = null;
			let file = path.join(writer.path, writer.fileName);
			try {
				fs.writeFileSync(file + '.exit.tmp', writer.service._serialize(), 'utf8'); // not .tmp : a write may be in progress
				fs.renameSync(file + '.exit.tmp', file);
			} catch (e) {
				this._logError("** Fakegato-storage can't write", file, ":", e.message);
			}
		});
	}
	// The file is replaced once the new one is complete on the disk : a power cut leaves the old one or the new one, never an empty one
	async _writeFile(writer, data) {
		let file = path.join(writer.path, writer.fileName);
		let handle = await fs.promises.open(file + '.tmp', 'w');
		try {
			await handle.writeFile(data, 'utf8');
			await handle.sync();
		} finally {
			await handle.close();
		}
		await fs.promises.rename(file + '.tmp', file);
	}

	write(params) { // must be asynchronous
		let fsWriter = this.getWriter(params.service);
		if (!fsWriter) return;
		if (fsWriter.storage == 'fs') {
			let callBack = typeof (params.callback) == 'function' ? params.callback : (typeof (fsWriter.callback) == 'function' ? fsWriter.callback : function () { });
			fsWriter.writing = (fsWriter.writing || 0) + 1;
			this.fsQueue = this.fsQueue.then(() => {
				this.log.debug("** Fakegato-storage write FS file:", path.join(fsWriter.path, fsWriter.fileName), params.data.substr(1, 80));
				return this._writeFile(fsWriter, params.data);
			}).then(() => null, (err) => {
				this._logError("** Fakegato-storage can't write", path.join(fsWriter.path, fsWriter.fileName), ":", err.message);
				return err;
			}).then((err) => {
				fsWriter.writing--;
				callBack(err);
			}).catch((err) => this._logError("** Fakegato-storage error in the callback :", err)); // never blocks the next writes
			return;
		}
		if (!this.writing) {
			this.writing = true;
			let writer = this.getWriter(params.service);
			let callBack = typeof (params.callback) == 'function' ? params.callback : (typeof (writer.callback) == 'function' ? writer.callback : function () { }); // use parameter callback or writer callback or empty function
			switch (writer.storage) {
				case 'googleDrive':
					this.log.debug("** Fakegato-storage write googleDrive file:", writer.path, writer.fileName, params.data.substr(1, 80));
					writer.storageHandler.writeFile(writer.path, writer.fileName, params.data, function () {
						this.writing = false;
						callBack(arguments);
					}.bind(this));
					break;
				/*
				case 'memcached' :

				break;
				*/
			}
		} else {
			setTimeout(function () { // retry in 100ms
				this.write(params);
			}.bind(this), 100);
		}
	}
	read(params) {
		let writer = this.getWriter(params.service);
		let callBack = typeof (params.callback) == 'function' ? params.callback : (typeof (writer.callback) == 'function' ? writer.callback : function () { }); // use parameter callback or writer callback or empty function
		switch (writer.storage) {
			case 'fs':
				this.log.debug("** Fakegato-storage read FS file:", path.join(writer.path, writer.fileName));
				writer.storageHandler.readFile(path.join(writer.path, writer.fileName), 'utf8', callBack);
				break;
			case 'googleDrive':
				this.log.debug("** Fakegato-storage read googleDrive file: %s/%s", writer.path, writer.fileName);
				writer.storageHandler.readFile(writer.path, writer.fileName, callBack);
				break;
			/*
			case 'memcached' :

			break;
			*/
		}
	}
	remove(params) {
		let writer = this.getWriter(params.service);
		let callBack = typeof (params.callback) == 'function' ? params.callback : (typeof (writer.callback) == 'function' ? writer.callback : function () { }); // use parameter callback or writer callback or empty function
		switch (writer.storage) {
			case 'fs':
				this.log.debug("** Fakegato-storage delete FS file:", path.join(writer.path, writer.fileName));
				clearTimeout(writer.saveTimer);
				writer.saveTimer = null;
				this.fsQueue = this.fsQueue.then(() => new Promise((resolve) => { // after the write in progress
					writer.storageHandler.unlink(path.join(writer.path, writer.fileName), function (err) {
						resolve();
						callBack(err);
					});
				}));
				break;
			case 'googleDrive':
				this.log.debug("** Fakegato-storage delete googleDrive file:", writer.path, writer.fileName);
				writer.storageHandler.deleteFile(writer.path, writer.fileName, callBack);
				break;
			/*
			case 'memcached' :

			break;
			*/
		}
	}
}

module.exports = {
	FakeGatoStorage: FakeGatoStorage
};
