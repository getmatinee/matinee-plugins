// Copyright (C) 2024-2026 Swissmakers GmbH
// Author: Michael André Reber
// License: AGPL-3.0-or-later
// https://github.com/getmatinee/matinee

// Rules both watch-state migrations share, from a single title to whole runs against a stand-in source server

'use strict'

var test = require('node:test')
var assert = require('node:assert/strict')
var fs = require('node:fs')
var vm = require('node:vm')
var loadPlugin = require('./plugin-host.js').loadPlugin

// The source gives the plugin's config and answers requests for a library of users, films, series and episodes
module.exports = function (filename, sourceItem, source) {
  function fixture() {
    var writes = []
    var fail = false
    var context = vm.createContext({ matinee: {
      manifest: { version: 'test' },
      http: { onRequest: function () {} },
      schedule: function () {},
      log: function () {},
      watch: { setState: function (userId, fileId, opts) {
        if (fail) throw new Error('storage unavailable')
        writes.push({ userId: userId, fileId: fileId, opts: JSON.parse(JSON.stringify(opts)) })
      } }
    } })
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename: filename })
    var user = { matineeId: 'user', stats: { updated: 0, skipped: 0, unwatched: 0 } }
    var states = {}
    return {
      writes: writes,
      states: states,
      stats: user.stats,
      fail: function (value) { fail = value },
      apply: function (watched, position, fullSync, files) {
        context.applyItem(user, sourceItem(watched, position), files || ['file'], states, !!fullSync)
      }
    }
  }

  test('duplicate source matches cannot move an additive resume position backwards', function () {
    var f = fixture()
    f.apply(false, 900)
    f.apply(false, 600)
    assert.equal(f.writes.length, 1)
    assert.equal(f.writes[0].opts.positionSeconds, 900)
    assert.equal(f.states.file.position_seconds, 900)
    assert.deepEqual(f.stats, { updated: 1, skipped: 1, unwatched: 0 })
  })

  test('a watched match prevents later resume writes to the same local file', function () {
    var f = fixture()
    f.apply(true, 0)
    f.apply(false, 600)
    f.apply(true, 0)
    assert.equal(f.writes.length, 1)
    assert.equal(f.states.file.watched, true)
  })

  test('duplicate local mappings produce one successful write', function () {
    var f = fixture()
    f.apply(false, 900, false, ['file', 'file'])
    assert.equal(f.writes.length, 1)
  })

  test('failed storage writes leave the cached state available for retry', function () {
    var f = fixture()
    f.states.file = { media_file_id: 'file', watched: false, position_seconds: 300 }
    f.fail(true)
    assert.throws(function () { f.apply(false, 900) }, /storage unavailable/)
    assert.equal(f.states.file.position_seconds, 300)
    assert.equal(f.stats.updated, 0)
    f.fail(false)
    f.apply(false, 900)
    assert.equal(f.states.file.position_seconds, 900)
    assert.equal(f.writes.length, 1)
  })

  test('full sync mirrors lower source positions and skips repeated values', function () {
    var f = fixture()
    f.apply(true, 900, true)
    f.apply(false, 600, true)
    f.apply(false, 600, true)
    assert.equal(f.writes.length, 2)
    assert.equal(f.states.file.watched, false)
    assert.equal(f.states.file.position_seconds, 600)
    assert.deepEqual(f.stats, { updated: 1, skipped: 1, unwatched: 1 })
  })

  // Matinee knows every title of the library, and each remote user has a local account of the same name
  function run(library, fullSync) {
    var states = library.states || {}
    var writes = []
    var host = loadPlugin(filename, Object.assign({ full_sync: Boolean(fullSync) }, source.config), {
      users: { list: function () {
        return library.users.map(function (name) { return { id: 'local-' + name, username: name } })
      } },
      media: { findByProviderIds: function (q) {
        return [q.type + '-' + q.tmdb + (q.type === 'episode' ? '-' + q.season + '-' + q.episode : '')]
      } },
      watch: {
        getStates: function (userId) {
          return Object.keys(states[userId] || {}).map(function (id) { return Object.assign({ media_file_id: id }, states[userId][id]) })
        },
        setState: function (userId, id, opts) {
          writes.push(Object.assign({ userId: userId, fileId: id }, opts))
          var row = (states[userId] = states[userId] || {})[id] = states[userId][id] || { watched: false, position_seconds: 0 }
          if (typeof opts.watched === 'boolean') row.watched = opts.watched
          if (typeof opts.positionSeconds === 'number') row.position_seconds = opts.positionSeconds
        }
      }
    })
    host.writes = writes
    host.requests = []
    var answer = source.answer(library)
    host.fetch = function (url, options) {
      host.requests.push(url)
      host.clock.now += library.latency || 0
      return answer(url, options)
    }
    host.finish = function (most) {
      for (var i = 0; i < most && ('run.cursor' in host.store || host.store['run.request'] === '1'); i++) host.tick()
      assert.equal(host.store['run.cursor'], undefined, 'the run ends within ' + most + ' ticks')
      return JSON.parse(host.store['run.last'])
    }
    assert.deepEqual(host.hook('run'), {})
    return host
  }

  function many(count, make) {
    return Array.from({ length: count }, function (_, i) { return make(i) })
  }

  test('a library whose ids fill several storage keys migrates to the end and leaves none of them behind', function () {
    var host = run({
      users: ['anna', 'boris'],
      films: many(2500, function (i) { return { tmdb: 100000 + i, watched: true } }),
      series: many(2500, function (i) { return { tmdb: 200000 + i } }),
      episodes: many(2500, function (i) { return { series: i, season: 1, episode: 1, watched: true } })
    }, true)
    var last = host.finish(60)
    assert.deepEqual(last.users.map(function (u) { return [u.updated, u.unmatched] }), [[5000, 0], [5000, 0]])
    assert.deepEqual(Object.keys(host.store).filter(function (key) { return /^run\./.test(key) }), ['run.last'])
  })

  test('full sync gives a title that nobody played no watch state', function () {
    var host = run({ users: ['anna'], films: [{ tmdb: 1 }, { tmdb: 2, position: 60 }] }, true)
    var last = host.finish(3)
    assert.deepEqual(host.writes.map(function (w) { return w.fileId }), ['movie-2'])
    assert.equal(last.users[0].skipped, 1)
  })

  test('full sync counts the titles it unwatched', function () {
    var library = { users: ['anna'], films: [{ tmdb: 1 }, { tmdb: 2, watched: true }] }
    library.states = { 'local-anna': { 'movie-1': { watched: true, position_seconds: 0 } } }
    var last = run(library, true).finish(3)
    assert.equal(library.states['local-anna']['movie-1'].watched, false)
    assert.deepEqual([last.users[0].updated, last.users[0].unwatched], [1, 1])
  })

  test('a user whose library stays unreadable is skipped after five attempts and the next one still migrates', function () {
    var host = run({ users: ['anna', 'boris'], films: [{ tmdb: 1, watched: true }], broken: 'anna' })
    host.tick()
    assert.equal(JSON.parse(host.store['run.cursor']).retries, 1)
    var last = host.finish(5)
    assert.match(last.users[0].error, /500/)
    assert.equal(last.users[1].updated, 1)
    assert.ok(host.logs.some(function (line) { return /^skipping anna after 5 failed attempts: .*500/.test(line) }))
    assert.match(host.hook('last-run').text, /anna: skipped after 5 failed attempts\. .*500/)
  })

  test('a cancelled migration stays stopped and can be started again', function () {
    var host = run({ users: ['anna'], films: [{ tmdb: 1, watched: true }], series: [{ tmdb: 2 }], broken: 'anna' })
    host.tick()
    assert.equal(host.hook('last-run').busy, true)
    assert.equal(host.hook('cancel').message, 'The migration was cancelled.')
    assert.deepEqual(Object.keys(host.store).filter(function (key) { return /^run\./.test(key) }), [])
    var asked = host.requests.length
    host.tick()
    assert.equal(host.requests.length, asked)
    assert.equal(host.hook('cancel').message, 'No migration is running.')
    assert.deepEqual(host.hook('run'), {})
  })

  test('a tick ends before the web app gives up on a hook that waits for it', function () {
    var host = run({ users: ['anna'], films: many(5000, function (i) { return { tmdb: i + 1, watched: true } }), latency: 4000 }, true)
    host.tick()
    for (var i = 0; i < 3; i++) {
      var start = host.clock.now
      host.tick()
      assert.ok(host.clock.now - start < 30000, 'took ' + (host.clock.now - start) + ' ms')
    }
  })

  test('a run stored without the current format starts over', function () {
    var host = run({ users: ['anna'], films: [{ tmdb: 1, watched: true }], series: [{ tmdb: 2 }], episodes: [{ series: 0, season: 1, episode: 1, watched: true }] }, true)
    delete host.store['run.request']
    host.store['run.cursor'] = JSON.stringify({
      users: [{ remoteId: 'gone', remoteName: 'gone', matineeId: 'local-gone', stats: { updated: 0, skipped: 0, unmatched: 0, unwatched: 0 } }],
      userIdx: 0, phase: 'reconcile', sections: [], sectionIdx: 0, pass: 0, offset: 0, fullSync: true
    })
    host.store['run.universe'] = '{}'
    host.store['run.seriesmap'] = '{"1":{"tmdb":"9"}}'
    assert.equal(host.finish(3).users[0].updated, 2)
    assert.equal(host.store['run.universe'], undefined)
  })
}
