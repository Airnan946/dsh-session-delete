/**
 * Web half of the Session Delete plugin.
 *
 * It contributes three things to the existing Session row UI:
 *   1. a `session.delete` action in the shared context menu (order 700,
 *      `afterContent`) that asks the Host to delete one Session after a
 *      confirmation dialog; as a data action it sorts after the built-in
 *      Archive action (order 600) and is the last row of the menu;
 *   2. a `session.delete` shortcut (⇧⌘D on desktop, ⌥⌘D in a browser) that
 *      offers the same dialog for the Session currently open;
 *   3. a right-click handler that opens the row's own "..." menu, which the
 *      shipped row otherwise only opens from its trigger button.
 *
 * The dialog is a `shell.overlay` entry styled from the host theme tokens; it
 * shares one small store with the menu row and the shortcut so every entry
 * point ends in the same confirmation and the same Host call.
 */

window.__ModuleLoader__.load({
  id: '@airnan946/dsh-session-delete',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'session-delete'
    const API = '/session-delete/api'
    const MENU_ORDER = 700
    const MENU_ICON_KEY = 'session-delete.trash'
    const OVERLAY_ORDER = 500
    const DELETE_TIMEOUT_MS = 30_000

    const zh = {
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

    const en = {
      'menu.delete': 'Delete session',
      'shortcut.noSession': 'No session to delete',
      'confirm.title': 'Delete session',
      'confirm.desc': 'Permanently delete session "{title}", its entire history, and its local files. This cannot be undone.',
      'confirm.action': 'Delete',
      'confirm.pending': 'Deleting…',
      'confirm.running': 'This session is still running. Stop its current answer, tool call, or background jobs first.',
      'confirm.untitled': 'Untitled session',
      'cancel': 'Cancel',
      'close': 'Close',
      'error.active': 'This session is still running, so it cannot be deleted. Stop it and try again.',
      'error.busy': 'This session is already being deleted. Please wait.',
      'error.unknown': 'This session was not found; it may already be deleted.',
      'error.unauthorized': 'The delete request failed authorization. Refresh the window and try again.',
      'error.badRequest': 'The delete request was invalid.',
      'error.unsupported': 'This Harness version does not support deleting session files.',
      'error.response': 'The delete response could not be read. Refresh the window to check whether the session is gone.',
      'error.failed': 'Delete failed: {message}',
      'error.network': 'Could not reach the Harness host: {message}',
      'error.timeout': 'The delete request timed out. Make sure the app is still running and try again.',
      'error.http': 'The delete request failed (HTTP {status}).',
    }

    const CSS = `
.dsd-root{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px;pointer-events:auto}
.dsd-mask{position:absolute;inset:0;background:var(--dsw-alias-bg-mask-1, rgba(0,0,0,.32));backdrop-filter:var(--dsw-mask-blur, none)}
.dsd-dialog{box-sizing:border-box;position:relative;z-index:1;display:flex;flex-direction:column;gap:16px;width:min(440px,100%);max-height:calc(100dvh - 48px);overflow:auto;padding:22px 24px 24px;border:0;border-radius:var(--dsw-radius-panel, 14px);background:var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-overlay));color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent, 0 24px 48px -12px rgba(0,0,0,.45));outline:none}
.dsd-header{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dsd-title{margin:0;font-size:16px;line-height:24px;font-weight:500;color:var(--dsw-alias-label-primary)}
.dsd-close{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;border:none;border-radius:var(--dsw-radius-sm, 6px);background:transparent;cursor:pointer;color:var(--dsw-alias-label-secondary)}
.dsd-close:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12))}
.dsd-close:disabled{opacity:.5;cursor:default}
.dsd-desc{margin:0;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);word-break:break-word}
.dsd-warning{display:flex;align-items:flex-start;gap:8px;font-size:13px;line-height:20px;color:var(--dsw-alias-state-warn-primary)}
.dsd-warning svg{flex:none;margin-top:3px}
.dsd-error{padding:8px 10px;border-radius:var(--dsw-radius-md, 8px);background:var(--dsw-alias-bg-layer-1, transparent);border:.5px solid var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary);font-size:13px;line-height:20px;word-break:break-word}
.dsd-status{font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dsd-footer{display:flex;align-items:center;justify-content:flex-end;gap:8px}
.dsd-button{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:36px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md, 8px);background:transparent;color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px;cursor:pointer}
.dsd-button:disabled{opacity:.5;cursor:default}
.dsd-button-outline{border:.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.4))}
.dsd-button-danger{background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-label-primary-foreground, #fff)}
.dsd-button-danger:hover:not(:disabled){filter:brightness(1.08)}
`

    /** Minimal observable store; `useSyncExternalStore` accepts it directly. */
    function createStore(initial) {
      let state = initial
      const listeners = new Set()
      return {
        get: () => state,
        set: (next) => {
          state = next
          for (const listener of [...listeners]) listener()
        },
        subscribe: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      }
    }

    function useStore(store) {
      return React.useSyncExternalStore(store.subscribe, store.get, store.get)
    }

    /**
     * The Harness icon set's own trash glyph: 16px grid, 1px stroke, no round caps,
     * so it sits next to the pin/archive/rename rows as the same family.
     */
    function TrashIcon({ size = 14 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        strokeWidth: 1,
        'aria-hidden': true,
        focusable: 'false',
      },
      h('path', { d: 'M1.28149 3.88831H14.7187', stroke: 'currentColor' }),
      h('path', { d: 'M5.41602 3.88833V2.47962C5.41602 2.29282 5.52492 2.11366 5.71876 1.98157C5.9126 1.84948 6.17551 1.77527 6.44964 1.77527H9.55053C9.82466 1.77527 10.0876 1.84948 10.2814 1.98157C10.4753 2.11366 10.5842 2.29282 10.5842 2.47962V3.88833', stroke: 'currentColor' }),
      h('path', { d: 'M2.57349 3.88831L3.19366 13.2943C3.21937 13.5502 3.33952 13.7872 3.53065 13.9593C3.72178 14.1313 3.97016 14.2259 4.22729 14.2246H11.7728C12.0299 14.2259 12.2783 14.1313 12.4694 13.9593C12.6605 13.7872 12.7807 13.5502 12.8064 13.2943L13.4266 3.88831', stroke: 'currentColor' }),
      h('path', { d: 'M6.44946 6.98926V11.1238', stroke: 'currentColor' }),
      h('path', { d: 'M9.55054 6.98926V11.1238', stroke: 'currentColor' }))
    }

    function CloseIcon() {
      return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', strokeWidth: 1, 'aria-hidden': true, focusable: 'false' },
        h('path', { d: 'M2.5 2.5L13.5 13.5', stroke: 'currentColor' }),
        h('path', { d: 'M13.5 2.5L2.5 13.5', stroke: 'currentColor' }))
    }

    function WarningIcon() {
      return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', strokeWidth: 1, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: 'false' },
        h('path', { d: 'M6.87 2.6a1.33 1.33 0 0 1 2.26 0l5.34 9.33A1.33 1.33 0 0 1 13.33 14H2.67a1.33 1.33 0 0 1-1.14-2.07Z', stroke: 'currentColor' }),
        h('path', { d: 'M8 6v3m0 2.33h.01', stroke: 'currentColor' }))
    }

    /** One `shell.overlay` entry: the shared confirmation dialog plus its styles. */
    function SessionDeleteOverlay({ useSessions, store, confirmDelete, closeDelete, t }) {
      const state = useStore(store)
      const request = state.request
      const sessionId = request === null ? undefined : request.sessionId
      const running = useSessions((snapshot) => sessionId !== undefined && snapshot?.byId?.[sessionId]?.running === true)
      const dialogRef = React.useRef(null)
      const previousFocus = React.useRef(null)
      const open = request !== null

      React.useEffect(() => {
        if (!open) return undefined
        previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        dialogRef.current?.focus()
        const onKeyDown = (event) => {
          const dialog = dialogRef.current
          if (event.key === 'Tab' && dialog !== null) {
            const focusable = [...dialog.querySelectorAll('button:not(:disabled)')]
            if (focusable.length === 0) {
              event.preventDefault()
              dialog.focus()
              return
            }
            const first = focusable[0]
            const last = focusable[focusable.length - 1]
            const active = document.activeElement
            const leaving = event.shiftKey ? active === first || active === dialog : active === last
            if (leaving) {
              event.preventDefault()
              ;(event.shiftKey ? last : first).focus()
            }
            return
          }
          if (event.key !== 'Escape' || event.shiftKey || event.defaultPrevented) return
          if (store.get().busy) return
          event.preventDefault()
          closeDelete()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('keydown', onKeyDown)
          const previous = previousFocus.current
          previousFocus.current = null
          if (previous !== null && previous.isConnected) previous.focus()
        }
      }, [open, closeDelete])

      return h(React.Fragment, null,
        h('style', { key: 'styles' }, CSS),
        request === null ? null : h('div', { className: 'dsd-root', role: 'presentation' },
          h('div', {
            className: 'dsd-mask',
            'aria-hidden': true,
            onClick: () => {
              if (!store.get().busy) closeDelete()
            },
          }),
          h('div', {
            ref: dialogRef,
            className: 'dsd-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': 'dsd-title',
            'aria-describedby': 'dsd-desc',
            tabIndex: -1,
          },
          h('div', { className: 'dsd-header' },
            h('h2', { id: 'dsd-title', className: 'dsd-title' }, t('confirm.title')),
            h('button', {
              type: 'button',
              className: 'dsd-close',
              'aria-label': t('close'),
              disabled: state.busy,
              onClick: closeDelete,
            }, h(CloseIcon))),
          h('p', { id: 'dsd-desc', className: 'dsd-desc' }, t('confirm.desc', { title: request.displayTitle })),
          running ? h('div', { className: 'dsd-warning', role: 'alert' }, h(WarningIcon), h('span', null, t('confirm.running'))) : null,
          state.error === null ? null : h('div', { className: 'dsd-error', role: 'alert' }, state.error),
          state.busy ? h('div', { className: 'dsd-status', role: 'status' }, t('confirm.pending')) : null,
          h('div', { className: 'dsd-footer' },
            h('button', {
              type: 'button',
              className: 'dsd-button dsd-button-outline',
              disabled: state.busy,
              onClick: closeDelete,
            }, t('cancel')),
            h('button', {
              type: 'button',
              className: 'dsd-button dsd-button-danger',
              disabled: state.busy || running,
              onClick: confirmDelete,
            }, t('confirm.action'))))))
    }

    /**
     * Split the workspace locale's Session-actions label into the text around
     * its `{name}` placeholder, so one row's menu trigger can be identified by
     * its accessible name alone instead of by DOM position.
     * @param workspaceT - translate function bound to the `workspace` namespace.
     * @returns the surrounding text, or null when the label is unavailable.
     */
    function sessionActionsTemplate(workspaceT) {
      const sentinel = '\u0000'
      const template = workspaceT('actions.session.aria', { name: sentinel })
      const at = template.indexOf(sentinel)
      if (at < 0) return null
      const prefix = template.slice(0, at)
      const suffix = template.slice(at + sentinel.length)
      if (prefix === '' && suffix === '') return null
      return { prefix, suffix }
    }

    /**
     * The row's "..." trigger is the one button in its action strip whose
     * accessible name is the workspace's Session-actions label. Everything else
     * in that strip is a Session action (archive, unarchive, pin, unpin), which a
     * right-click must never press.
     * @param buttons - the row's action-strip buttons, in DOM order.
     * @param template - text around the label's `{name}` placeholder.
     * @returns the trigger button, or null when it cannot be identified.
     */
    function findSessionActionsButton(buttons, template) {
      if (template === null) return null
      for (const button of buttons) {
        const label = button.getAttribute('aria-label')
        if (label === null) continue
        if (label.startsWith(template.prefix) && label.endsWith(template.suffix)) return button
      }
      return null
    }

    /**
     * One `sidebar.workspaces.session.row.action` entry that renders nothing and
     * only makes the row's own menu reachable from a right-click.
     *
     * A Session row exposes no event seat for its pointer events, so this entry
     * lives inside the row's action strip and asks the row's own "..." trigger to
     * open the same menu instead of re-implementing it.
     *
     * The slot renderer wraps these entries in a `display: contents` anchor, so
     * the entry's parent holds only the row actions (archive, pin) — never the
     * menu trigger. The trigger is therefore looked up on the whole row and
     * identified by its accessible name; pressing a row action instead would
     * archive or pin the Session.
     */
    function SessionRowRightClick({ sessionId, workspaceT }) {
      const ref = React.useRef(null)

      React.useEffect(() => {
        const node = ref.current
        const cluster = node === null ? null : node.parentElement
        if (cluster === null || typeof cluster.closest !== 'function') return undefined
        const row = cluster.closest('[data-row-key^="session:"]')
        if (row === null) return undefined
        const onContextMenu = (event) => {
          if (event.defaultPrevented) return
          const buttons = [...row.querySelectorAll('button')]
          const trigger = findSessionActionsButton(buttons, sessionActionsTemplate(workspaceT))
          if (trigger === null || trigger.disabled === true) return
          // A hidden strip has no rectangle, so the Menu would open at the
          // viewport corner. Leave that gesture to the browser instead.
          if (trigger.getBoundingClientRect().width === 0) return
          event.preventDefault()
          trigger.click()
          // A secondary-click gesture that also produces a primary click (for
          // example macOS Control-click) would otherwise press whatever row
          // action now sits under the pointer.
          const swallowStrayClick = (clickEvent) => {
            if (!(clickEvent.target instanceof Element)) return
            const button = clickEvent.target.closest('button')
            if (button === null || button === trigger || !cluster.contains(button)) return
            clickEvent.preventDefault()
            clickEvent.stopPropagation()
          }
          row.addEventListener('click', swallowStrayClick, true)
          window.setTimeout(() => row.removeEventListener('click', swallowStrayClick, true), 400)
        }
        row.addEventListener('contextmenu', onContextMenu)
        return () => row.removeEventListener('contextmenu', onContextMenu)
      }, [sessionId, workspaceT])

      return h('span', {
        ref,
        hidden: true,
        'aria-hidden': 'true',
        'data-session-delete-row': '',
        style: { display: 'none' },
      })
    }

    /** `apply` runs once per page; every registration is owned by an effect. */
    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'session-delete: dictionaries')

      const store = createStore({ request: null, busy: false, error: null })
      const workspaceT = ctx.locale.bind('workspace')

      const sessionsSnapshot = () => {
        try {
          return ctx.sessions.list.getSnapshot()
        } catch {
          return { byId: {} }
        }
      }

      const requestDelete = (sessionId, displayTitle) => {
        if (typeof sessionId !== 'string' || sessionId === '') return
        if (store.get().busy) return
        const row = sessionsSnapshot().byId?.[sessionId]
        const title = typeof displayTitle === 'string' && displayTitle.trim() !== ''
          ? displayTitle
          : (typeof row?.displayTitle === 'string' && row.displayTitle !== '' ? row.displayTitle : t('confirm.untitled'))
        store.set({
          request: { sessionId, displayTitle: title, current: (row?.retainedBy?.mainView ?? 0) > 0 },
          busy: false,
          error: null,
        })
      }

      const closeDelete = () => {
        if (store.get().busy) return
        store.set({ request: null, busy: false, error: null })
      }

      const clearCurrentSession = () => {
        try {
          const uiWorkspace = ctx.get('uiWorkspace')
          if (uiWorkspace !== undefined && typeof uiWorkspace.clearMain === 'function') {
            uiWorkspace.clearMain()
            return
          }
        } catch (error) {
          console.warn('session-delete: clearing the main view failed:', error)
        }
        try {
          ctx.get('layout')?.selectPanel?.(null)
        } catch {
          /* navigation is cosmetic here: the row is already gone */
        }
      }

      const failureText = (code, message, status) => {
        switch (code) {
          case 'active': return t('error.active')
          case 'busy': return t('error.busy')
          case 'unknown': return t('error.unknown')
          case 'unauthorized':
          case 'forbidden': return t('error.unauthorized')
          case 'bad-request': return t('error.badRequest')
          case 'unsupported': return t('error.unsupported')
          case 'http': return t('error.http', { status: String(status ?? '') })
          default:
            return t('error.failed', {
              message: typeof message === 'string' && message !== '' ? message : code,
            })
        }
      }

      const confirmDelete = async () => {
        const current = store.get()
        const request = current.request
        if (request === null || current.busy) return
        store.set({ request, busy: true, error: null })
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), DELETE_TIMEOUT_MS)
        let response
        let body = null
        try {
          response = await fetch(`${API}/delete`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: request.sessionId }),
            signal: controller.signal,
          })
          body = await response.json().catch(() => null)
        } catch (error) {
          const timedOut = controller.signal.aborted
          store.set({
            request,
            busy: false,
            error: timedOut
              ? t('error.timeout')
              : t('error.network', {
                message: typeof error?.message === 'string' && error.message !== '' ? error.message : String(error),
              }),
          })
          return
        } finally {
          clearTimeout(timer)
        }
        if (body === null || body.ok !== true) {
          if (body === null && response.ok === true) {
            store.set({ request, busy: false, error: t('error.response') })
            return
          }
          let code = typeof body?.code === 'string' ? body.code : undefined
          if (code === undefined) {
            code = response.status === 401 || response.status === 403 ? 'unauthorized' : 'http'
          }
          store.set({
            request,
            busy: false,
            error: failureText(
              code,
              typeof body?.message === 'string' ? body.message : undefined,
              response.status,
            ),
          })
          return
        }
        if (store.get().request !== request) return
        store.set({ request: null, busy: false, error: null })
        if (request.current) clearCurrentSession()
      }

      // The legacy `sidebar.workspaces.session.menu.item` Slot always renders
      // before the built-in Archive data action, so the delete row registered
      // there was never the last row. Register a data action instead: with
      // `afterContent` and an order above Archive's 600 it sits in the menu
      // footer, after Archive, and the shared menu handles styling, keyboard
      // navigation, the danger color, the icon Slot and the `commandId`
      // shortcut hint.
      ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
        name: 'contextMenu.icon',
        key: MENU_ICON_KEY,
      }, TrashIcon))
      ctx.effect(() => ctx.contextMenus.register({
        id: 'session.delete',
        target: 'session',
        order: MENU_ORDER,
        observe: () => [ctx.locale],
        resolve: ({ sessionId, displayTitle }) => [{
          id: 'delete',
          label: t('menu.delete'),
          icon: { key: MENU_ICON_KEY },
          commandId: 'session.delete',
          danger: true,
          afterContent: true,
          run: () => requestDelete(sessionId, displayTitle),
        }],
      }), 'session-delete: menu action')

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'session-delete.confirm',
        order: OVERLAY_ORDER,
        inject: () => ({ store, confirmDelete, closeDelete, t }),
      }, SessionDeleteOverlay))

      // `⇧⌘D` mirrors the archive command's `⇧⌘A`: it acts on the Session that
      // is currently open. A browser cannot receive that combination, so the
      // web default is `⌥⌘D`, exactly as archive degrades to `⌥⌘A`.
      try {
        ctx.effect(() => ctx.shortcuts.register({
          id: 'session.delete',
          label: () => t('menu.delete'),
          aliases: ['delete session', 'remove session'],
          defaults: {
            'desktop:macos': { code: 'KeyD', modifiers: ['primary', 'shift'] },
            'desktop:windows': { code: 'KeyD', modifiers: ['primary', 'shift'] },
            'desktop:linux': { code: 'KeyD', modifiers: ['primary', 'shift'] },
            'web:macos': { code: 'KeyD', modifiers: ['primary', 'alt'] },
            'web:windows': { code: 'KeyD', modifiers: ['primary', 'alt'] },
          },
          regions: ['page', 'editable'],
          modals: [],
          resolve: () => {
            const current = Object.values(sessionsSnapshot().byId ?? {})
              .find((row) => (row.retainedBy?.mainView ?? 0) > 0)
            if (current === undefined || current.blank === true) {
              return { status: 'blocked', reason: t('shortcut.noSession') }
            }
            return {
              status: 'handled',
              run: () => requestDelete(current.id, current.displayTitle),
            }
          },
        }), 'session-delete: shortcut')
      } catch (error) {
        console.warn('session-delete: the delete shortcut is unavailable:', error)
      }

      // The shipped row opens its menu only from the "..." trigger; a row has no
      // event seat for its own pointer events, so this hidden entry in the row's
      // action strip binds the right-click that opens the same menu.
      ctx.slots.inject('sidebar.workspaces.session.row.action', () => ctx.slots.register({
        name: 'sidebar.workspaces.session.row.action',
        id: 'session-delete.row',
        order: 0,
        inject: () => ({ workspaceT }),
      }, SessionRowRightClick))
    }

    return {
      inject: ['slots', 'locale', 'shortcuts', 'sessions', 'layout', 'contextMenus'],
      apply,
    }
  },
})
