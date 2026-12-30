// Copyright (C) 2024-2026 Swissmakers GmbH
// Author: Michael André Reber
// License: AGPL-3.0-or-later
// https://github.com/getmatinee/matinee

// Emby watch-state imports preserve progress across repeated provider matches

'use strict'

var test = require('node:test')
var assert = require('node:assert/strict')
var fs = require('node:fs')
var vm = require('node:vm')
var loadPlugin = require('../../scripts/plugin-host.js').loadPlugin

function userData(watched, position) {
  return { Played: Boolean(watched), PlaybackPositionTicks: (position || 0) * 10000000 }
}

function json(body) {
  return { status: 200, headers: {}, body: JSON.stringify(body) }
}

// Answers as an Emby server that holds the library
function embyServer(library) {
  var series = (library.series || []).map(function (s, i) {
    return { Id: 'series-' + i, Type: 'Series', ProviderIds: { Tmdb: s.tmdb, Imdb: 'tt' + s.tmdb, Tvdb: s.tmdb, 'Official Website': 'https://series.test/' + s.tmdb } }
  })
  var items = (library.films || []).map(function (f, i) {
    return { Id: 'film-' + i, Type: 'Movie', ProviderIds: { Tmdb: f.tmdb }, UserData: userData(f.watched, f.position) }
  }).concat((library.episodes || []).map(function (e, i) {
    return { Id: 'episode-' + i, Type: 'Episode', SeriesId: 'series-' + e.series, ParentIndexNumber: e.season, IndexNumber: e.episode, UserData: userData(e.watched, e.position) }
  }))
  return function (url) {
    var at = new URL(url)
    if (at.pathname === '/System/Info/Public') return json({})
    if (at.pathname === '/Users') return json(library.users.map(function (name) { return { Id: 'id-' + name, Name: name } }))
    if (library.seriesDown && at.pathname === '/Items') return { status: 503, body: '' }
    if (at.pathname === '/Users/id-' + library.broken + '/Items') return { status: 500, body: '' }
    var filter = at.searchParams.get('Filters')
    var all = at.pathname === '/Items' ? series : items.filter(function (item) {
      if (filter === 'IsPlayed') return item.UserData.Played
      return filter !== 'IsResumable' || item.UserData.PlaybackPositionTicks > 0
    })
    var from = Number(at.searchParams.get('StartIndex'))
    return json({ TotalRecordCount: all.length, Items: all.slice(from, from + Number(at.searchParams.get('Limit'))) })
  }
}

require('../../scripts/watch-migration-tests.js')(require.resolve('./main.js'), function (watched, position) {
  return { UserData: userData(watched, position) }
}, { config: { server_url: 'http://media.test:8096', api_key: 'key' }, answer: embyServer })

test('a run without its series map ends after five attempts instead of leaving every episode unmatched', function () {
  var host = loadPlugin(require.resolve('./main.js'), { server_url: 'http://media.test:8096', api_key: 'key' }, {
    users: { list: function () { return [{ id: 'local-anna', username: 'anna' }] } }
  })
  host.fetch = embyServer({ users: ['anna'], seriesDown: true })
  host.hook('run')
  for (var i = 0; i < 5; i++) {
    assert.equal(host.hook('last-run').busy, true)
    host.tick()
  }
  var row = host.hook('last-run')
  assert.equal(row.busy, false)
  assert.match(row.text, /Stopped after 5 failed attempts\. The server answered 503 for \/Items\./)
})

// Loads the plugin over a stand-in server that records every request and answers the public info as that product would
function against(publicInfo) {
  var requests = []
  var context = vm.createContext({ matinee: {
    manifest: { version: 'test' },
    getConfig: function () { return { server_url: 'http://media.test:8096/', api_key: 'secret-key' } },
    http: {
      onRequest: function () {},
      fetch: function (url, options) {
        requests.push({ url: url, headers: options.headers })
        var path = url.replace('http://media.test:8096', '').split('?')[0]
        if (path === '/System/Info/Public') return { status: 200, body: JSON.stringify(publicInfo) }
        if (path === '/Users') return { status: 200, body: JSON.stringify([{ Id: 'u1', Name: 'Anna' }]) }
        return { status: 200, body: JSON.stringify({ Items: [], TotalRecordCount: 0 }) }
      }
    },
    schedule: function () {},
    log: function () {}
  } })
  vm.runInContext(fs.readFileSync(require.resolve('./main.js'), 'utf8'), context)
  return { context: context, requests: requests }
}

test('a server that names itself Jellyfin gets the key in the Authorization header and its user items from the item route', function () {
  var f = against({ ProductName: 'Jellyfin Server', ServerName: 'attic', Version: '10.11.0' })
  assert.equal(JSON.stringify(f.context.fetchRemoteUsers()), JSON.stringify([{ id: 'u1', name: 'Anna' }]))
  f.context.userItems('u1', { Filters: 'IsPlayed', Limit: 200 })
  assert.equal(f.requests.length, 3, 'the public info is asked once')
  assert.equal(JSON.stringify(f.requests[0].headers), '{}', 'the public info is asked without the key')
  assert.equal(f.requests[1].url, 'http://media.test:8096/Users')
  assert.equal(JSON.stringify(f.requests[1].headers), JSON.stringify({ Authorization: 'MediaBrowser Token="secret-key"' }))
  assert.equal(f.requests[2].url, 'http://media.test:8096/Items?userId=u1&Filters=IsPlayed&Limit=200')
  assert.equal(f.context.server().product, 'Jellyfin')
})

test('every other server is asked the Emby way, with its own header and the route per user', function () {
  for (var info of [{ ServerName: 'cellar', Version: '4.9.1.80' }, { ProductName: 'Emby Server' }, {}]) {
    var f = against(info)
    f.context.fetchRemoteUsers()
    f.context.userItems('u 1', { Filters: 'IsResumable' })
    assert.equal(JSON.stringify(f.requests[1].headers), JSON.stringify({ 'X-Emby-Token': 'secret-key' }))
    assert.equal(f.requests[2].url, 'http://media.test:8096/Users/u%201/Items?Filters=IsResumable')
    assert.equal(f.context.server().product, 'Emby')
  }
})

test('a refused request names the route and never the key', function () {
  var f = against({})
  f.context.server()
  f.context.matinee.http.fetch = function () { return { status: 401, body: '' } }
  assert.throws(function () { f.context.serverGet('/Users', { api_key: 'x' }) }, function (err) {
    return /answered 401 for \/Users$/.test(err.message) && !/secret-key/.test(err.message)
  })
})
