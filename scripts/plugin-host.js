// Copyright (C) 2024-2026 Swissmakers GmbH
// Author: Michael André Reber
// License: AGPL-3.0-or-later
// https://github.com/getmatinee/matinee

// Stand-in for the server in plugin tests, with its real storage limits and a clock the test moves

'use strict'

var fs = require('node:fs')
var vm = require('node:vm')

var KEY_MAX = 256
var VALUE_MAX = 64 * 1024
var QUOTA = 8 * 1024 * 1024

function limitedStorage(store) {
  return {
    get: function (key) { return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null },
    set: function (key, value) {
      if (Buffer.byteLength(key) > KEY_MAX) throw new Error('storage.set: key exceeds 256 bytes')
      if (Buffer.byteLength(value) > VALUE_MAX) throw new Error('storage.set: value exceeds 64 KiB')
      var used = 0
      for (var other in store) {
        if (other !== key) used += other.length + store[other].length
      }
      if (used + key.length + value.length > QUOTA) throw new Error('storage.set: plugin storage quota of 8 MiB exhausted')
      store[key] = value
    },
    delete: function (key) { delete store[key] }
  }
}

// Runs the plugin with the parts of the host every plugin sees. The caller adds the scoped ones through extra, and a store it keeps survives a reload
function loadPlugin(filename, config, extra, store) {
  var clock = { now: Date.UTC(2026, 0, 1) }
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [clock.now])) }
    static now() { return clock.now }
  }
  var host = {
    store: store || {},
    config: config,
    clock: clock,
    logs: [],
    hooks: {},
    ticks: [],
    fetch: function () { throw new Error('no network in tests') },
    hook: function (name, req) { return JSON.parse(host.hooks[name](req || {}).body) },
    tick: function () { host.ticks.forEach(function (fn) { fn() }) }
  }
  var matinee = Object.assign({
    manifest: { version: 'test' },
    getConfig: function () { return host.config },
    log: function (line) { host.logs.push(line) },
    schedule: function (minutes, fn) { host.ticks.push(fn) },
    storage: limitedStorage(host.store),
    http: {
      fetch: function (url, options) { return host.fetch(url, options || {}) },
      onRequest: function (name, fn) { host.hooks[name] = fn },
      onCallback: function (fn) { host.callback = fn }
    }
  }, extra)
  host.plugin = vm.createContext({ matinee: matinee, Date: Clock })
  vm.runInContext(fs.readFileSync(filename, 'utf8'), host.plugin, { filename: filename })
  return host
}

module.exports = { limitedStorage: limitedStorage, loadPlugin: loadPlugin }
