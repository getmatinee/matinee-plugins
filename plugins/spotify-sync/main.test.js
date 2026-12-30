// Copyright (C) 2023-2026 Swissmakers GmbH
// Author: Michael André Reber
// License: AGPL-3.0-or-later
// https://github.com/getmatinee/matinee

// Tests spotify-sync from the request to the server's track matcher and the OAuth callback to whole syncs against a stand-in Spotify

'use strict'

var test = require('node:test')
var assert = require('node:assert')
var loadPlugin = require('../../scripts/plugin-host.js').loadPlugin

// main.js registers its hooks at load time, so the host stub has to exist before the require
var store = {}
var callback = null
var hooks = {}
var config = {}
global.matinee = {
  manifest: { version: 'test' },
  log: function () {},
  debug: function () {},
  getConfig: function () { return config },
  schedule: function () {},
  storage: {
    get: function (key) { return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null },
    set: function (key, value) { store[key] = value },
    delete: function (key) { delete store[key] }
  },
  http: {
    fetch: function () { throw new Error('no network in tests') },
    onRequest: function (name, fn) { hooks[name] = fn },
    onCallback: function (fn) { callback = fn }
  }
}

var plugin = require('./main.js')
var matchTrack = plugin.matchTrack

test('the server matcher gets every artist, the duration and the ISRC of a track', function () {
  var asked = null
  global.matinee.music = {
    matchTrack: function (def) {
      asked = def
      return { media_file_id: 'file-1' }
    }
  }
  var answer = matchTrack({
    name: 'Shut Your Mouth',
    artists: [{ name: 'PAIN' }, { name: 'Peter Tagtgren' }],
    album: { name: 'Dancing with the Dead' },
    duration_ms: 203000,
    external_ids: { isrc: 'SEWNM0500101' }
  }, 'anna')
  assert.deepStrictEqual(asked, {
    title: 'Shut Your Mouth',
    artists: ['PAIN', 'Peter Tagtgren'],
    album: 'Dancing with the Dead',
    duration_ms: 203000,
    isrc: 'SEWNM0500101',
    username: 'anna'
  })
  assert.strictEqual(answer.media_file_id, 'file-1')
})

test('a track without duration or ISRC still reaches the matcher with empty values', function () {
  var asked = null
  global.matinee.music = {
    matchTrack: function (def) {
      asked = def
      return null
    }
  }
  assert.strictEqual(matchTrack({ name: 'Home', artists: [{ name: 'Sia' }] }, 'anna'), null)
  assert.strictEqual(asked.duration_ms, 0)
  assert.strictEqual(asked.isrc, '')
  assert.strictEqual(asked.album, '')
})

test('a stray callback hit does not cancel the connect in progress', function () {
  store = {}
  var pending = JSON.stringify({ state: 'right', verifier: 'v', redirectUri: 'https://host/api/plugins/spotify-sync/callback', createdAt: Date.now() })
  store['oauth.pending'] = pending
  var answer = callback({ query: { state: 'forged', code: 'x' }, webUrl: 'https://host' })
  assert.match(answer.redirect, /spotify=error$/)
  assert.strictEqual(store['oauth.pending'], pending)

  answer = callback({ query: { state: 'right', error: 'access_denied' }, webUrl: 'https://host' })
  assert.match(answer.redirect, /spotify=error$/)
  assert.strictEqual(store['oauth.pending'], undefined)
})

function hook(name, req) {
  return JSON.parse(hooks[name](req || { webUrl: 'https://host' }).body)
}

test('the connection row carries no sync progress, the sync status row below "Sync now" does', function () {
  store = { 'oauth.tokens': JSON.stringify({ access_token: 'a' }), 'oauth.profile': JSON.stringify({ name: 'Mi Re' }) }
  store['sync.cursor'] = JSON.stringify({ playlists: ['a', 'b', 'c', 'd'], idx: 1, offset: 120, total: 300 })
  var connection = hook('status')
  assert.strictEqual(connection.text, 'Connected as Mi Re.')
  assert.strictEqual(connection.busy, undefined)

  var last = hook('sync-status')
  assert.strictEqual(last.text, 'Syncing playlist 2 of 4, track 120 of 300')
  assert.strictEqual(last.busy, true)
  assert.strictEqual(last.progress, 25)

  store = {}
  assert.deepStrictEqual(hook('sync-status'), { text: 'No sync has run yet.', busy: false })
})

test('"Sync now" during a run adds the newly ticked playlists to that run and keeps its place', function () {
  store = { 'sync.cursor': JSON.stringify({ playlists: ['a', 'b'], idx: 1, offset: 40, total: 90 }) }
  config = { playlists: ['a', 'b', 'c', 'd'] }
  assert.strictEqual(hook('sync-now').message, 'Added 2 playlists to the running sync.')
  var cursor = JSON.parse(store['sync.cursor'])
  assert.deepStrictEqual(cursor.playlists, ['a', 'b', 'c', 'd'])
  assert.strictEqual(cursor.idx, 1)
  assert.strictEqual(cursor.offset, 40)

  assert.strictEqual(hook('sync-now').message, 'A sync is already running.')
  assert.strictEqual(store['sync.request'], undefined)

  store = {}
  assert.deepStrictEqual(hook('sync-now'), {})
  assert.strictEqual(store['sync.request'], '1')
  config = {}
})

function spotifyTrack(id) {
  return { item: { id: id, name: 'Title ' + id, type: 'track', artists: [], duration_ms: 1000 } }
}

function json(body, status) {
  return { status: status || 200, headers: {}, body: JSON.stringify(body) }
}

// Spotify playlists by id next to the Matinee playlists of the host. Track ids that start with "x" have no local file
function world(spotify, playlists) {
  var rows = playlists || []
  function find(id) { return rows.filter(function (p) { return p.id === id })[0] }
  var host = loadPlugin(require.resolve('./main.js'), { playlists: Object.keys(spotify), owner_username: 'anna' }, {
    music: { matchTrack: function (q) { return / x/.test(q.title) ? null : { media_file_id: 'file of ' + q.title } } },
    playlists: {
      list: function () { return rows.map(function (p) { return { id: p.id, name: p.name, owner_username: p.owner || 'anna', track_count: p.tracks.length } }) },
      get: function (id) { return { id: id, name: find(id).name, tracks: [], ghost_tracks: find(id).ghosts.slice() } },
      create: function (owner, name) {
        var taken = rows.filter(function (p) { return p.name === name && (p.owner || 'anna') === owner })[0]
        if (taken) return taken.id
        rows.push({ id: 'pl-' + (rows.length + 1), name: name, owner: owner, tracks: [], ghosts: [] })
        return rows[rows.length - 1].id
      },
      addTrack: function (id, file, def) {
        var p = find(id)
        p.tracks = p.tracks.filter(function (t) { return t.external_id !== def.external_id }).concat([def])
        p.ghosts = p.ghosts.filter(function (g) { return g.external_id !== def.external_id })
      },
      addGhostTrack: function (id, def) {
        var p = find(id)
        p.ghosts = p.ghosts.filter(function (g) { return g.external_id !== def.external_id }).concat([Object.assign({ id: 'ghost-' + def.external_id }, def)])
      },
      removeGhostTrack: function (ghostId) {
        rows.forEach(function (p) { p.ghosts = p.ghosts.filter(function (g) { return g.id !== ghostId }) })
      },
      clearGhostTracks: function (id, source) { find(id).ghosts = find(id).ghosts.filter(function (g) { return g.source !== source }) },
      reconcileTracks: function (id, source, seen) {
        var before = find(id).tracks.length
        find(id).tracks = find(id).tracks.filter(function (t) { return t.source !== source || seen.indexOf(t.external_id) !== -1 })
        return before - find(id).tracks.length
      }
    }
  })
  host.rows = rows
  host.store['oauth.tokens'] = JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_at: host.clock.now + 365 * 24 * 3600 * 1000 })
  host.answer = function (id, offset, limit) {
    return json({ total: spotify[id].tracks.length, items: spotify[id].tracks.slice(offset, offset + limit).map(spotifyTrack) })
  }
  host.fetch = function (url) {
    var at = new URL(url)
    var id = at.pathname.split('/')[3]
    if (!/\/items$/.test(at.pathname)) return json({ name: spotify[id].name })
    return host.answer(id, Number(at.searchParams.get('offset')), Number(at.searchParams.get('limit')))
  }
  host.sync = function () {
    host.hook('sync-now')
    for (var i = 0; i < 20 && (host.store['sync.cursor'] || host.store['sync.request']); i++) host.tick()
    assert.strictEqual(host.store['sync.cursor'], undefined, 'the sync ends')
  }
  host.contents = function () {
    return rows.map(function (p) { return [p.name, p.tracks.map(function (t) { return t.external_id || t.title }), p.ghosts.map(function (g) { return g.external_id })] })
  }
  return host
}

// The host runs hooks and ticks of one plugin one at a time, so "Sync now" always lands between two ticks
test('playlists added by "Sync now" between two ticks are synced by the next tick', function () {
  var host = world({ a: { name: 'First', tracks: ['1'] }, b: { name: 'Second', tracks: ['2'] } })
  var answer = host.answer
  host.config.playlists = ['a']
  host.answer = function () { return json({}, 500) }
  host.hook('sync-now')
  host.tick()
  assert.deepStrictEqual(JSON.parse(host.store['sync.cursor']).playlists, ['a'])

  host.answer = answer
  host.config.playlists = ['a', 'b']
  assert.strictEqual(host.hook('sync-now').message, 'Added 1 playlist to the running sync.')
  host.tick()
  assert.deepStrictEqual(host.contents(), [['First', ['1'], []], ['Second', ['2'], []]])
  assert.strictEqual(JSON.parse(host.store['sync.last']).stats.matched, 2)
})

test('a playlist of 4000 tracks syncs whole and still loses what Spotify dropped', function () {
  var tracks = Array.from({ length: 4000 }, function (_, i) { return 'track0000000000' + (100000 + i) })
  var spotify = { a: { name: 'Everything', tracks: tracks } }
  var host = world(spotify)
  host.sync()
  assert.strictEqual(host.rows[0].tracks.length, 4000)
  spotify.a.tracks = tracks.slice(1)
  host.sync()
  assert.strictEqual(host.rows[0].tracks.length, 3999)
  assert.deepStrictEqual(Object.keys(host.store).filter(function (key) { return /^sync\.(seen|cursor)/.test(key) }), [])
})

test('two Spotify playlists of one name keep a Matinee playlist each across syncs', function () {
  var host = world({ a: { name: 'Mix', tracks: ['1', '2'] }, b: { name: 'Mix', tracks: ['3'] } })
  host.sync()
  host.sync()
  assert.deepStrictEqual(host.contents(), [['Mix', ['1', '2'], []], ['Mix (2)', ['3'], []]])
})

test('a playlist renamed on Spotify keeps its Matinee playlist', function () {
  var spotify = { a: { name: 'Summer', tracks: ['1'] } }
  var host = world(spotify)
  host.sync()
  spotify.a.name = 'Summer 2026'
  spotify.a.tracks = ['1', '2']
  host.sync()
  assert.deepStrictEqual(host.contents(), [['Summer', ['1', '2'], []]])
})

test('a playlist the owner made stays untouched when Spotify has one of the same name', function () {
  var host = world({ a: { name: 'Mix', tracks: ['1'] } }, [{ id: 'own', name: 'Mix', tracks: [{ title: 'by hand' }], ghosts: [] }])
  host.sync()
  assert.deepStrictEqual(host.contents(), [['Mix', ['by hand'], []], ['Mix (2)', ['1'], []]])
})

test('a playlist synced before links were stored is taken over once and not doubled', function () {
  var synced = { id: 'old', name: 'Mix', tracks: [{ source: 'spotify', external_id: '1' }], ghosts: [] }
  var host = world({ a: { name: 'Mix', tracks: ['1'] }, b: { name: 'Mix', tracks: ['2'] } }, [synced])
  host.store['sync.last'] = JSON.stringify({ completedAt: 1 })
  host.sync()
  assert.deepStrictEqual(host.contents(), [['Mix', ['1'], []], ['Mix (2)', ['2'], []]])
  assert.strictEqual(host.rows[0].id, 'old')
})

test('a playlist that still lists unavailable Spotify tracks counts as synced even without a link', function () {
  var host = world({ a: { name: 'Mix', tracks: ['1', 'x2'] } }, [{ id: 'old', name: 'Mix', tracks: [], ghosts: [{ id: 'g', source: 'spotify', external_id: 'x2' }] }])
  host.store['sync.links'] = '{}'
  host.sync()
  assert.deepStrictEqual(host.contents(), [['Mix', ['1'], ['x2']]])
})

test('another playlist owner gets a playlist of their own', function () {
  var host = world({ a: { name: 'Mix', tracks: ['1'] } })
  host.sync()
  host.config.owner_username = 'Boris'
  host.sync()
  assert.deepStrictEqual(host.rows.map(function (p) { return [p.owner, p.name, p.tracks.length] }), [['anna', 'Mix', 1], ['Boris', 'Mix', 1]])
})

test('a sync stored without the current format starts over in the playlists it filled', function () {
  var half = { id: 'half', name: 'Mix', tracks: [{ source: 'spotify', external_id: '1' }], ghosts: [] }
  var host = world({ a: { name: 'Mix', tracks: ['1', '2'] } }, [half])
  host.store['sync.cursor'] = JSON.stringify({ playlists: ['a'], idx: 0, offset: 1, total: 2, matineePlaylistId: 'half', spotifyName: 'Mix', seen: ['1'], stats: { matched: 1, ghosts: 0 } })
  host.tick()
  assert.deepStrictEqual(host.contents(), [['Mix', ['1', '2'], []]])
  assert.strictEqual(JSON.parse(host.store['sync.last']).stats.matched, 2)
})

test('unavailable entries stay when a later page fails and go once Spotify drops them', function () {
  var tracks = Array.from({ length: 60 }, function (_, i) { return 'x' + i })
  var spotify = { a: { name: 'Mix', tracks: tracks } }
  var host = world(spotify)
  host.sync()
  var answer = host.answer
  host.answer = function (id, offset, limit) { return offset > 0 ? json({}, 500) : answer(id, offset, limit) }
  host.sync()
  assert.strictEqual(host.rows[0].ghosts.length, 60)
  host.answer = answer
  spotify.a.tracks = tracks.slice(1)
  host.sync()
  assert.deepStrictEqual(host.rows[0].ghosts.map(function (g) { return g.external_id }), tracks.slice(1))
})

function expired(host) {
  host.store['oauth.tokens'] = JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_at: 0 })
}

test('an outage while the login is renewed pauses the sync instead of ending it', function () {
  var host = world({ a: { name: 'Mix', tracks: Array.from({ length: 50 }, function (_, i) { return 't' + i }) } })
  var api = host.fetch
  var down = false
  host.fetch = function (url) {
    if (!/accounts\.spotify\.com/.test(url)) return api(url)
    return down ? { status: 503, headers: {}, body: 'busy' } : json({ access_token: 'b', expires_in: 3600 })
  }
  host.answer = (function (answer) {
    return function (id, offset, limit) {
      if (offset > 0 && !down) {
        expired(host)
        down = true
        return json({}, 500)
      }
      return answer(id, offset, limit)
    }
  })(host.answer)
  host.hook('sync-now')
  host.tick()
  host.tick()
  assert.strictEqual(JSON.parse(host.store['sync.cursor']).offset, 40)
  assert.match(host.hook('status').text, /^Connected as/)

  host.fetch = function (url) { return /accounts\.spotify\.com/.test(url) ? json({ access_token: 'b', expires_in: 3600 }) : api(url) }
  host.tick()
  assert.strictEqual(host.rows[0].tracks.length, 50)
})

test('access withdrawn at Spotify ends the connection the settings show', function () {
  var host = world({ a: { name: 'Mix', tracks: ['1'] } })
  expired(host)
  host.fetch = function () { return json({ error: 'invalid_grant' }, 400) }
  host.hook('sync-now')
  host.tick()
  assert.strictEqual(host.store['oauth.tokens'], undefined)
  assert.match(host.hook('status', { baseUrl: 'https://host/api' }).text, /^Not connected/)
})
