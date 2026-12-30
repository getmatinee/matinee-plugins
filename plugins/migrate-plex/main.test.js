// Copyright (C) 2024-2026 Swissmakers GmbH
// Author: Michael André Reber
// License: AGPL-3.0-or-later
// https://github.com/getmatinee/matinee

// Tests migrate-plex against a stand-in Plex server, from single titles to whole runs, the link code and the shared accounts

'use strict'

var test = require('node:test')
var assert = require('node:assert/strict')
var loadPlugin = require('../../scripts/plugin-host.js').loadPlugin

function json(body) {
  return { status: 200, headers: {}, body: JSON.stringify(body) }
}

function played(watched, position) {
  return { viewCount: watched ? 1 : 0, viewOffset: (position || 0) * 1000 }
}

function guids(tmdb) {
  return { Guid: [{ id: 'tmdb://' + tmdb }, { id: 'imdb://tt' + tmdb }, { id: 'tvdb://' + tmdb }] }
}

// Answers as plex.tv and as a Plex server that holds the library. The first user owns it and the others are Home users
function plexServer(library) {
  var owner = library.users[0]
  var sections = {
    1: (library.films || []).map(function (f, i) { return Object.assign({ ratingKey: String(i) }, guids(f.tmdb), played(f.watched, f.position)) }),
    2: (library.series || []).map(function (s, i) { return Object.assign({ ratingKey: String(100000 + i) }, guids(s.tmdb)) }),
    4: (library.episodes || []).map(function (e) {
      return Object.assign({ grandparentRatingKey: String(100000 + e.series), parentIndex: e.season, index: e.episode }, played(e.watched, e.position))
    })
  }
  return function (url, options) {
    var at = new URL(url)
    var user = options.headers['X-Plex-Token'] === 'owner-token' ? owner : String(options.headers['X-Plex-Token']).replace('token-', '')
    if (at.pathname === '/api/v2/user') return json({ username: owner })
    if (at.pathname === '/api/v2/home/users') {
      return json({ users: library.users.slice(1).map(function (name) { return { uuid: name, username: name } }) })
    }
    if (at.pathname === '/accounts') return json({ MediaContainer: { Account: [] } })
    var switched = /\/home\/users\/([^/]+)\/switch$/.exec(at.pathname)
    if (switched) return json({ authToken: 'token-' + switched[1] })
    if (user === library.broken) return { status: 500, body: '' }
    if (at.pathname === '/library/sections') {
      return json({ MediaContainer: { Directory: [{ key: '1', type: 'movie' }, { key: '2', type: 'show' }] } })
    }
    var all = sections[at.searchParams.get('type')]
    var from = Number(at.searchParams.get('X-Plex-Container-Start'))
    return json({ MediaContainer: { totalSize: all.length, Metadata: all.slice(from, from + Number(at.searchParams.get('X-Plex-Container-Size'))) } })
  }
}

require('../../scripts/watch-migration-tests.js')(require.resolve('./main.js'), played, {
  config: { server_url: 'http://plex.test:32400', plex_token: 'owner-token' },
  answer: plexServer
})

function load(config, extra) {
  return loadPlugin(require.resolve('./main.js'), Object.assign({ server_url: 'http://plex.test:32400' }, config), extra)
}

test('a link code outlives a failed poll and goes away once plex.tv no longer knows it', function () {
  var host = load()
  host.fetch = function () { return json({ id: 7, code: 'ABCD' }) }
  host.hook('connect')
  var failures = [
    function () { throw new Error('connection reset') },
    function () { return { status: 502, body: '' } }
  ]
  failures.forEach(function (fail) {
    host.fetch = fail
    assert.match(host.hook('status').text, /Enter code ABCD/)
  })
  host.fetch = function () { return { status: 404, body: '' } }
  assert.match(host.hook('status').text, /not linked/)
  assert.equal(host.store.pin, undefined)
})

// The history lists the newest play first
function sharedAccount(history) {
  var writes = []
  var host = load({ plex_token: 'owner-token' }, {
    users: { list: function () { return [{ id: 'local-guest', username: 'guest' }] } },
    media: { findByProviderIds: function (q) { return ['movie-' + q.tmdb] } },
    watch: {
      getStates: function () { return [] },
      setState: function (userId, fileId, opts) { writes.push({ fileId: fileId, lastPlayedAt: opts.lastPlayedAt }) }
    }
  })
  host.fetch = function (url) {
    var at = new URL(url)
    if (at.pathname === '/api/v2/user') return json({ username: 'owner' })
    if (at.pathname === '/api/v2/home/users') return json({ users: [] })
    if (at.pathname === '/accounts') return json({ MediaContainer: { Account: [{ id: 1, name: 'owner' }, { id: 5, name: 'guest' }] } })
    if (at.pathname === '/status/sessions/history/all') {
      var from = Number(at.searchParams.get('X-Plex-Container-Start'))
      return json({ MediaContainer: { totalSize: history.length, Metadata: history.slice(from, from + Number(at.searchParams.get('X-Plex-Container-Size'))) } })
    }
    return json({ MediaContainer: { Metadata: [guids(at.pathname.split('/').pop())] } })
  }
  host.hook('run')
  for (var i = 0; i < 100 && (host.store['run.cursor'] || host.store['run.request']); i++) host.tick()
  assert.equal(host.store['run.cursor'], undefined)
  return writes
}

test('a title a shared account played twice keeps the date of the newest play', function () {
  assert.deepEqual(sharedAccount([
    { type: 'movie', ratingKey: '3', viewedAt: 1700000000 },
    { type: 'movie', ratingKey: '3', viewedAt: 1600000000 }
  ]), [{ fileId: 'movie-3', lastPlayedAt: new Date(1700000000 * 1000).toISOString() }])
})

test('a shared account with a history of several thousand titles migrates to the end', function () {
  var history = Array.from({ length: 3000 }, function (_, i) { return { type: 'movie', ratingKey: String(500000 + i), viewedAt: 1700000000 - i } })
  assert.equal(sharedAccount(history).length, 3000)
})

test('a paired user Plex does not list is named in the log together with the request that failed', function () {
  var host = load({ plex_token: 'owner-token', user_pairs: { owner: 'local-anna', 'uuid-boris': 'local-boris' } }, {
    users: { list: function () { return [{ id: 'local-anna', username: 'anna' }, { id: 'local-boris', username: 'boris' }] } },
    watch: { getStates: function () { return [] } }
  })
  var answer = plexServer({ users: ['anna'] })
  host.fetch = function (url, options) {
    return /\/home\/users$/.test(url) ? { status: 503, body: '' } : answer(url, options)
  }
  host.hook('run')
  host.tick()
  assert.ok(host.logs.some(function (line) { return /^could not read the Plex Home users: Plex answered 503/.test(line) }), host.logs.join('\n'))
  assert.ok(host.logs.some(function (line) { return /^skipping the Plex user paired with boris/.test(line) }))
})

test('a Home user token Plex has retired is asked for again on the next attempt', function () {
  var issued = 0
  var host = load({ plex_token: 'owner-token' }, {
    users: { list: function () { return [{ id: 'local-boris', username: 'boris' }] } },
    media: { findByProviderIds: function () { return [] } },
    watch: { getStates: function () { return [] } }
  })
  var answer = plexServer({ users: ['anna', 'boris'], films: [{ tmdb: 1, watched: true }] })
  host.fetch = function (url, options) {
    if (/\/switch$/.test(url)) return json({ authToken: 'token-' + (++issued) })
    if (options.headers['X-Plex-Token'] === 'token-1') return { status: 401, body: '' }
    return answer(url, options)
  }
  host.hook('run')
  host.tick()
  host.tick()
  assert.equal(host.store['run.cursor'], undefined)
  assert.equal(JSON.parse(host.store['run.last']).users[0].error, undefined)
})
