// Copyright (C) 2023-2026 Swissmakers GmbH
// Author: Michael André Reber
// License: AGPL-3.0-or-later
// https://github.com/getmatinee/matinee

// Type declarations for the Matinee plugin host API

// Buttons POST to `action`, select and multiselect load `{value, label}` choices from `options_hook` and info reads `status_hook`. The fields of a list repeat per entry
interface MatineeConfigField {
  key: string
  label: string
  type?: 'text' | 'password' | 'number' | 'boolean' | 'button' | 'select' | 'multiselect' | 'info' | 'usermatch' | 'list' | 'section'
  required?: boolean
  description?: string
  action?: string
  options_hook?: string
  status_hook?: string
  placeholder?: string
  collapsed?: boolean
  fields?: MatineeConfigField[]
  add_label?: string
  remove_hook?: string
  remove_confirm?: string
}

// While the modal polls, busy shows a spinner and progress from 0 to 100 fills a bar
interface MatineeStatusResponse {
  text: string
  busy?: boolean
  progress?: number
  hide?: string[]
}

// Stored under its config key as a remote-to-local value map, where an empty map selects the suggested matches
interface MatineeUserMatchOptions {
  remote: Array<{ value: string; label: string; disabled?: boolean; note?: string }>
  local: Array<{ value: string; label: string }>
  suggested: Record<string, string>
}

interface MatineeManifest {
  id: string
  name: string
  version: string
  description?: string
  author?: string
  homepage?: string
  icon?: string
  main?: string
  matinee_min?: string
  scopes?: string[]
  config?: MatineeConfigField[]
}

interface MatineeFetchOptions {
  method?: string
  headers?: Record<string, string>
  body?: string
  insecure?: boolean
}

interface MatineeFetchResult {
  status: number
  headers: Record<string, string>
  body: string
}

// Named hooks need admin authentication at /api/plugins/<id>/hook/<name>, while onCallback is public at /api/plugins/<id>/callback
interface MatineeHookRequest {
  method: string
  path: string
  query: Record<string, string>
  headers: Record<string, string>
  body: string
  baseUrl: string
  webUrl: string
  cookies: Record<string, string>
}

// Only a callback answer sets cookies. A negative maxAge deletes one, zero keeps it for the browser session
interface MatineeHookCookie {
  name: string
  value: string
  maxAge?: number
}

// Redirects take an http or https address or a path, and any other scheme fails the call
interface MatineeHookResponse {
  status?: number
  body?: string
  contentType?: string
  redirect?: string
  cookies?: MatineeHookCookie[]
}

interface MatineePlaylistSummary {
  id: string
  name: string
  owner_username: string
  track_count: number
}

interface MatineePlaylistTrack {
  media_file_id: string
  title: string
  album: string
}

interface MatineeGhostTrack {
  id: string
  title: string
  artist: string
  album: string
  source: string
  external_id: string
}

interface MatineeTrackSearchResult {
  media_file_id: string
  title: string
  album: string
  artist: string
  library_id: string
}

interface MatineeTrackQuery {
  title: string
  artists?: string[]
  album?: string
  duration_ms?: number
  isrc?: string
  username?: string
}

interface MatineeSearchResult {
  id: string | number
  title: string
  year?: number
  release_date?: string
  overview?: string
  poster_url?: string
  backdrop_url?: string
}

// Movies carry title and tv series carry name
interface MatineeDetails {
  id: string | number
  title?: string
  name?: string
  overview?: string
  release_date?: string
  first_air_date?: string
  year?: number
  poster_url?: string
  backdrop_url?: string
  genres?: string[]
  rating?: number
  rating_votes?: number
  runtime?: number
  imdb_id?: string
}

interface MatineeUser {
  id: string
  username: string
}

interface MatineeProviderQuery {
  type: 'movie' | 'episode'
  tmdb?: number
  imdb?: string
  tvdb?: number
  season?: number
  episode?: number
}

interface MatineeWatchState {
  media_file_id: string
  watched: boolean
  position_seconds: number
  last_played_at?: string
}

interface MatineeSetStateOptions {
  watched?: boolean
  positionSeconds?: number
  lastPlayedAt?: string
}

// The account stays linked to id, and leaving admin out keeps its administrator flag as it is
interface MatineeIdentity {
  id: string
  username: string
  email?: string
  first_name?: string
  last_name?: string
  admin?: boolean
}

interface MatineeLDAPEntry {
  dn: string
  attributes: Record<string, string[]>
}

interface MatineeLDAPConnection {
  search(req: {
    baseDn: string
    filter: string
    attributes?: string[]
    scope?: 'sub' | 'one' | 'base'
    sizeLimit?: number
  }): MatineeLDAPEntry[]
  close(): void
}

interface MatineeLibraryDefinition {
  key: string
  name: string
  baseUrl: string
  folder?: string
  squarePosters?: boolean
  newestFirst?: boolean
  headers?: Record<string, string>
  insecure?: boolean
}

interface MatineeLibrarySeries {
  id: string
  title: string
  overview?: string
  poster?: string
  backdrop?: string
}

// Dates are YYYY-MM-DD, added and version are unix seconds and duration is in seconds
interface MatineeLibraryEpisode {
  id: string
  season: number
  title: string
  overview?: string
  date?: string
  added?: number
  version: number
  duration: number
  url: string
  file?: string
  size: number
  image?: string
  videoCodec: string
  width?: number
  height?: number
  audio?: Array<{ index: number; codec: string; language?: string }>
  subtitles?: Array<{ language: string; url: string; forced?: boolean }>
}

// Scoped members such as storage, auth and ldap are undefined unless the manifest declares their scope
interface MatineeHost {
  manifest: MatineeManifest
  version: number
  getConfig(): Record<string, unknown>
  log(...args: unknown[]): void
  debug(...args: unknown[]): void
  activity(def: { key: string; title?: string; progress?: number; done?: boolean; message?: string }): void
  http: {
    fetch(url: string, options?: MatineeFetchOptions): MatineeFetchResult
    onRequest(name: string, handler: (req: MatineeHookRequest) => MatineeHookResponse | void): void
    onCallback(handler: (req: MatineeHookRequest) => MatineeHookResponse | void): void
  }
  storage: {
    get(key: string): string | null
    set(key: string, value: string): void
    delete(key: string): void
  }
  crypto: {
    randomToken(bytes?: number): string
    sha256(text: string, encoding?: 'hex' | 'base64url'): string
    base64(text: string, variant?: 'std' | 'url'): string
    base64Decode(text: string): string
  }
  on(event: 'media.added' | 'scan.completed' | 'job.completed', handler: (payload: any) => void): void
  schedule(everyMinutes: number, fn: () => void): void
  playlists: {
    list(): MatineePlaylistSummary[]
    get(playlistId: string): { id: string; name: string; tracks: MatineePlaylistTrack[]; ghost_tracks: MatineeGhostTrack[] }
    create(ownerUsername: string, name: string): string
    addTrack(playlistId: string, mediaFileId: string, opts?: { source?: string; external_id?: string; position?: number }): void
    reconcileTracks(playlistId: string, source: string, seen: string[]): number
    removeTrack(playlistId: string, mediaFileId: string): void
    addGhostTrack(
      playlistId: string,
      def: {
        title: string
        artist?: string
        album?: string
        source?: string
        external_id?: string
        position?: number
        duration_ms?: number
        isrc?: string
      }
    ): string
    removeGhostTrack(ghostId: string): void
    clearGhostTracks(playlistId: string, source: string): void
  }
  music: {
    searchTracks(query: string | { title: string; artist?: string; username?: string }): MatineeTrackSearchResult[]
    matchTrack(query: MatineeTrackQuery): { media_file_id: string } | null
  }
  users: {
    list(): MatineeUser[]
  }
  media: {
    findByProviderIds(def: MatineeProviderQuery): string[]
  }
  watch: {
    getStates(userId: string): MatineeWatchState[]
    setState(userId: string, mediaFileId: string, opts: MatineeSetStateOptions): void
  }
  libraries: {
    open(def: MatineeLibraryDefinition): { id: string; created: boolean; folderFound: boolean }
    remove(key: string): void
    put(key: string, batch: { series: MatineeLibrarySeries; episodes: MatineeLibraryEpisode[] }): { added: number; replaced: number; local: number }
    prune(key: string, keep: string[]): number
    files(key: string): Record<string, string>
    sync(key: string, opts?: { asked?: boolean }): boolean
    onSync(handler: (run: { key: string; step: number }) => { done?: boolean; progress?: number; item?: string; message?: string }): void
  }
  registerMetadataProvider(def: {
    id: string
    mediaTypes?: Array<'movie' | 'tv_series'>
    search(query: string, year: number | null, mediaType: string): MatineeSearchResult[]
    details(id: string, mediaType: string): MatineeDetails
  }): void
  registerScanner(def: {
    id: string
    parseMovie?(path: string): { title: string; year?: number } | null
    parseEpisode?(path: string): { season?: number; episode: number; title?: string } | null
  }): void
  auth: {
    registerProvider(def: {
      name?: string
      redirect?: boolean
      authenticate?(username: string, password: string): MatineeIdentity | null | false
    }): void
    issueTicket(identity: MatineeIdentity): string
  }
  ldap: {
    connect(opts: { url: string; bindDn?: string; password?: string; insecure?: boolean; startTls?: boolean }): MatineeLDAPConnection | null
    escapeFilter(value: string): string
    escapeDN(value: string): string
  }
}

declare const matinee: MatineeHost
