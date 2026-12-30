// Copyright (C) 2024-2026 Swissmakers GmbH
// Author: Michael André Reber
// License: AGPL-3.0-or-later
// https://github.com/getmatinee/matinee

// TubeArchivist libraries keep every video a half-read server did not list, and watched marks follow the side that changed

'use strict'

var test = require('node:test')
var assert = require('node:assert/strict')
var loadPlugin = require('../../scripts/plugin-host.js').loadPlugin

var USER = 'local-anna'

// Lists like TubeArchivist 0.6.1, two entries a page
function tube(channels) {
  var server = { channels: channels, posts: [], requests: 0, token: 'right', down: false, page: function () {} }
  function videos() {
    return Object.keys(server.channels).reduce(function (all, id) {
      return all.concat(server.channels[id].map(function (video) { return Object.assign({ channel: id }, video) }))
    }, [])
  }
  function full(video) {
    return {
      youtube_id: video.id, title: 'Video ' + video.id, description: 'About', published: video.date + 'T00:00:00+00:00',
      date_downloaded: video.added || 1700000000, media_url: '/media/stream/' + video.channel + '/' + video.id + '%20x.mp4', media_size: 10,
      vid_thumb_url: '/media/thumb/video/' + video.id + '.jpg', vid_type: video.type || 'videos',
      streams: [{ type: 'video', index: 0, codec: 'vp9', width: 1920, height: 1080 }, { type: 'audio', index: 1, codec: 'opus' }],
      player: { watched: video.watched === true, watched_date: video.watchedAt, duration: 61 },
      subtitles: [{ ext: 'vtt', lang: 'en', source: 'auto', media_url: '/auto' }, { ext: 'vtt', lang: 'en', source: 'user', media_url: '/user' }, { ext: 'json3', lang: 'de', media_url: '/json' }]
    }
  }
  function json(status, body) {
    return { status: status, headers: {}, body: JSON.stringify(body) }
  }
  function paged(list, at) {
    var number = Number(at.searchParams.get('page')) || 1
    var part = list.slice((number - 1) * 2, number * 2)
    if (!part.length) return json(404, { error: 'not found' })
    var pages = Math.ceil(list.length / 2)
    return json(200, { data: part, paginate: { current_page: number, last_page: number < pages ? pages : false, total_hits: list.length, max_hits: false } })
  }
  server.fetch = function (url, options) {
    server.requests++
    if (server.down) throw new Error((options.method || 'GET') + ' ' + url + ': connection refused')
    if (options.headers.Authorization !== 'Token ' + server.token) return json(403, { detail: 'no' })
    var at = new URL(url)
    if (at.pathname === '/api/ping/') return json(200, { response: 'pong', user: 1, version: 'v0.6.1' })
    if (at.pathname === '/api/channel/') {
      return paged(Object.keys(server.channels).map(function (id) {
        return { channel_id: id, channel_name: 'Channel ' + id, channel_description: 'Text', channel_thumb_url: '/thumb/' + id, channel_banner_url: '/banner/' + id, channel_tvart_url: null }
      }), at)
    }
    if (at.pathname === '/api/watched/') {
      var body = JSON.parse(options.body)
      server.posts.push(body.id + (body.is_watched ? ' watched' : ' unwatched'))
      videos()
      Object.keys(server.channels).forEach(function (id) {
        server.channels[id].forEach(function (video) { if (video.id === body.id) video.watched = body.is_watched })
      })
      return json(200, { message: 'success' })
    }
    if (at.pathname === '/api/video/') {
      server.page(at)
      var list = videos().filter(function (video) { return !at.searchParams.get('channel') || video.channel === at.searchParams.get('channel') })
      var key = at.searchParams.get('sort') === 'downloaded' ? function (v) { return -(v.added || 1700000000) } : function (v) { return Date.parse(v.date) }
      return paged(list.sort(function (a, b) { return key(a) - key(b) }).map(full), at)
    }
    var one = videos().filter(function (video) { return at.pathname === '/api/video/' + video.id + '/' })[0]
    return one ? json(200, full(one)) : json(404, { error: 'video not found' })
  }
  return server
}

// Matinee with one catalog that outlives a reload of the plugin, as the real one does
function matinee(server, settings) {
  var world = { episodes: {}, opened: {}, syncs: [], pruned: [], removed: [], states: {}, users: [{ id: USER, username: 'anna' }], store: {} }
  world.entry = Object.assign({ id: 'home', name: 'Videos', url: 'http://tube.test:8000/', token: 'right' }, settings)
  world.load = function () {
    var onSync
    var host = loadPlugin(require.resolve('./main.js'), { servers: [world.entry] }, {
      libraries: {
        open: function (def) {
          var created = !world.opened[def.key]
          world.opened[def.key] = def
          return { id: 'library', created: created, folderFound: def.folder === '/tube' }
        },
        put: function (key, batch) {
          batch.episodes.forEach(function (episode) { world.episodes[episode.id] = Object.assign({ series: batch.series }, episode) })
          return { added: 0, replaced: 0, local: batch.episodes.length }
        },
        prune: function (key, keep) {
          assert.ok(keep.length > 0)
          world.pruned.push(Object.keys(world.episodes).filter(function (id) { return keep.indexOf(id) < 0 }).sort().join())
          Object.keys(world.episodes).forEach(function (id) { if (keep.indexOf(id) < 0) delete world.episodes[id] })
        },
        files: function () {
          return Object.keys(world.episodes).reduce(function (files, id) { files[id] = 'file-' + id; return files }, {})
        },
        sync: function (key, options) { world.syncs.push(options && options.asked ? 'asked' : 'found'); return true },
        remove: function (key) { world.removed.push(key); delete world.opened[key] },
        onSync: function (fn) { onSync = fn }
      },
      users: { list: function () { return world.users } },
      watch: {
        getStates: function (user) {
          return Object.keys(world.states).map(function (file) { return Object.assign({ media_file_id: file }, world.states[file]) })
        },
        setState: function (user, file, state) {
          if (state.watched) world.states[file] = state
          else delete world.states[file]
        }
      }
    }, world.store)
    host.fetch = function (url, options) { return server.fetch(url, options) }
    world.host = host
    world.step = function (step) { return onSync({ key: 'home', step: step }) }
    world.sync = function () {
      for (var step = 0; step < 500; step++) {
        var answer = world.step(step)
        if (answer.message) (world.lines = world.lines || []).push(answer.message)
        if (answer.done) return answer
      }
      throw new Error('the sync did not end')
    }
    world.status = function () { return host.hook('status', { query: { item: 'home' } }) }
    return world
  }
  return world.load()
}

function videos() {
  return { UCa: [{ id: 'a1', date: '2023-05-01' }, { id: 'a2', date: '2023-05-02' }, { id: 'a3', date: '2024-01-01' }], UCb: [{ id: 'b1', date: '2022-01-01' }] }
}

function connected(server, settings) {
  var world = matinee(server, settings)
  world.status()
  world.sync()
  return world
}

function watched(world, id) {
  world.states['file-' + id] = { watched: true }
}

test('channels, years and videos reach the library with their codecs, pictures and the better subtitle', function () {
  var world = connected(tube(videos()))
  assert.deepEqual(Object.keys(world.episodes).sort(), ['a1', 'a2', 'a3', 'b1'])
  var episode = world.episodes.a3
  assert.equal(episode.season, 2024)
  assert.equal(episode.date, '2024-01-01')
  assert.equal(episode.file, 'UCa/a3 x.mp4')
  assert.equal(episode.videoCodec, 'vp9')
  assert.equal(JSON.stringify(episode.audio), '[{"index":1,"codec":"opus"}]')
  assert.equal(JSON.stringify(episode.subtitles), '[{"language":"en","url":"/user"}]')
  assert.equal(episode.series.title, 'Channel UCa')
  assert.equal(episode.series.backdrop, '/banner/UCa')
  assert.equal(world.opened.home.baseUrl, 'http://tube.test:8000')
  assert.equal(world.opened.home.squarePosters, true)
  assert.equal(world.opened.home.newestFirst, true)
  assert.equal(world.status().text, 'Connected to TubeArchivist 0.6.1.\n4 videos in 2 channels.')
})

test('a wrong address or token leaves no library behind and says why', function () {
  var server = tube(videos())
  var world = matinee(server, { token: 'wrong' })
  assert.equal(world.status().text, 'TubeArchivist refuses the API token.')
  world.host.clock.now += 61000
  server.fetch = function () { return { status: 400, headers: {}, body: '<h1>Bad Request</h1>' } }
  assert.match(world.status().text, /Add it to TA_HOST/)
  world.host.clock.now += 61000
  server.fetch = function () { return { status: 200, headers: {}, body: '<html>' } }
  assert.match(world.status().text, /not as TubeArchivist/)
  assert.deepEqual(world.opened, {})
  assert.equal(matinee(tube({}), { token: '', name: '' }).status().text, 'Enter the library name and the API token.')
})

test('the status row asks the server once a minute, not with every poll', function () {
  var server = tube(videos())
  var world = matinee(server)
  world.status()
  var asked = server.requests
  world.status()
  assert.equal(server.requests, asked)
})

test('an unreachable server is reported without the address the settings show already', function () {
  var server = tube({ one: [{ id: 'a', date: '2024-01-01' }] })
  server.down = true
  assert.equal(matinee(server).status().text, 'Could not reach the server. connection refused')
})

test('a known library opens after a restart while the server is off', function () {
  var server = tube(videos())
  var world = connected(server)
  server.down = true
  for (var restart = 0; restart < 2; restart++) {
    world.opened = {}
    world.load()
    assert.ok(world.opened.home)
  }
})

test('a deleted video leaves the library, and nothing leaves after an incomplete or empty answer', function () {
  var server = tube(videos())
  var world = connected(server)
  server.channels.UCa.splice(1, 1)
  world.sync()
  assert.equal(world.pruned.pop(), 'a2')

  world.pruned = []
  var all = server.channels
  server.channels = {}
  world.sync()
  server.channels = { UCa: all.UCa }
  server.page = function (at) {
    // The channel index lost a channel whose videos the server still counts
    server.channels = at.searchParams.get('sort') === 'downloaded' ? all : { UCa: all.UCa }
  }
  world.sync()
  assert.deepEqual(world.pruned, [])
  assert.match(world.lines.join(), /lists no videos.*reports 3 videos and lists 2/)
  assert.ok(world.episodes.b1)
})

test('a video deleted while its channel is read hides no other video', function () {
  var server = tube(videos())
  var world = connected(server)
  world.pruned = []
  var gone = false
  server.page = function (at) {
    if (at.searchParams.get('page') === '2' && !gone) {
      gone = true
      server.channels.UCa.shift()
    }
  }
  world.sync()
  assert.deepEqual(world.pruned, [])
  assert.ok(world.episodes.a3)
})

test('one dropped connection does not end the sync, and a refused token does at once', function () {
  var server = tube(videos())
  var world = matinee(server)
  world.status()
  var fetch = server.fetch
  var calls = 0
  server.fetch = function (url, options) {
    if (++calls % 3 === 0) throw new Error('connection reset')
    return fetch(url, options)
  }
  assert.equal(world.sync().message, 'Read 4 videos in 2 channels')
  server.fetch = fetch
  server.token = 'changed'
  assert.throws(world.sync, /refuses the API token/)
})

test('Shorts and livestreams stay out when they are switched off, and leave when that changes', function () {
  var channels = videos()
  channels.UCa[0].type = 'shorts'
  channels.UCa[1].type = 'streams'
  var world = connected(tube(channels))
  assert.equal(Object.keys(world.episodes).length, 4)
  world.entry.skip_shorts = true
  world.entry.skip_streams = true
  world.syncs = []
  world.load()
  assert.deepEqual(world.syncs, ['asked'])
  world.sync()
  assert.equal(world.pruned.pop(), 'a1,a2')
  world.syncs = []
  world.load()
  assert.deepEqual(world.syncs, [])
})

test('the quarter-hour check asks for a sync only when something was downloaded or deleted', function () {
  var server = tube(videos())
  var world = connected(server)
  world.syncs = []
  world.host.tick()
  assert.deepEqual(world.syncs, [])
  server.channels.UCb.push({ id: 'b2', date: '2021-01-01', added: 1700009999 })
  world.host.tick()
  assert.deepEqual(world.syncs, ['found'])
  world.sync()
  world.syncs = []
  server.channels.UCb.pop()
  world.host.tick()
  assert.deepEqual(world.syncs, ['found'])
})

test('the first mark sync joins both sides and posts only what TubeArchivist does not know', function () {
  var channels = videos()
  channels.UCa[0].watched = true
  channels.UCa[0].watchedAt = 1600000000
  channels.UCa[1].watched = true
  var server = tube(channels)
  var world = matinee(server, { watch_user: USER })
  world.status()
  watched(world, 'a2')
  watched(world, 'b1')
  world.sync()
  assert.deepEqual(server.posts, ['b1 watched'])
  assert.deepEqual(Object.keys(world.states).sort(), ['file-a1', 'file-a2', 'file-b1'])
  assert.equal(world.states['file-a1'].lastPlayedAt, '2020-09-13T12:26:40.000Z')
  world.sync()
  world.host.tick()
  assert.deepEqual(server.posts, ['b1 watched'])
})

test('marks follow the side that changed since the last sync', function () {
  var server = tube(videos())
  var world = connected(server, { watch_user: USER })
  watched(world, 'a1')
  watched(world, 'a2')
  world.host.tick()
  assert.deepEqual(server.posts, ['a1 watched', 'a2 watched'])
  delete world.states['file-a1']
  world.host.tick()
  assert.equal(server.posts.pop(), 'a1 unwatched')
  server.channels.UCa[1].watched = false
  server.channels.UCb[0].watched = true
  world.sync()
  assert.deepEqual(Object.keys(world.states), ['file-b1'])
  assert.equal(server.posts.length, 2)
})

test('a deleted user or a library that was created again unwatches nothing in TubeArchivist', function () {
  var server = tube(videos())
  var world = connected(server, { watch_user: USER })
  watched(world, 'a1')
  world.host.tick()
  server.posts = []
  var states = world.states
  world.states = {}
  world.users = []
  world.host.tick()
  world.sync()
  world.users = [{ id: USER, username: 'anna' }]
  world.opened = {}
  world.load()
  world.host.tick()
  world.sync()
  assert.deepEqual(server.posts, [])
  assert.deepEqual(Object.keys(world.states), Object.keys(states))
})

test('marks of a library with ten thousand videos fit into the storage', function () {
  var many = []
  for (var i = 0; i < 10000; i++) many.push({ id: 'video-' + String(i).padStart(5, '0'), date: '2023-01-01', watched: true })
  var world = matinee(tube({ UCa: [] }), { watch_user: USER })
  world.status()
  var plugin = world.host.plugin
  var remote = {}
  many.forEach(function (video) {
    world.episodes[video.id] = {}
    remote[video.id] = { watched: true, at: 1600000000 }
  })
  assert.equal(plugin.mergeMarks(world.entry, remote, Infinity), true)
  assert.equal(Object.keys(plugin.syncedMarks(world.entry)).length, 10000)
})

test('removing a server removes its library and everything stored about it', function () {
  var world = connected(tube(videos()), { watch_user: USER })
  world.host.hook('remove', { query: { item: 'home' } })
  assert.deepEqual(world.removed, ['home'])
  assert.deepEqual(world.store, {})
})

test('a cancelled scan does not leave the status row busy', function () {
  var world = matinee(tube(videos()))
  world.status()
  world.step(0)
  assert.equal(world.status().busy, true)
  world.host.clock.now += 3 * 60 * 1000
  assert.equal(world.status().busy, undefined)
})
