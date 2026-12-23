/**
 * Host half of the Session Delete plugin.
 *
 * The Web UI cannot remove a Session itself: a Session is a Host-owned log plus
 * its durable artifact, and the shipped Host API only archives them. This
 * plugin owns one operation — `deleteSession` — and exposes it to the page over
 * a same-origin route guarded by the Host's own connection admission. The
 * browser half (client.js) only asks for it after the user confirms.
 *
 * The operation mirrors what the shipped archive path already does and adds the
 * irreversible part:
 *   1. refuse while the Session still has active work (turn, approval, job);
 *   2. validate the artifact directory before touching anything;
 *   3. quiesce its Agent and drop the live store entry, so clients receive the
 *      same removal notification an unloaded Session produces;
 *   4. remove the Session's artifact directory from the persistence root;
 *   5. drop workspace accounting, the archive set, and the pin set, and the
 *      projection cache record;
 *   6. announce the removal for cold Sessions.
 *
 * Nothing here writes a new Session event type, so a deleted Session is simply
 * absent from every log-derived projection after the row disappears.
 */

import { rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'

export const name = '@airnan946/dsh-session-delete'

/** Services this plugin cannot work without. */
export const inject = [
  'webServer',
  'connection',
  'sessions',
  'agents',
  'sessionPersistence',
  'workspaceRegistry',
]

const API_PREFIX = '/session-delete/api'
const MAX_BODY_BYTES = 64 * 1024
const AGENT_DISPOSE_TIMEOUT_MS = 3_000
const RETIRE_SETTLE_MS = 150
const DELETE_RM_RETRIES = 3
const DELETE_RM_RETRY_DELAY_MS = 120
const PROJECTION_CACHE_DOMAIN = 'session_projcache'
const PROJECTION_CACHE_TABLE = 'sessions'
/** Principal kind allowed to delete Sessions: the Host owner. */
const OWNER_PRINCIPAL = 'owner'

/** A business refusal the route reports with a stable code and a status. */
class DeleteRefusal extends Error {
  constructor(code, message, status = 409) {
    super(message)
    this.name = 'SessionDeleteRefusal'
    this.code = code
    this.status = status
  }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** Wait for a promise but stop waiting after `ms`; reports whether it settled. */
async function settlesWithin(promise, ms) {
  let timer
  try {
    return await Promise.race([
      Promise.resolve(promise).then(() => true, () => true),
      new Promise((done) => {
        timer = setTimeout(() => done(false), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Same character escaping the JSONL persistence uses for one path segment. */
function encodeSegment(raw) {
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let index = 0; index < raw.length; index += 1) {
    const code = raw.charCodeAt(index)
    const character = String.fromCharCode(code)
    if (character !== '~' && /^[A-Za-z0-9._-]$/u.test(character)) out += character
    else out += `~${code.toString(16).toUpperCase().padStart(4, '0')}`
  }
  return out
}

/** Reject anything that cannot be one Session id before it reaches a path. */
function assertSessionId(value) {
  if (typeof value !== 'string') throw new DeleteRefusal('bad-request', '请求缺少有效的会话标识', 400)
  const id = value.trim()
  if (id === '' || id === '.' || id === '..' || /[\\/\u0000-\u001f<>"|?*]/u.test(id) || /[. ]$/u.test(id)) {
    throw new DeleteRefusal('bad-request', '会话标识无效', 400)
  }
  return id
}

/** Read one JSON request body with a hard size ceiling. */
async function readJsonBody(req) {
  const chunks = []
  let total = 0
  try {
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buffer.length
      if (total > MAX_BODY_BYTES) throw new DeleteRefusal('bad-request', '请求体过大。', 413)
      chunks.push(buffer)
    }
  } catch (error) {
    if (error instanceof DeleteRefusal) throw error
    throw new DeleteRefusal('bad-request', '读取请求内容失败。', 400)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (raw.trim() === '') return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    throw new DeleteRefusal('bad-request', '请求体不是合法的 JSON。', 400)
  }
}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.destroyed === true || res.writableEnded === true) return
  const body = JSON.stringify(payload)
  try {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body),
      ...extraHeaders,
    })
    res.end(body)
  } catch {
    /* The caller went away while the response was being written. */
  }
}

function describeError(error) {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return String(error)
}

/**
 * Host plugin body.
 * @param ctx - Host root context.
 */
export function apply(ctx) {
  /**
   * The route is registered with `auth: 'required'`: the Web carrier has
   * already run Connection's `webserver/authorize` (Host/Origin fence plus the
   * Desktop credential) and hands the live Peer to the handler. Only the owner
   * may delete Sessions.
   *
   * Do not re-run `ctx.get('connection').admit(req)` here. Cordis traces a
   * service read to the calling plugin, so `admit` resolves its
   * `connection.authentication` sub-service through THIS plugin's context and
   * throws "cannot get property "connection.authentication" without inject"
   * unless this plugin also injects it — which surfaced as a 403 on every
   * delete since DSH 0.2.3.
   * @param peer - Peer the carrier admitted, or undefined when it admitted none.
   * @returns the refusal to send, or null when the peer may delete.
   */
  const peerRefusal = (peer) => {
    if (peer === null || typeof peer !== 'object') return { status: 401, code: 'unauthorized' }
    if (peer.signal?.aborted === true) return { status: 401, code: 'unauthorized' }
    const kind = peer.principal?.kind
    if (typeof kind === 'string' && kind !== OWNER_PRINCIPAL) return { status: 403, code: 'forbidden' }
    return null
  }

  /** Resolve the durable header of a live or cold Session. */
  const resolveHeader = async (sessionId) => {
    const live = ctx.sessions.get(sessionId)
    if (live !== undefined && live !== null) return { header: live.header, session: live }
    let snapshot
    try {
      snapshot = await ctx.sessionPersistence.stat(sessionId)
    } catch (error) {
      throw new DeleteRefusal('failed', `无法读取会话记录：${describeError(error)}`, 500)
    }
    return { header: snapshot?.header, session: undefined }
  }

  /** Refuse when anything still works inside the Session. */
  const assertIdle = async (sessionId) => {
    const agent = ctx.agents.get(sessionId)
    if (agent !== undefined && agent.status === 'running') {
      throw new DeleteRefusal('active', '该会话仍在运行，无法删除。请先停止后再试。')
    }
    let activity = []
    try {
      activity = await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
    } catch (error) {
      throw new DeleteRefusal('failed', `无法确认会话活动状态：${describeError(error)}`, 500)
    }
    const busy = Array.isArray(activity)
      ? activity.length > 0
      : activity !== undefined && activity !== null && activity !== false
    if (busy) {
      throw new DeleteRefusal('active', '该会话仍在运行（回答、工具调用或后台任务中），无法删除。请先停止后再试。')
    }
  }

  /** Stop the Agent, then detach the Session so every client drops the row. */
  const retireLiveSession = async (sessionId, session) => {
    const agent = ctx.agents.get(sessionId)
    if (agent !== undefined) {
      try {
        agent.cancel({ kind: 'disposed' })
      } catch (error) {
        ctx.logger.warn(`session-delete: cancelling agent '${sessionId}' failed: ${describeError(error)}`)
      }
      try {
        const scope = agent.scope
        if (scope !== undefined && typeof scope.dispose === 'function') {
          const settled = await settlesWithin(scope.dispose(), AGENT_DISPOSE_TIMEOUT_MS)
          if (!settled) {
            ctx.logger.warn(`session-delete: disposing agent '${sessionId}' timed out after ${AGENT_DISPOSE_TIMEOUT_MS}ms; continuing`)
          }
        }
      } catch (error) {
        ctx.logger.warn(`session-delete: disposing agent '${sessionId}' failed: ${describeError(error)}`)
      }
      try {
        ctx.agents.store?.delete?.(sessionId)
      } catch {
        /* best effort: a stale registry row is dropped by the detach below */
      }
    }
    if (session === undefined) return
    try {
      await ctx.sessions.flush(session)
    } catch (error) {
      ctx.logger.warn(`session-delete: flushing session '${sessionId}' failed: ${describeError(error)}`)
    }
    try {
      const entry = ctx.sessions.store?.get?.(sessionId)
      if (entry !== undefined && typeof entry.detach === 'function') {
        entry.detach()
        await sleep(RETIRE_SETTLE_MS)
      }
    } catch (error) {
      ctx.logger.warn(`session-delete: detaching live session '${sessionId}' failed: ${describeError(error)}`)
    }
  }

  /** Drop the Session from workspace accounting, the archive set, and the pin set. */
  const detachFromWorkspaces = async (sessionId) => {
    try {
      await ctx.workspaceRegistry.unarchiveSession(sessionId)
    } catch (error) {
      ctx.logger.warn(`session-delete: unarchiving '${sessionId}' failed: ${describeError(error)}`)
    }
    try {
      await ctx.workspaceRegistry.unpinSession(sessionId)
    } catch (error) {
      ctx.logger.warn(`session-delete: unpinning '${sessionId}' failed: ${describeError(error)}`)
    }
    let workspaces = []
    try {
      workspaces = ctx.workspaceRegistry.list()
    } catch (error) {
      ctx.logger.warn(`session-delete: listing workspaces for '${sessionId}' failed: ${describeError(error)}`)
      return
    }
    for (const workspace of Array.isArray(workspaces) ? workspaces : []) {
      let accounted = false
      try {
        accounted = workspace.sessionIds.includes(sessionId)
      } catch {
        accounted = false
      }
      if (!accounted) continue
      try {
        await workspace.detachSession(sessionId)
      } catch (error) {
        let label = '<unknown>'
        try {
          label = workspace.path
        } catch {
          /* keep the fallback label */
        }
        ctx.logger.warn(`session-delete: detaching '${sessionId}' from workspace '${label}' failed: ${describeError(error)}`)
      }
    }
  }

  /** Resolve the artifact directory and refuse to touch anything else. */
  const artifactDirectory = (header) => {
    const persistence = ctx.sessionPersistence
    if (typeof persistence.locate !== 'function') {
      throw new DeleteRefusal('unsupported', '当前 Harness 版本不支持删除会话文件。', 501)
    }
    if (typeof header?.id !== 'string' || header.id === '') {
      throw new DeleteRefusal('failed', '会话记录缺少标识，无法定位会话文件', 500)
    }
    let located
    try {
      located = persistence.locate(header)
    } catch (error) {
      throw new DeleteRefusal('failed', `无法定位会话文件：${describeError(error)}`, 500)
    }
    const artifactPath = located?.path
    if (typeof artifactPath !== 'string' || artifactPath === '') {
      throw new DeleteRefusal('failed', '无法定位会话文件', 500)
    }
    const directory = dirname(artifactPath)
    const encodedId = encodeSegment(header.id)
    if (basename(directory) !== encodedId) {
      throw new DeleteRefusal('failed', `拒绝删除非会话目录：${directory}`, 500)
    }
    const root = persistence.root
    if (typeof root !== 'string' || root === '') {
      throw new DeleteRefusal('failed', '无法确认会话存储目录，已拒绝删除。', 500)
    }
    const rel = relative(resolve(root), resolve(directory))
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new DeleteRefusal('failed', `拒绝删除会话存储目录之外的目录：${directory}`, 500)
    }
    return directory
  }

  /**
   * Drop the deleted Session's projection checkpoint. The cache is a fold
   * shortcut keyed by Session id, so a record for a deleted Session can never be
   * served again (reads also validate the log lifecycle identity) — leaving it
   * behind is harmless but pointless. The projection-cache service exposes no
   * delete, so this uses the same open storage-domain table it writes through;
   * the table handle is the identical in-memory map and write chain, so the
   * cache's own view stays coherent and a missing record only costs one cold
   * rebuild. Fail-soft: the Session is already gone either way.
   */
  const dropProjectionCache = async (sessionId, wasLive) => {
    let table
    try {
      const domain = ctx.get('storageDomain')?.get?.(PROJECTION_CACHE_DOMAIN)
      table = domain?.table?.(PROJECTION_CACHE_TABLE)
    } catch (error) {
      ctx.logger.warn(`session-delete: opening the projection cache failed: ${describeError(error)}`)
      return
    }
    if (table === undefined || typeof table.get !== 'function' || typeof table.delete !== 'function') return
    const dropOnce = async () => {
      try {
        if (table.get(sessionId) === undefined) return false
        await table.delete(sessionId)
        return true
      } catch (error) {
        ctx.logger.warn(`session-delete: dropping the projection cache for '${sessionId}' failed: ${describeError(error)}`)
        return false
      }
    }
    await dropOnce()
    if (!wasLive) return
    // Tearing a live Session down checkpoints it one last time, and that write
    // may still be landing; a second pass keeps the cache clean.
    await sleep(RETIRE_SETTLE_MS)
    await dropOnce()
  }

  /** Delete one Session end to end. Idempotent only in its "unknown" refusal. */
  const deleteSession = async (sessionId) => {
    const { header, session } = await resolveHeader(sessionId)
    if (header === undefined || header === null) {
      if (session === undefined) {
        throw new DeleteRefusal('unknown', '未找到该会话，它可能已被删除。', 404)
      }
      throw new DeleteRefusal('failed', '会话记录不完整', 500)
    }
    if (typeof header.id !== 'string' || header.id === '') {
      throw new DeleteRefusal('failed', '会话记录缺少标识', 500)
    }
    if (header.id !== sessionId) {
      throw new DeleteRefusal('failed', '会话记录与请求的会话标识不一致，已拒绝删除', 500)
    }
    await assertIdle(sessionId)
    const directory = artifactDirectory(header)
    const wasLive = session !== undefined

    await retireLiveSession(sessionId, session)

    try {
      await rm(directory, {
        recursive: true,
        force: true,
        maxRetries: DELETE_RM_RETRIES,
        retryDelay: DELETE_RM_RETRY_DELAY_MS,
      })
    } catch (error) {
      const reason = describeError(error)
      if (wasLive) {
        throw new DeleteRefusal('failed', `无法删除本地文件（${reason}）。会话已停止并从列表移除，重启应用后可重试删除。`, 500)
      }
      throw new DeleteRefusal('failed', `无法删除本地文件（${reason}）`, 500)
    }

    await detachFromWorkspaces(sessionId)
    await dropProjectionCache(sessionId, wasLive)

    // A live Session already produced `api-session/removed` through detach; a
    // cold one has no store entry to announce it, so publish the removal the
    // client list listens to. Consumers treat a repeated removal as a no-op.
    try {
      ctx.emit('api-session/removed', sessionId)
    } catch (error) {
      ctx.logger.warn(`session-delete: announcing removal of '${sessionId}' failed: ${describeError(error)}`)
    }

    return { sessionId, wasLive }
  }

  /** Sessions with a delete currently in flight; a second window gets 409 busy. */
  const deleting = new Set()

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    auth: 'required',
    handler: async (req, res, peer) => {
      if (res.destroyed) return
      const refusal = peerRefusal(peer)
      if (refusal !== null) {
        sendJson(res, refusal.status, { ok: false, code: refusal.code, message: '删除请求未通过连接校验。' })
        return
      }
      let rest = ''
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        rest = url.pathname.startsWith(API_PREFIX) ? url.pathname.slice(API_PREFIX.length) : ''
      } catch {
        sendJson(res, 400, { ok: false, code: 'bad-request', message: '请求地址无效。' })
        return
      }
      if (rest === '/delete' && req.method !== 'POST') {
        sendJson(res, 405, { ok: false, code: 'method-not-allowed', message: '该接口只接受 POST 请求。' }, { allow: 'POST' })
        return
      }
      if (rest !== '/delete') {
        sendJson(res, 404, { ok: false, code: 'not-found', message: '未知的会话删除接口。' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const sessionId = assertSessionId(body.sessionId)
        if (deleting.has(sessionId)) {
          throw new DeleteRefusal('busy', '该会话正在删除中，请稍候。', 409)
        }
        deleting.add(sessionId)
        try {
          const result = await deleteSession(sessionId)
          sendJson(res, 200, { ok: true, ...result })
        } finally {
          deleting.delete(sessionId)
        }
      } catch (error) {
        if (error instanceof DeleteRefusal) {
          sendJson(res, error.status, { ok: false, code: error.code, message: error.message })
          return
        }
        ctx.logger.warn(`session-delete: deleting a session failed: ${describeError(error)}`)
        sendJson(res, 500, { ok: false, code: 'failed', message: `内部错误：${describeError(error)}` })
      }
    },
  }), 'session-delete: delete route')
}
