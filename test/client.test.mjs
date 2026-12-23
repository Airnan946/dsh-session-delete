import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const CLIENT = new URL('../client.js', import.meta.url)
const source = fs.readFileSync(CLIENT, 'utf8')
const realSetTimeout = setTimeout
const realClearTimeout = clearTimeout

// --- fake React -------------------------------------------------------------
const h = (type, props, ...children) => ({ type, props: { ...(props ?? {}), children: children.length === 0 ? undefined : children.length === 1 ? children[0] : children } })
const React = {
  createElement: h,
  Fragment: Symbol('fragment'),
  useRef: (v) => ({ current: v ?? null }),
  useEffect: () => undefined,
  useLayoutEffect: () => undefined,
  useState: (v) => [typeof v === 'function' ? v() : v, () => undefined],
  useMemo: (fn) => fn(),
  useCallback: (fn) => fn,
  useId: () => ':r1:',
  useSyncExternalStore: (subscribe, get) => get(),
}

let captured = null
const sandbox = {
  window: { __ModuleLoader__: { load: (def) => { captured = def } } },
  document: { activeElement: null, createElement: () => ({}), addEventListener() {}, removeEventListener() {} },
  HTMLElement: class {},
  fetch: async () => ({ json: async () => ({ ok: true }) }),
  AbortController,
  console,
  setTimeout,
  clearTimeout,
  queueMicrotask,
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)
new vm.Script(source, { filename: 'client.js' }).runInContext(sandbox)

const results = []
const check = (name, ok, detail) => { results.push({ name, ok, detail }) }

check('module loaded', captured !== null && captured.id === '@airnan946/dsh-session-delete')

const factory = captured.factory
const client = factory((id) => { if (id === 'react') return React; throw new Error('unexpected require ' + id) })
check('exports inject/apply', typeof client.apply === 'function' && Array.isArray(client.inject))

const zhDict = {
  'menu.delete': '删除会话',
  'shortcut.noSession': '当前没有可删除的会话',
  'confirm.title': '删除会话',
  'confirm.desc': '将永久删除会话「{title}」及其全部对话记录和本地文件，此操作无法撤销。',
  'confirm.action': '删除',
  'confirm.pending': '正在删除…',
  'confirm.running': '该会话仍在运行，请先停止当前回答、工具调用或后台任务。',
  'confirm.untitled': '未命名会话',
  'cancel': '取消',
  'close': '关闭',
  'error.active': '该会话仍在运行，无法删除。请先停止后再试。',
  'error.busy': '该会话正在删除中，请稍候。',
  'error.unknown': '未找到该会话，它可能已被删除。',
  'error.unauthorized': '删除请求未通过身份校验，请刷新窗口后重试。',
  'error.badRequest': '删除请求无效。',
  'error.unsupported': '当前 Harness 版本不支持删除会话文件。',
  'error.response': '删除请求的响应无法解析，请刷新窗口确认会话是否已删除。',
  'error.failed': '删除失败：{message}',
  'error.network': '无法连接到 Harness 主机：{message}',
  'error.timeout': '删除请求超时，请确认应用仍在运行后重试。',
  'error.http': '删除请求失败（HTTP {status}）。',
}
const translate = (key, vars) => (
  (zhDict[key] ?? key).replace(/\{(\w+)\}/g, (m, k) => String(vars?.[k] ?? m))
)

// --- fake ctx ---------------------------------------------------------------
const registrations = []
const shortcuts = []
const menuRegistrations = []
let clearedMain = 0
const ctx = {
  slots: {
    inject: (name, fn) => fn(),
    register: (decl, component) => { registrations.push({ decl, component }); return () => undefined },
  },
  contextMenus: {
    register: (def) => { menuRegistrations.push(def); return () => undefined },
  },
  effect: (fn) => fn(),
  shortcuts: { register: (def) => { shortcuts.push(def); return () => undefined } },
  locale: {
    register: () => () => undefined,
    bind: () => (key, vars) => {
      if (key === 'actions.session.aria') return '会话“{name}”的操作'.replace('{name}', String(vars?.name ?? ''))
      return translate(key, vars)
    },
  },
  sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
  layout: {},
  get: (name) => (name === 'uiWorkspace' ? { clearMain: () => { clearedMain += 1 } } : undefined),
  on: () => () => undefined,
  provide: () => () => undefined,
}

client.apply(ctx)

const bySlot = (name) => registrations.find((r) => r.decl.name === name)
check('does not register the legacy menu row', bySlot('sidebar.workspaces.session.menu.item') === undefined)
check('registers overlay', bySlot('shell.overlay') !== undefined)
check('registers row right-click', bySlot('sidebar.workspaces.session.row.action') !== undefined)

check('registers one context menu action', menuRegistrations.length === 1, String(menuRegistrations.length))
const menu = menuRegistrations[0]
check('menu action targets sessions', menu.id === 'session.delete' && menu.target === 'session')
check('menu order sorts after built-in archive (600)', menu.order === 700 && menu.order > 600, String(menu.order))
check('menu observes locale', Array.isArray(menu.observe({ sessionId: 'session-x' })) && menu.observe({ sessionId: 'session-x' }).length === 1)

const resolveMenu = (sessionId, displayTitle) => menu.resolve({ sessionId, displayTitle })
const actions = resolveMenu('session-x', 'Demo')
check('menu resolves one delete action', Array.isArray(actions) && actions.length === 1, JSON.stringify(actions))
const action = actions[0]
check('menu action is a danger footer row without a separator above', action?.id === 'delete' && action?.danger === true && action?.separatorBefore === undefined && action?.afterContent === true, JSON.stringify(action))
check('menu action label is localized', action?.label === zhDict['menu.delete'], String(action?.label))
check('menu action links the shortcut command', action?.commandId === 'session.delete', String(action?.commandId))
check('menu action references the icon slot key', action?.icon?.key === 'session-delete.trash', JSON.stringify(action?.icon))
check('menu action has a run callback', typeof action?.run === 'function')

// --- render the menu icon ---------------------------------------------------
const iconSlot = bySlot('contextMenu.icon')
check('registers contextMenu icon key', iconSlot?.decl?.key === 'session-delete.trash', JSON.stringify(iconSlot?.decl))
const tree = iconSlot.component({})
const nodes = []
const walk = (node) => {
  if (node == null) return
  if (Array.isArray(node)) { node.forEach(walk); return }
  if (typeof node !== 'object') return
  if (typeof node.type === 'function') { walk(node.type(node.props ?? {})); return }
  nodes.push(node)
  walk(node.props?.children)
}
walk(tree)

const svg = nodes.find((n) => n.type === 'svg')
check('icon svg is 14px', svg?.props.width === 14 && svg?.props.height === 14, JSON.stringify({ w: svg?.props.width, h: svg?.props.height }))
check('icon uses 16 grid', svg?.props.viewBox === '0 0 16 16')
check('icon stroke is 1', svg?.props.strokeWidth === 1, String(svg?.props.strokeWidth))
check('icon has no round caps', svg?.props.strokeLinecap === undefined)

const paths = nodes.filter((n) => n.type === 'path')
check('icon has 5 paths', paths.length === 5, String(paths.length))
const ds = paths.map((p) => p.props.d)
// exact primitive geometry (dsh icon set trash glyph)
const expected = [
  'M1.28149 3.88831H14.7187',
  'M5.41602 3.88833V2.47962C5.41602 2.29282 5.52492 2.11366 5.71876 1.98157C5.9126 1.84948 6.17551 1.77527 6.44964 1.77527H9.55053C9.82466 1.77527 10.0876 1.84948 10.2814 1.98157C10.4753 2.11366 10.5842 2.29282 10.5842 2.47962V3.88833',
  'M2.57349 3.88831L3.19366 13.2943C3.21937 13.5502 3.33952 13.7872 3.53065 13.9593C3.72178 14.1313 3.97016 14.2259 4.22729 14.2246H11.7728C12.0299 14.2259 12.2783 14.1313 12.4694 13.9593C12.6605 13.7872 12.7807 13.5502 12.8064 13.2943L13.4266 3.88831',
  'M6.44946 6.98926V11.1238',
  'M9.55054 6.98926V11.1238',
]
check('icon geometry matches the icon set', JSON.stringify(ds) === JSON.stringify(expected), JSON.stringify(ds[0]))
check('icon paths stroke currentColor', paths.every((p) => p.props.stroke === 'currentColor' && p.props.strokeWidth === undefined))

// the legacy hand-drawn menu styles are gone; styling comes from the shared menu
const cssStart = source.indexOf('const CSS = `') + 'const CSS = `'.length
const cssEnd = source.indexOf('\n`', cssStart)
const css = source.slice(cssStart, cssEnd)
check('css extracted', css.length > 500, String(css.length))
check('legacy menu styles removed', !/\.dsd-menu/.test(css))

// dialog icons use the same 1px outline family
const svgs = []
const collect = (node) => {
  if (node == null) return
  if (Array.isArray(node)) { node.forEach(collect); return }
  if (typeof node !== 'object') return
  if (typeof node.type === 'function') { collect(node.type(node.props ?? {})); return }
  if (node.type === 'svg') svgs.push(node)
  collect(node.props?.children)
}
const overlay = bySlot('shell.overlay')
const dialogTree = overlay.component({
  useSessions: () => false,
  ...overlay.decl.inject(),
  store: { get: () => ({ request: { sessionId: 'session-x', displayTitle: 'Demo', current: false }, busy: false, error: null }), subscribe: () => () => undefined, set: () => undefined },
})
collect(dialogTree)
const closeIcon = svgs.find((s) => s.props.children?.[0]?.props?.d === 'M2.5 2.5L13.5 13.5' || s.props.children?.[0]?.props?.d?.startsWith('M2.5'))
check('dialog close uses icon set X', closeIcon !== undefined)
check('dialog icons use 1px stroke', svgs.every((s) => s.props.strokeWidth === 1), JSON.stringify(svgs.map((s) => s.props.strokeWidth)))

// --- confirm flow: request lifecycle, response mapping, busy guard ----------
const requestDelete = (sessionId, displayTitle) => {
  resolveMenu(sessionId, displayTitle)[0].run()
}
const overlayInjected = overlay.decl.inject()
const store = overlayInjected.store
const restoreFetch = sandbox.fetch
const setSnapshot = (byId) => { ctx.sessions.list = { getSnapshot: () => ({ byId }) } }
const resetDialog = () => { store.set({ request: null, busy: false, error: null }) }

store.set({ request: null, busy: false, error: null })
requestDelete('', 'Demo')
check('empty session id is ignored', store.get().request === null, JSON.stringify(store.get()))
requestDelete(undefined, 'Demo')
check('missing session id is ignored', store.get().request === null)

let fetchCalls = 0
sandbox.fetch = async (url, init) => {
  fetchCalls += 1
  check('fetch posts JSON to the delete route', url === '/session-delete/api/delete' && init.method === 'POST' && JSON.parse(init.body).sessionId === 'session-x', { url, init })
  return { status: 200, ok: true, json: async () => ({ ok: true, sessionId: 'session-x', wasLive: false }) }
}
setSnapshot({ 'session-x': { displayTitle: 'Demo', retainedBy: { mainView: 1 } } })
clearedMain = 0
requestDelete('session-x', 'Demo')
check('request records the current flag', store.get().request?.current === true && store.get().request?.displayTitle === 'Demo', JSON.stringify(store.get()))
await overlayInjected.confirmDelete()
check('success clears the dialog', store.get().request === null && store.get().busy === false && store.get().error === null, JSON.stringify(store.get()))
check('deleting the current session clears the main view', clearedMain === 1, String(clearedMain))
check('one fetch per confirmation', fetchCalls === 1, String(fetchCalls))

clearedMain = 0
setSnapshot({ 'session-y': { displayTitle: 'Other', retainedBy: { mainView: 0 } } })
sandbox.fetch = async () => ({ status: 200, ok: true, json: async () => ({ ok: true, wasLive: false }) })
requestDelete('session-y', 'Other')
await overlayInjected.confirmDelete()
check('deleting a non-current session keeps the main view', clearedMain === 0 && store.get().request === null, String(clearedMain))

const runFailure = async (response, rejectMessage) => {
  resetDialog()
  sandbox.fetch = async () => {
    if (rejectMessage !== undefined) throw new Error(rejectMessage)
    return response
  }
  requestDelete('session-x', 'Demo')
  await overlayInjected.confirmDelete()
  return store.get()
}

const plain401 = await runFailure({ status: 401, ok: false, json: async () => { throw new Error('not json') } })
check('401 plain response maps to authorization copy', plain401.error === zhDict['error.unauthorized'] && plain401.request?.sessionId === 'session-x' && plain401.busy === false, JSON.stringify(plain401))

const plain500 = await runFailure({ status: 500, ok: false, json: async () => { throw new Error('not json') } })
check('non-JSON HTTP failure maps to status copy', plain500.error === '删除请求失败（HTTP 500）。', String(plain500.error))

const okButUnreadable = await runFailure({ status: 200, ok: true, json: async () => { throw new Error('not json') } })
check('unreadable 2xx response reports an unreadable response', okButUnreadable.error === zhDict['error.response'], String(okButUnreadable.error))

const offline = await runFailure(undefined, 'boom')
check('network failure keeps the cause', offline.error === '无法连接到 Harness 主机：boom', String(offline.error))

const active = await runFailure({ status: 409, ok: false, json: async () => ({ ok: false, code: 'active', message: 'host text' }) })
check('active refusal maps to active copy', active.error === zhDict['error.active'], String(active.error))

const busy = await runFailure({ status: 409, ok: false, json: async () => ({ ok: false, code: 'busy', message: 'host text' }) })
check('busy refusal maps to busy copy', busy.error === zhDict['error.busy'], String(busy.error))

resetDialog()
sandbox.setTimeout = (fn, ms) => {
  if (ms >= 1000) { queueMicrotask(fn); return 1 }
  return realSetTimeout(fn, ms)
}
sandbox.fetch = (url, init) => new Promise((resolve, reject) => {
  init.signal.addEventListener('abort', () => reject(new Error('The operation was aborted')))
})
requestDelete('session-x', 'Demo')
await overlayInjected.confirmDelete()
check('aborted request maps to timeout copy', store.get().error === zhDict['error.timeout'], String(store.get().error))
sandbox.setTimeout = realSetTimeout

let releaseFetch
const inflight = new Promise((done) => { releaseFetch = done })
let callsWhileBusy = 0
sandbox.fetch = () => { callsWhileBusy += 1; return inflight }
resetDialog()
requestDelete('session-x', 'Demo')
const firstConfirm = overlayInjected.confirmDelete()
check('busy is set while the request is in flight', store.get().busy === true)
await overlayInjected.confirmDelete()
requestDelete('session-y', 'Other')
check('second confirmation and new requests are ignored while busy', callsWhileBusy === 1 && store.get().request?.sessionId === 'session-x', { callsWhileBusy, state: store.get() })
overlayInjected.closeDelete()
check('dialog cannot close while busy', store.get().request?.sessionId === 'session-x')
releaseFetch({ status: 200, ok: true, json: async () => ({ ok: true }) })
await firstConfirm
check('in-flight confirmation completes cleanly', store.get().request === null && store.get().busy === false, JSON.stringify(store.get()))

// running session disables the delete button and shows the warning
resetDialog()
requestDelete('session-x', 'Demo')
const runningNodes = []
const collectAll = (node) => {
  if (node == null) return
  if (Array.isArray(node)) { node.forEach(collectAll); return }
  if (typeof node !== 'object') return
  if (typeof node.type === 'function') { collectAll(node.type(node.props ?? {})); return }
  runningNodes.push(node)
  collectAll(node.props?.children)
}
collectAll(overlay.component({ useSessions: () => true, ...overlayInjected }))
const runningButton = runningNodes.find((n) => n.type === 'button' && String(n.props?.className).includes('dsd-button-danger'))
const runningWarning = runningNodes.find((n) => n.type === 'div' && n.props?.className === 'dsd-warning')
check('running session disables delete', runningButton?.props?.disabled === true)
check('running session shows the warning copy', runningWarning !== undefined && JSON.stringify(runningWarning.props.children).includes('该会话仍在运行'), JSON.stringify(runningWarning?.props?.children))
resetDialog()
sandbox.fetch = restoreFetch

const failing = results.filter((r) => !r.ok)
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok || r.detail === undefined ? '' : '  -> ' + r.detail}`)
console.log(`\n${results.length - failing.length}/${results.length} checks passed`)
process.exit(failing.length === 0 ? 0 : 1)
