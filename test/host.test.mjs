import { chmod, mkdir, writeFile, stat, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'

const PLUGIN = new URL('../index.js', import.meta.url).pathname

let failures = 0
function check(name, ok, detail) {
  if (ok) console.log('PASS', name)
  else { failures += 1; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail)) }
}

function encodeSegment(raw) {
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const c = String.fromCharCode(raw.charCodeAt(i))
    if (c !== '~' && /^[A-Za-z0-9._-]$/u.test(c)) out += c
    else out += `~${raw.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')}`
  }
  return out
}

/** Peer the Web carrier hands to a `auth: 'required'` handler after Connection admitted the owner. */
const OWNER_PEER = { principal: { kind: 'owner' }, signal: { aborted: false } }

function makeContext({ root, sessionId, cwd, known, activity, peer = OWNER_PEER, locatePath, workspaces, cacheRecords, cacheFailure, storageDomain = true }) {
  const registered = { routes: [], emitted: [], effects: [], calls: [], reads: [] }
  const cache = { records: new Map(cacheRecords ?? []), ops: [] }
  const table = {
    get: (key) => cache.records.get(key),
    delete: async (key) => {
      cache.ops.push(key)
      if (cacheFailure === true) throw new Error('cache broken')
      if (!cache.records.has(key)) return false
      cache.records.delete(key)
      return true
    },
  }
  const ctx = {
    logger: { warn: (...a) => registered.calls.push(['warn', ...a]), info() {}, error() {} },
    get(name) {
      registered.reads.push(name)
      if (name === 'storageDomain' && storageDomain) return { get: (domainName) => (domainName === 'session_projcache' ? { table: (tableName) => (tableName === 'sessions' ? table : undefined) } : undefined) }
      return undefined
    },
    effect(fn) { registered.effects.push('effect'); const d = fn(); return d },
    emit(name, arg) { registered.emitted.push([name, arg]) },
    waterfall: async () => activity,
    webServer: { register(route) { registered.routes.push(route); return () => {} } },
    sessions: { get: () => undefined, flush: async () => true, store: new Map() },
    agents: { get: () => undefined },
    sessionPersistence: {
      root,
      stat: async () => (known ? { header: { id: sessionId, cwd, createdAt: 1, version: 4, isSeeded: false } } : undefined),
      locate: (meta) => ({ kind: 'jsonl', path: locatePath ?? join(root, 'proj', encodeSegment(meta.id), 'session.v4.jsonl.zstd') }),
    },
    workspaceRegistry: {
      unarchiveSession: async () => { registered.calls.push(['unarchive']) },
      unpinSession: async () => { registered.calls.push(['unpin']) },
      list: () => workspaces,
    },
  }
  return { ctx, registered, cache, peer }
}

function fakeRes() {
  const out = { status: undefined, body: undefined, headers: undefined }
  return { out, writeHead(status, headers) { out.status = status; out.headers = headers }, end(body) { out.body = body } }
}

function fakeReq(payload) {
  const body = Buffer.from(JSON.stringify(payload))
  const req = Readable.from([body])
  req.method = 'POST'
  req.url = '/session-delete/api/delete'
  return req
}

function fakeReqRaw(raw, { method = 'POST', url = '/session-delete/api/delete' } = {}) {
  const req = Readable.from(typeof raw === 'string' ? [Buffer.from(raw)] : raw)
  req.method = method
  req.url = url
  return req
}

async function makeCase(name, options) {
  const root = `/tmp/dsd-test/${name}-${process.pid}`
  await mkdir(root, { recursive: true })
  const sessionId = options.sessionId ?? 'session-11111111-2222-3333-4444-555555555555'
  const dir = join(root, 'proj', encodeSegment(sessionId))
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), 'x')
  const context = makeContext({ root, sessionId, cwd: '/work/demo', known: true, activity: [], workspaces: [], ...options })
  return { root, dir, sessionId, ...context }
}

// --- case 1: cold session delete, including its projection cache ------------
{
  const root = `/tmp/dsd-test/case1-${process.pid}`
  await mkdir(root, { recursive: true })
  const sessionId = 'session-11111111-2222-3333-4444-555555555555'
  const dir = join(root, 'proj', encodeSegment(sessionId))
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), 'x')
  let detached = 0
  const workspace = { path: '/work/demo', sessionIds: [sessionId], detachSession: async () => { detached += 1 } }
  const { ctx, registered, cache, peer } = makeContext({
    root, sessionId, cwd: '/work/demo', known: true, activity: [],
    workspaces: [workspace],
    cacheRecords: [[sessionId, { identity: {}, rows: {} }]],
  })
  const { apply } = await import(`${PLUGIN}?case=1`)
  apply(ctx)
  const res = fakeRes()
  await registered.routes[0].handler(fakeReq({ sessionId }), res, peer)
  check('cold delete status 200', res.out.status === 200, res.out)
  check('cold delete removed directory', await stat(dir).then(() => false, () => true))
  check('cold delete announced removal', registered.emitted.some(([n, a]) => n === 'api-session/removed' && a === sessionId))
  check('cold delete detached workspace', detached === 1)
  check('cold delete dropped archive+pin', registered.calls.filter(([c]) => c === 'unarchive' || c === 'unpin').length === 2, registered.calls)
  check('cold delete dropped projection cache', cache.records.has(sessionId) === false && cache.ops.includes(sessionId), { ops: cache.ops, has: cache.records.has(sessionId) })
  await rm(root, { recursive: true, force: true })
}

// --- case 2: missing storage domain stays fail-soft ------------------------
{
  const root = `/tmp/dsd-test/case2-${process.pid}`
  await mkdir(root, { recursive: true })
  const sessionId = 'session-no-storage'
  const dir = join(root, 'proj', encodeSegment(sessionId))
  await mkdir(dir, { recursive: true })
  const { ctx, registered, peer } = makeContext({
    root, sessionId, cwd: '/work/demo', known: true, activity: [],
    workspaces: [], storageDomain: false,
  })
  const { apply } = await import(`${PLUGIN}?case=2`)
  apply(ctx)
  const res = fakeRes()
  await registered.routes[0].handler(fakeReq({ sessionId }), res, peer)
  check('missing storage domain still deletes', res.out.status === 200 && JSON.parse(res.out.body).ok === true, res.out)
  await rm(root, { recursive: true, force: true })
}

// --- case 3: a broken cache table stays fail-soft --------------------------
{
  const root = `/tmp/dsd-test/case3-${process.pid}`
  await mkdir(root, { recursive: true })
  const sessionId = 'session-cache-broken'
  const dir = join(root, 'proj', encodeSegment(sessionId))
  await mkdir(dir, { recursive: true })
  const { ctx, registered, cache, peer } = makeContext({
    root, sessionId, cwd: '/work/demo', known: true, activity: [],
    workspaces: [],
    cacheRecords: [[sessionId, { identity: {}, rows: {} }]], cacheFailure: true,
  })
  const { apply } = await import(`${PLUGIN}?case=3`)
  apply(ctx)
  const res = fakeRes()
  await registered.routes[0].handler(fakeReq({ sessionId }), res, peer)
  check('broken cache still deletes', res.out.status === 200 && JSON.parse(res.out.body).ok === true, res.out)
  check('broken cache logs a warning', registered.calls.some(([c, m]) => c === 'warn' && String(m).includes('projection cache')), registered.calls)
  check('broken cache leaves its record', cache.records.has(sessionId) === true)
  await rm(root, { recursive: true, force: true })
}

// --- case 4: active session refuses before any cache work ------------------
{
  const root = `/tmp/dsd-test/case4-${process.pid}`
  await mkdir(root, { recursive: true })
  const sessionId = 'session-active'
  const dir = join(root, 'proj', encodeSegment(sessionId))
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), 'x')
  const { ctx, registered, cache, peer } = makeContext({
    root, sessionId, cwd: '/work/demo', known: true, activity: [{ kind: 'turn' }],
    workspaces: [],
    cacheRecords: [[sessionId, { identity: {}, rows: {} }]],
  })
  const { apply } = await import(`${PLUGIN}?case=4`)
  apply(ctx)
  const res = fakeRes()
  await registered.routes[0].handler(fakeReq({ sessionId }), res, peer)
  check('active refuses with 409', res.out.status === 409, res.out)
  check('active keeps files', await stat(dir).then(() => true, () => false))
  check('active keeps its cache record', cache.records.has(sessionId) === true && cache.ops.length === 0)
  await rm(root, { recursive: true, force: true })
}

// --- case 5: unknown session ------------------------------------------------
{
  const root = `/tmp/dsd-test/case5-${process.pid}`
  await mkdir(root, { recursive: true })
  const { ctx, registered, peer } = makeContext({
    root, sessionId: 'session-missing', cwd: '/work/demo', known: false, activity: [],
    workspaces: [],
  })
  const { apply } = await import(`${PLUGIN}?case=5`)
  apply(ctx)
  const res = fakeRes()
  await registered.routes[0].handler(fakeReq({ sessionId: 'session-missing' }), res, peer)
  check('unknown returns 404 unknown', res.out.status === 404 && JSON.parse(res.out.body).code === 'unknown', res.out)
  await rm(root, { recursive: true, force: true })
}

// --- case 6: path traversal refused ---------------------------------------
{
  const root = `/tmp/dsd-test/case6-${process.pid}`
  await mkdir(root, { recursive: true })
  const { ctx, registered, peer } = makeContext({
    root, sessionId: 'x', cwd: '/work/demo', known: true, activity: [],
    workspaces: [],
  })
  const { apply } = await import(`${PLUGIN}?case=6`)
  apply(ctx)
  const res = fakeRes()
  await registered.routes[0].handler(fakeReq({ sessionId: '../etc' }), res, peer)
  check('traversal returns 400', res.out.status === 400, res.out)
  await rm(root, { recursive: true, force: true })
}

// --- case 7: locator outside the root refused -----------------------------
{
  const root = `/tmp/dsd-test/case7-${process.pid}`
  const outside = `/tmp/dsd-test/outside-${process.pid}`
  await mkdir(join(outside, encodeSegment('session-o')), { recursive: true })
  const outsideFile = join(outside, encodeSegment('session-o'), 'session.v4.jsonl.zstd')
  await writeFile(outsideFile, 'x')
  const { ctx, registered, peer } = makeContext({
    root, sessionId: 'session-o', cwd: '/work/demo', known: true, activity: [],
    workspaces: [],
    locatePath: outsideFile,
  })
  const { apply } = await import(`${PLUGIN}?case=7`)
  apply(ctx)
  const res = fakeRes()
  await registered.routes[0].handler(fakeReq({ sessionId: 'session-o' }), res, peer)
  check('outside-root returns 500', res.out.status === 500, res.out)
  check('outside-root keeps files', await stat(outsideFile).then(() => true, () => false))
  await rm(root, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
}

// --- case 8: refused peers -----------------------------------------------
// The carrier runs Connection's `webserver/authorize` because the route is
// `auth: 'required'`; it passes the admitted Peer as the handler's 3rd argument
// (undefined when admission failed). The plugin must never re-run
// `connection.admit()`: cordis resolves that sub-service through the calling
// plugin's context and throws without an `inject` of `connection.authentication`.
for (const [label, peer, expected] of [
  ['no peer', undefined, 401],
  ['null peer', null, 401],
  ['aborted peer', { principal: { kind: 'owner' }, signal: { aborted: true } }, 401],
  ['non-owner', { principal: { kind: 'guest' }, signal: { aborted: false } }, 403],
  // rpc-host parity: a peer whose principal has no string `kind` is admitted
  ['admitted peer without principal kind', { signal: { aborted: false } }, 200],
]) {
  const root = `/tmp/dsd-test/case8-${label.replace(/\W/gu, '')}-${process.pid}`
  await mkdir(root, { recursive: true })
  const { ctx, registered } = makeContext({
    root, sessionId: 'session-a', cwd: '/work/demo', known: true, activity: [], peer, workspaces: [],
  })
  const { apply } = await import(`${PLUGIN}?case=8${label.length}`)
  apply(ctx)
  const res = fakeRes()
  await registered.routes[0].handler(fakeReq({ sessionId: 'session-a' }), res, peer)
  check(`${label} returns ${expected}`, res.out.status === expected, res.out)
  if (expected !== 200) check(`${label} deletes nothing`, !registered.emitted.some(([n]) => n === 'api-session/removed'), registered.emitted)
  check(`${label} reads no connection service`, !registered.reads.includes('connection'), registered.reads)
  await rm(root, { recursive: true, force: true })
}
{
  const root = `/tmp/dsd-test/case8-route-${process.pid}`
  await mkdir(root, { recursive: true })
  const { ctx, registered, peer } = makeContext({ root, sessionId: 'session-a', cwd: '/work/demo', known: true, activity: [], workspaces: [] })
  const { apply } = await import(`${PLUGIN}?case=8route`)
  apply(ctx)
  check('route requires carrier admission', registered.routes[0].auth === 'required', registered.routes[0])
  await rm(root, { recursive: true, force: true })
}

// --- case 9: request surface (method / route / malformed body / size) ------
{
  const { root, dir, sessionId, ctx, registered, peer } = await makeCase('case9', {})
  const { apply } = await import(`${PLUGIN}?case=9`)
  apply(ctx)
  const route = registered.routes[0]

  const wrongMethod = fakeRes()
  await route.handler(fakeReqRaw('{"sessionId":"x"}', { method: 'GET' }), wrongMethod, peer)
  check('GET delete returns 405', wrongMethod.out.status === 405, wrongMethod.out)
  check('405 advertises POST', wrongMethod.out.headers?.allow === 'POST', wrongMethod.out.headers)
  check('405 reports method-not-allowed', JSON.parse(wrongMethod.out.body).code === 'method-not-allowed', wrongMethod.out.body)

  const unknownRoute = fakeRes()
  await route.handler(fakeReqRaw('{}', { url: '/session-delete/api/other' }), unknownRoute, peer)
  check('unknown route returns 404 not-found', unknownRoute.out.status === 404 && JSON.parse(unknownRoute.out.body).code === 'not-found', unknownRoute.out)

  const malformed = fakeRes()
  await route.handler(fakeReqRaw('{not json'), malformed, peer)
  check('malformed JSON returns 400 bad-request', malformed.out.status === 400 && JSON.parse(malformed.out.body).code === 'bad-request', malformed.out)

  const missingId = fakeRes()
  await route.handler(fakeReqRaw('{"sessionId": 5}'), missingId, peer)
  check('non-string sessionId returns 400', missingId.out.status === 400 && JSON.parse(missingId.out.body).code === 'bad-request', missingId.out)

  const oversized = fakeRes()
  const big = JSON.stringify({ sessionId, pad: 'x'.repeat(70 * 1024) })
  await route.handler(fakeReqRaw(big), oversized, peer)
  check('oversized body returns 413', oversized.out.status === 413, oversized.out)

  check('request-surface refusals delete nothing', await stat(dir).then(() => true, () => false))
  check('request-surface refusals announce nothing', registered.emitted.length === 0, registered.emitted)
  await rm(root, { recursive: true, force: true })
}

// --- case 10: live session delete (cancel, dispose, flush, detach) ----------
{
  const sessionId = 'session-live'
  const { root, dir, ctx, registered, peer, cache } = await makeCase('case10', {
    sessionId,
    workspaces: [{ path: '/work/demo', sessionIds: [sessionId], detachSession: async () => {} }],
    cacheRecords: [[sessionId, { identity: {}, rows: {} }]],
  })
  const events = []
  const header = { id: sessionId, cwd: '/work/demo', createdAt: 1, version: 4, isSeeded: false }
  ctx.sessions = {
    get: () => ({ header }),
    flush: async () => { events.push('flush'); return true },
    store: new Map([[sessionId, { detach: () => { events.push('detach') } }]]),
  }
  ctx.agents = {
    get: () => ({
      status: 'idle',
      cancel: (options) => { events.push(['cancel', options]) },
      scope: { dispose: async () => { events.push('dispose') } },
    }),
    store: { delete: () => { events.push('agent-delete') } },
  }
  const { apply } = await import(`${PLUGIN}?case=10`)
  apply(ctx)
  const res = fakeRes()
  await registered.routes[0].handler(fakeReq({ sessionId }), res, peer)
  const payload = JSON.parse(res.out.body)
  check('live delete returns 200 wasLive', res.out.status === 200 && payload.ok === true && payload.wasLive === true, payload)
  check('live delete cancels as disposed', JSON.stringify(events.find((e) => Array.isArray(e))) === JSON.stringify(['cancel', { kind: 'disposed' }]), events)
  check('live delete disposes, flushes, detaches, drops agent row', ['dispose', 'flush', 'detach', 'agent-delete'].every((e) => events.includes(e)), events)
  check('live delete removes directory', await stat(dir).then(() => false, () => true))
  check('live delete announces per-session removal', registered.emitted.some(([n, a]) => n === 'api-session/removed' && a === sessionId))
  check('live delete drops cache record', cache.records.has(sessionId) === false)
  await rm(root, { recursive: true, force: true })
}

// --- case 11: ambiguous activity results stay non-blocking -----------------
{
  const { root, dir, sessionId, ctx, registered, peer } = await makeCase('case11', { activity: undefined })
  const { apply } = await import(`${PLUGIN}?case=11`)
  apply(ctx)
  const res = fakeRes()
  await registered.routes[0].handler(fakeReq({ sessionId }), res, peer)
  check('undefined activity still deletes', res.out.status === 200 && await stat(dir).then(() => false, () => true), res.out)
  await rm(root, { recursive: true, force: true })
}

// --- case 12: inconsistent or unreadable headers refuse safely --------------
{
  const mismatch = await makeCase('case12a', {})
  mismatch.ctx.sessionPersistence.stat = async () => ({ header: { id: 'another-session', cwd: '/work/demo', createdAt: 1, version: 4, isSeeded: false } })
  const mod = await import(`${PLUGIN}?case=12a`)
  mod.apply(mismatch.ctx)
  const res = fakeRes()
  await mismatch.registered.routes[0].handler(fakeReq({ sessionId: mismatch.sessionId }), res, mismatch.peer)
  check('id mismatch returns 500 failed', res.out.status === 500 && JSON.parse(res.out.body).code === 'failed', res.out)
  check('id mismatch keeps files', await stat(mismatch.dir).then(() => true, () => false))
  await rm(mismatch.root, { recursive: true, force: true })

  const broken = await makeCase('case12b', {})
  broken.ctx.sessionPersistence.stat = async () => { throw new Error('disk read broken') }
  const mod2 = await import(`${PLUGIN}?case=12b`)
  mod2.apply(broken.ctx)
  const res2 = fakeRes()
  await broken.registered.routes[0].handler(fakeReq({ sessionId: broken.sessionId }), res2, broken.peer)
  check('stat failure returns 500 with reason', res2.out.status === 500 && JSON.parse(res2.out.body).message.includes('disk read broken'), res2.out)
  await rm(broken.root, { recursive: true, force: true })
}

// --- case 13: missing persistence root or throwing activity waterfall -------
{
  const noRoot = await makeCase('case13a', {})
  noRoot.ctx.sessionPersistence.root = undefined
  const mod = await import(`${PLUGIN}?case=13a`)
  mod.apply(noRoot.ctx)
  const res = fakeRes()
  await noRoot.registered.routes[0].handler(fakeReq({ sessionId: noRoot.sessionId }), res, noRoot.peer)
  check('missing root returns 500 and keeps files', res.out.status === 500 && await stat(noRoot.dir).then(() => true, () => false), res.out)
  await rm(noRoot.root, { recursive: true, force: true })

  const brokenActivity = await makeCase('case13b', {})
  const waterfall = brokenActivity.ctx.waterfall
  brokenActivity.ctx.waterfall = async () => { throw new Error('activity probe broken') }
  const mod2 = await import(`${PLUGIN}?case=13b`)
  mod2.apply(brokenActivity.ctx)
  const res2 = fakeRes()
  await brokenActivity.registered.routes[0].handler(fakeReq({ sessionId: brokenActivity.sessionId }), res2, brokenActivity.peer)
  check('activity failure returns 500 and keeps files', res2.out.status === 500 && JSON.parse(res2.out.body).message.includes('activity probe broken') && await stat(brokenActivity.dir).then(() => true, () => false), res2.out)
  check('activity failure still uses host waterfall', typeof waterfall === 'function')
  await rm(brokenActivity.root, { recursive: true, force: true })
}

// --- case 14: workspace bookkeeping failures stay fail-soft -----------------
{
  const listBroken = await makeCase('case14a', {})
  listBroken.ctx.workspaceRegistry.list = () => { throw new Error('registry broken') }
  const mod = await import(`${PLUGIN}?case=14a`)
  mod.apply(listBroken.ctx)
  const res = fakeRes()
  await listBroken.registered.routes[0].handler(fakeReq({ sessionId: listBroken.sessionId }), res, listBroken.peer)
  check('registry list failure still deletes', res.out.status === 200 && await stat(listBroken.dir).then(() => false, () => true), res.out)
  check('registry list failure logs a warning', listBroken.registered.calls.some(([c, m]) => c === 'warn' && String(m).includes('listing workspaces')), listBroken.registered.calls)
  await rm(listBroken.root, { recursive: true, force: true })

  const detachBroken = await makeCase('case14b', {
    workspaces: [{ path: '/work/demo', sessionIds: ['session-11111111-2222-3333-4444-555555555555'], detachSession: async () => { throw new Error('detach broken') } }],
  })
  detachBroken.ctx.workspaceRegistry.unarchiveSession = async () => { throw new Error('unarchive broken') }
  detachBroken.ctx.workspaceRegistry.unpinSession = async () => { throw new Error('unpin broken') }
  const mod2 = await import(`${PLUGIN}?case=14b`)
  mod2.apply(detachBroken.ctx)
  const res2 = fakeRes()
  await detachBroken.registered.routes[0].handler(fakeReq({ sessionId: detachBroken.sessionId }), res2, detachBroken.peer)
  check('workspace detach failures still delete', res2.out.status === 200 && await stat(detachBroken.dir).then(() => false, () => true), res2.out)
  const warnings = detachBroken.registered.calls.filter(([c]) => c === 'warn').map(([, m]) => String(m))
  check('workspace failures log warnings', warnings.some((m) => m.includes('unarchiving')) && warnings.some((m) => m.includes('unpinning')) && warnings.some((m) => m.includes("detaching 'session-11111111-2222-3333-4444-555555555555' from workspace '/work/demo'")), warnings)
  await rm(detachBroken.root, { recursive: true, force: true })
}

// --- case 15: a failed disk delete keeps bookkeeping untouched --------------
{
  const sessionId = 'session-rm-fail'
  const { root, dir, ctx, registered, peer, cache } = await makeCase('case15', {
    sessionId,
    cacheRecords: [[sessionId, { identity: {}, rows: {} }]],
  })
  let detached = 0
  ctx.workspaceRegistry.list = () => [{ path: '/work/demo', sessionIds: [sessionId], detachSession: async () => { detached += 1 } }]
  const { apply } = await import(`${PLUGIN}?case=15`)
  apply(ctx)
  const project = dirname(dir)
  await chmod(project, 0o555)
  const res = fakeRes()
  await registered.routes[0].handler(fakeReq({ sessionId }), res, peer)
  await chmod(project, 0o755)
  const body = JSON.parse(res.out.body)
  check('disk failure returns 500 failed', res.out.status === 500 && body.code === 'failed', res.out)
  check('disk failure keeps files', await stat(dir).then(() => true, () => false))
  check('disk failure skips workspace bookkeeping', detached === 0 && registered.calls.every(([c]) => c !== 'unarchive' && c !== 'unpin'), { detached, calls: registered.calls })
  check('disk failure keeps cache record', cache.records.has(sessionId) === true)
  check('disk failure does not announce removal', registered.emitted.length === 0, registered.emitted)
  await rm(root, { recursive: true, force: true })
}

// --- case 16: concurrent delete of the same session gets 409 busy -----------
{
  const sessionId = 'session-busy'
  let release
  const gate = new Promise((done) => { release = done })
  const { root, sessionId: id, ctx, registered, peer } = await makeCase('case16', { sessionId, activity: [] })
  ctx.waterfall = async () => { await gate; return [] }
  ctx.sessionPersistence.stat = async () => (
    registered.emitted.length > 0
      ? undefined
      : { header: { id: id, cwd: '/work/demo', createdAt: 1, version: 4, isSeeded: false } }
  )
  const { apply } = await import(`${PLUGIN}?case=16`)
  apply(ctx)
  const route = registered.routes[0]
  const first = fakeRes()
  const second = fakeRes()
  const running = route.handler(fakeReq({ sessionId: id }), first, peer)
  await new Promise((done) => setTimeout(done, 10))
  await route.handler(fakeReq({ sessionId: id }), second, peer)
  check('concurrent delete returns 409 busy', second.out.status === 409 && JSON.parse(second.out.body).code === 'busy', second.out)
  release()
  await running
  check('first concurrent delete succeeds', first.out.status === 200 && JSON.parse(first.out.body).ok === true, first.out)
  const third = fakeRes()
  await route.handler(fakeReq({ sessionId: id }), third, peer)
  check('in-flight guard clears after delete', third.out.status === 404 && JSON.parse(third.out.body).code === 'unknown', third.out)
  await rm(root, { recursive: true, force: true })
}

// --- case 17: closed response never throws --------------------------------
{
  const { root, sessionId, ctx, registered, peer } = await makeCase('case17', {})
  const { apply } = await import(`${PLUGIN}?case=17`)
  apply(ctx)
  const res = { destroyed: true, writeHead() { throw new Error('must not write') }, end() { throw new Error('must not write') } }
  let threw = false
  try {
    await registered.routes[0].handler(fakeReq({ sessionId }), res, peer)
  } catch {
    threw = true
  }
  check('destroyed response is ignored without throwing', threw === false)
  await rm(root, { recursive: true, force: true })
}

console.log(failures === 0 ? 'ALL HOST CHECKS PASSED' : `${failures} HOST CHECKS FAILED`)
process.exitCode = failures === 0 ? 0 : 1
