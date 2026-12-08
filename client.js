/**
 * dsh-remote-workspaces — browser half.
 *
 * Replaces the "add workspace" directory flow with one dialog that can pick a
 * local directory, a WSL distribution directory, or an SSH host directory.
 * Registered with a negative priority so it wins the single cell over the
 * shipped occupant; removing this plugin restores the shipped dialog.
 *
 * Plain ES module, no build step: React comes from the platform module table,
 * styles ship as one <style> child, and every Host operation is a relative
 * `fetch` against the plugin's authenticated JSON prefix.
 */

window.__ModuleLoader__.load({
  id: 'dsh-remote-workspaces',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'remote-workspaces'
    const API = 'remote-workspaces'
    const HOLES = [
      'conversation.hero.workspace.directoryFlow',
      'sidebar.workspaces.directoryFlow',
      'workspace.picker.directoryFlow',
    ]

    /** The live client context, captured by apply() for event handlers. */
    let clientCtx

    /** Call one JSON verb on the plugin's Host prefix. */
    async function api(path, options) {
      const response = await fetch(`${API}${path}`, options)
      if (!response.ok) throw new Error(`request failed with HTTP ${response.status}`)
      return await response.json()
    }

    /** POST one JSON body. */
    function post(path, body) {
      return api(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    }

    /** Only directories can become a workspace. */
    function directories(entries) {
      return (entries ?? []).filter(entry => entry.type === 'directory')
    }

    /** Stable identity of one listing's source, so a result can be matched to its tab. */
    function sourceIdOf(target) {
      if (target.kind === 'wsl') return `wsl:${target.distro}`
      if (target.kind === 'ssh') return `ssh:${target.target}`
      return 'local'
    }

    /** Call the Host's native directory chooser when the composition serves one. */
    async function pickNativeDirectory() {
      const picker = clientCtx?.remote?.directoryPicker
      if (typeof picker?.pick !== 'function') return { ok: false, error: 'the native directory chooser is not available' }
      const controller = new AbortController()
      try {
        const result = await picker.pick(controller.signal)
        if (typeof result === 'string') return { ok: true, path: result }
        if (result !== null && typeof result === 'object') {
          if (result.ok === false) return { ok: false, error: result.error?.message ?? 'the chooser failed' }
          if (result.value === null || result.value === undefined) return { ok: true, path: null }
          return { ok: true, path: String(result.value) }
        }
        return { ok: true, path: null }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }

    const CSS = `
.rw-mask{position:fixed;inset:0;z-index:80;display:grid;place-items:center;background:rgb(0 0 0/.38);padding:24px}
.rw-card{width:min(620px,94vw);height:min(86vh,640px);display:flex;flex-direction:column;overflow:hidden;
  border:.5px solid var(--dsw-alias-border-l3, #d8d8d8);border-radius:var(--dsw-radius-lg,12px);
  background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);
  box-shadow:0 18px 48px light-dark(#00000026,#000000a0);font:13px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.rw-head{display:flex;align-items:center;gap:10px;padding:14px 16px 10px}
.rw-title{margin:0;font:600 15px/22px system-ui,-apple-system,"Segoe UI",sans-serif}
.rw-sub{color:var(--dsw-alias-label-secondary,#666);font-size:12px}
.rw-tabs{display:flex;gap:4px;padding:0 16px 10px}
.rw-tab{height:30px;padding:0 12px;border-radius:999px;cursor:pointer;font-size:12.5px;
  border:.5px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary,#666)}
.rw-tab:hover{background:var(--dsw-alias-bg-layer-2,#f4f4f4)}
.rw-tab[data-on]{background:var(--dsw-alias-bg-layer-3,#eaeaea);color:var(--dsw-alias-label-primary,#1a1a1a);
  border-color:var(--dsw-alias-border-l4,#cfcfcf);font-weight:600}
.rw-body{display:flex;flex-direction:column;gap:10px;padding:0 16px;min-height:0;flex:1 1 auto;overflow:hidden}
.rw-bar{display:flex;align-items:center;gap:6px}
.rw-path{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  padding:6px 8px;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-2,#f4f4f4);
  font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px}
.rw-list{flex:1 1 auto;min-height:80px;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;
  scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l4,#cfcfcf) transparent;
  border:.5px solid var(--dsw-alias-border-l3,#d8d8d8);
  border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-base,#fff)}
.rw-list:focus-visible{outline:2px solid color-mix(in srgb, var(--dsw-alias-label-primary,#1a1a1a) 45%, transparent);outline-offset:-2px}
.rw-list::-webkit-scrollbar{width:10px}
.rw-list::-webkit-scrollbar-track{background:transparent}
.rw-list::-webkit-scrollbar-thumb{background:color-mix(in srgb, var(--dsw-alias-label-secondary,#666) 35%, transparent);
  border-radius:8px;border:2px solid transparent;background-clip:content-box}
.rw-list::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb, var(--dsw-alias-label-secondary,#666) 55%, transparent);
  border:2px solid transparent;background-clip:content-box}
.rw-row{display:flex;align-items:center;gap:8px;width:100%;padding:7px 10px;border:0;background:transparent;
  color:inherit;font:inherit;text-align:left;cursor:pointer}
.rw-row:hover{background:var(--dsw-alias-bg-layer-2,#f4f4f4)}
.rw-row:disabled{cursor:default;opacity:.5}
.rw-row[data-current]{background:var(--dsw-alias-bg-layer-3,#eaeaea)}
.rw-row .rw-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rw-icon{width:14px;text-align:center;opacity:.7;flex:none}
.rw-empty{padding:18px;text-align:center;color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.rw-field{display:flex;flex-direction:column;gap:4px}
.rw-label{font-size:12px;color:var(--dsw-alias-label-secondary,#666)}
.rw-control{height:32px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l4,#cfcfcf);border-radius:var(--dsw-radius-sm,6px);
  background:var(--dsw-alias-bg-base,#fff);color:inherit;font:inherit;outline:none;min-width:0}
.rw-control:focus-visible{border-color:var(--dsw-alias-label-primary,#1a1a1a)}
.rw-inline{display:flex;gap:6px;align-items:center}
.rw-inline .rw-control{flex:1}
.rw-note{font-size:12px;color:var(--dsw-alias-label-secondary,#666);margin:0}
.rw-status{font-size:12px;padding:6px 8px;border-radius:var(--dsw-radius-sm,6px);
  background:var(--dsw-alias-bg-layer-2,#f4f4f4);color:var(--dsw-alias-label-secondary,#666)}
.rw-status[data-bad]{background:color-mix(in srgb, #d64545 14%, transparent);color:var(--dsw-alias-label-primary,#1a1a1a)}
.rw-status[data-good]{background:color-mix(in srgb, #2f9e44 14%, transparent);color:var(--dsw-alias-label-primary,#1a1a1a)}
.rw-error{font-size:12.5px;color:#d64545;white-space:pre-wrap;word-break:break-word}
.rw-foot{display:flex;align-items:center;gap:8px;padding:12px 16px 14px}
.rw-spacer{flex:1}
.rw-btn{height:32px;padding:0 14px;cursor:pointer;font:inherit;border-radius:var(--dsw-radius-md,8px);
  border:.5px solid var(--dsw-alias-border-l4,#cfcfcf);background:var(--dsw-alias-bg-layer-2,#f4f4f4);color:inherit}
.rw-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-3,#eaeaea)}
.rw-btn[data-primary]{background:var(--dsw-alias-label-primary,#1a1a1a);border-color:transparent;
  color:var(--dsw-alias-bg-layer-1,#fff);font-weight:600}
.rw-btn:disabled{opacity:.45;cursor:default}
`

    /**
     * The add-workspace dialog occupying the three directory-flow holes.
     * @param props - owner conversation plus the locale namespace seat.
     */
    function RemoteWorkspaceFlow({ open, busy, onPicked, onCancel, t }) {
      const [tab, setTab] = React.useState('local')
      const [host, setHost] = React.useState(null)
      const [listing, setListing] = React.useState(null)
      const [stateReady, setStateReady] = React.useState(false)
      const [loading, setLoading] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [distro, setDistro] = React.useState('')
      const [sshTarget, setSshTarget] = React.useState('')
      const [mountPath, setMountPath] = React.useState('')
      const [probe, setProbe] = React.useState(null)
      const [working, setWorking] = React.useState(false)
      const mountedRef = React.useRef(true)
      // The bound translator is captured rather than listed as an effect input:
      // depending on its identity would re-probe on every render.
      const tRef = React.useRef(t)
      tRef.current = t
      const listRef = React.useRef(null)
      // Every listing request carries a generation: a response that is no longer
      // the newest one is dropped, so a directory scan started by a previous open
      // can never paint over the tab the dialog actually shows.
      const loadSeq = React.useRef(0)

      React.useEffect(() => () => { mountedRef.current = false }, [])

      React.useEffect(() => {
        // A new interaction invalidates whatever the previous one left in flight.
        loadSeq.current += 1
        if (!open) return
        setTab('local')
        setListing(null)
        setError(null)
        setNotice(null)
        setProbe(null)
        setMountPath('')
        setSshTarget('')
        setDistro('')
        setHost(null)
        setStateReady(false)
        api('/state').then((value) => {
          if (!mountedRef.current) return
          setHost(value)
          const firstDistro = value?.wsl?.distros?.[0] ?? ''
          const firstHost = value?.ssh?.hosts?.[0]?.alias ?? ''
          setDistro(firstDistro)
          setSshTarget(firstHost)
        }).catch((reason) => {
          if (mountedRef.current) setError(reason instanceof Error ? reason.message : String(reason))
        }).finally(() => {
          if (mountedRef.current) setStateReady(true)
        })
      }, [open])

      /** Load one directory level for the active tab. */
      const load = React.useCallback(async (target) => {
        if (target === undefined) return
        const seq = ++loadSeq.current
        setLoading(true)
        setError(null)
        setListing(null)
        try {
          const query = new URLSearchParams()
          query.set('kind', target.kind)
          if (target.kind === 'wsl') query.set('distro', target.distro)
          if (target.kind === 'ssh') query.set('target', target.target)
          query.set('path', target.path ?? '')
          const result = await api(`/browse?${query.toString()}`)
          if (!mountedRef.current || seq !== loadSeq.current) return
          if (!result.ok) { setError(result.error ?? 'cannot list that directory'); return }
          setListing({ ...result, sourceId: sourceIdOf(target) })
        } catch (reason) {
          if (mountedRef.current && seq === loadSeq.current) {
            setError(reason instanceof Error ? reason.message : String(reason))
          }
        } finally {
          if (mountedRef.current && seq === loadSeq.current) setLoading(false)
        }
      }, [])

      React.useEffect(() => {
        // Browsing starts once the Host's target list has landed, so the first
        // paint of each open is the selected tab's own directory, never a default
        // distro's or the previous interaction's.
        if (!open || !stateReady) return
        if (tab === 'local') { void load({ kind: 'local', path: '' }); return }
        if (tab === 'wsl') {
          if (distro === '') { setListing(null); return }
          void load({ kind: 'wsl', distro, path: '' })
          return
        }
        if (sshTarget === '') { setListing(null); return }
        void load({ kind: 'ssh', target: sshTarget, path: '' })
      }, [open, stateReady, tab, distro, sshTarget, load])

      // Probe an SSH target so the dialog can say whether it answers at all.
      React.useEffect(() => {
        if (!open || tab !== 'ssh' || sshTarget === '') { setProbe(null); return }
        let cancelled = false
        setProbe({ phase: 'pending' })
        post('/probe', { kind: 'ssh', target: sshTarget }).then((result) => {
          if (cancelled) return
          setProbe(result.ok
            ? { phase: 'ok', text: result.platform === 'unknown' ? tRef.current('ssh.reachable') : tRef.current('ssh.platform', { platform: result.platform }) }
            : { phase: 'failed', text: result.error })
        }).catch((reason) => {
          if (!cancelled) setProbe({ phase: 'failed', text: String(reason) })
        })
        return () => { cancelled = true }
      }, [open, tab, sshTarget])

      // Escape closes the dialog even when focus is still on the surface that
      // opened it (the card's own handler only sees keys that reach the card).
      React.useEffect(() => {
        if (!open) return undefined
        const onKeyDown = (event) => {
          if (event.key !== 'Escape' || busy || working) return
          event.stopPropagation()
          onCancel()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
      }, [open, busy, working, onCancel])

      // The directory list scrolls itself. In the desktop shell a wheel event over
      // an overflowing list does not move it (verified), so the list adjusts its
      // own scrollTop; the event is swallowed only when the list actually moved,
      // which keeps the page behind it still.
      React.useEffect(() => {
        if (!open) return undefined
        const element = listRef.current
        if (element === null) return undefined
        const onWheel = (event) => {
          const before = element.scrollTop
          element.scrollTop = before + event.deltaY
          if (element.scrollTop !== before) event.preventDefault()
        }
        element.addEventListener('wheel', onWheel, { passive: false })
        return () => element.removeEventListener('wheel', onWheel)
      }, [open, tab])

      // A newly listed directory opens at its first entry.
      React.useEffect(() => {
        if (listRef.current !== null) listRef.current.scrollTop = 0
      }, [open, tab, listing === null ? '' : listing.path])

      if (!open) return null

      /** Keyboard scrolling keeps the listing usable without a wheel. */
      const onListKeyDown = (event) => {
        const element = listRef.current
        if (element === null) return
        const page = Math.max(60, element.clientHeight - 48)
        let next
        if (event.key === 'ArrowDown') next = element.scrollTop + 40
        else if (event.key === 'ArrowUp') next = element.scrollTop - 40
        else if (event.key === 'PageDown') next = element.scrollTop + page
        else if (event.key === 'PageUp') next = element.scrollTop - page
        else if (event.key === 'Home') next = 0
        else if (event.key === 'End') next = element.scrollHeight
        else return
        element.scrollTop = next
        event.preventDefault()
      }

      const kind = tab === 'local' ? 'local' : tab
      const remote = kind === 'wsl'
        ? { kind: 'wsl', distro }
        : kind === 'ssh' ? { kind: 'ssh', target: sshTarget } : { kind: 'local' }
      // Render only the listing that belongs to the tab and target on screen.
      const sourceId = sourceIdOf(remote)
      const activeListing = listing !== null && listing.sourceId === sourceId ? listing : null
      const canBrowse = activeListing !== null && activeListing.ok === true
      const entries = directories(activeListing === null ? undefined : activeListing.entries)
      const atRoot = canBrowse
        && (activeListing.parent === activeListing.path || activeListing.parent === undefined)
      const disabled = busy || working

      const openTab = (next) => {
        setTab(next)
        setError(null)
        setNotice(null)
      }

      const go = (path) => { void load({ ...remote, path }) }

      const chooseNative = async () => {
        const picked = await pickNativeDirectory()
        if (!picked.ok) { setError(picked.error); return }
        if (picked.path === null) return
        if (tab === 'local') { onPicked(picked.path); return }
        setMountPath(picked.path)
      }

      const add = async () => {
        if (!canBrowse) return
        if (tab === 'local') { onPicked(activeListing.path); return }
        setWorking(true)
        setError(null)
        setNotice(null)
        try {
          const body = tab === 'wsl'
            ? { kind: 'wsl', distro, path: activeListing.path }
            : {
                kind: 'ssh',
                target: sshTarget,
                path: activeListing.path,
                ...mountPath.trim() === '' ? {} : { localMount: mountPath.trim() },
              }
          const result = await post('/add', body)
          if (!mountedRef.current) return
          if (result.ok !== true) {
            if (result.code === 'MOUNT_REQUIRED') {
              setNotice(t('ssh.mountRequired', { path: result.remotePath ?? activeListing.path }))
              return
            }
            setError(result.error ?? t('error.addFailed'))
            return
          }
          onPicked(result.workspacePath)
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : String(reason))
        } finally {
          if (mountedRef.current) setWorking(false)
        }
      }

      const canAdd = canBrowse && !loading && stateReady
        && (tab === 'local' || (tab === 'wsl' && distro !== '') || (tab === 'ssh' && sshTarget !== ''))

      return h(React.Fragment, null,
        h('style', null, CSS),
        h('div', {
          className: 'rw-mask',
          onMouseDown: (event) => { if (event.target === event.currentTarget && !disabled) onCancel() },
        },
        h('div', {
          className: 'rw-card',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('title'),
          onKeyDown: (event) => {
            if (event.key === 'Escape') { event.stopPropagation(); if (!disabled) onCancel() }
          },
        },
        h('div', { className: 'rw-head' },
          h('div', null,
            h('h2', { className: 'rw-title' }, t('title')),
            h('div', { className: 'rw-sub' }, t('subtitle')))),
        h('div', { className: 'rw-tabs', role: 'tablist' },
          [['local', t('tab.local')], ['wsl', t('tab.wsl')], ['ssh', t('tab.ssh')]].map(([value, label]) =>
            h('button', {
              key: value,
              type: 'button',
              role: 'tab',
              'aria-selected': tab === value,
              className: 'rw-tab',
              'data-on': tab === value ? '' : undefined,
              disabled: disabled,
              onClick: () => openTab(value),
            }, label))),
        h('div', { className: 'rw-body' },
          tab === 'wsl' && host !== null && host.wsl.distros.length === 0
            ? h('p', { className: 'rw-note' }, t('wsl.none'))
            : null,
          tab === 'wsl' && host !== null && host.wsl.distros.length > 0
            ? h('label', { className: 'rw-field' },
                h('span', { className: 'rw-label' }, t('wsl.distro')),
                h('select', {
                  className: 'rw-control',
                  value: distro,
                  disabled: disabled,
                  onChange: (event) => setDistro(event.target.value),
                }, host.wsl.distros.map(name => h('option', { key: name, value: name }, name))))
            : null,
          tab === 'ssh'
            ? h('div', { className: 'rw-field' },
                h('span', { className: 'rw-label' }, t('ssh.target')),
                host !== null && host.ssh.hosts.length > 0
                  ? h('select', {
                      className: 'rw-control',
                      value: host.ssh.hosts.some(entry => entry.alias === sshTarget) ? sshTarget : '__custom',
                      disabled: disabled,
                      onChange: (event) => {
                        if (event.target.value !== '__custom') { setSshTarget(event.target.value); return }
                        setSshTarget('')
                      },
                    },
                    host.ssh.hosts.map(entry => h('option', {
                      key: entry.alias,
                      value: entry.alias,
                    }, `${entry.alias} (${entry.user === undefined ? '' : `${entry.user}@`}${entry.host})`)),
                    h('option', { value: '__custom' }, t('ssh.custom')))
                  : null,
                host !== null && host.ssh.hosts.some(entry => entry.alias === sshTarget)
                  ? null
                  : h('input', {
                      className: 'rw-control',
                      value: sshTarget,
                      disabled: disabled,
                      placeholder: t('ssh.placeholder'),
                      onChange: (event) => setSshTarget(event.target.value.trim()),
                    }),
                host !== null && !host.ssh.available
                  ? h('p', { className: 'rw-note' }, t('ssh.unavailable'))
                  : null,
                probe !== null
                  ? h('div', {
                      className: 'rw-status',
                      'data-good': probe.phase === 'ok' ? '' : undefined,
                      'data-bad': probe.phase === 'failed' ? '' : undefined,
                    }, probe.phase === 'pending' ? t('ssh.probing') : probe.text)
                  : null)
            : null,
          h('div', { className: 'rw-bar' },
            h('button', {
              type: 'button',
              className: 'rw-btn',
              disabled: disabled || !canBrowse || atRoot,
              title: t('up'),
              onClick: () => { if (canBrowse) go(activeListing.parent) },
            }, '↑'),
            h('div', { className: 'rw-path', title: activeListing?.path ?? '' }, activeListing?.path ?? '—'),
            h('button', {
              type: 'button',
              className: 'rw-btn',
              disabled: disabled,
              onClick: chooseNative,
            }, tab === 'ssh' ? t('ssh.chooseMount') : t('chooseNative'))),
          h('div', {
            className: 'rw-list',
            ref: listRef,
            tabIndex: 0,
            'aria-label': t('list.aria'),
            onKeyDown: onListKeyDown,
          },
            loading || !stateReady
              ? h('div', { className: 'rw-empty' }, t('loading'))
              : entries.length === 0
                ? h('div', { className: 'rw-empty' }, canBrowse ? t('empty') : '—')
                : entries.map(entry => h('button', {
                    key: entry.path ?? entry.name,
                    type: 'button',
                    className: 'rw-row',
                    disabled: disabled,
                    onClick: () => go(entry.path),
                  },
                  h('span', { className: 'rw-icon' }, '📁'),
                  h('span', { className: 'rw-name' }, entry.name === '' ? entry.path : entry.name)))),
          tab === 'ssh'
            ? h('label', { className: 'rw-field' },
                h('span', { className: 'rw-label' }, t('ssh.mountLabel')),
                h('input', {
                  className: 'rw-control',
                  value: mountPath,
                  disabled: disabled,
                  placeholder: t('ssh.mountPlaceholder'),
                  onChange: (event) => setMountPath(event.target.value),
                }))
            : null,
          notice !== null ? h('p', { className: 'rw-note', role: 'status' }, notice) : null,
          error !== null ? h('div', { className: 'rw-error', role: 'alert' }, error) : null),
        h('div', { className: 'rw-foot' },
          h('span', { className: 'rw-spacer' }),
          h('button', {
            type: 'button',
            className: 'rw-btn',
            disabled: disabled,
            onClick: onCancel,
          }, t('cancel')),
          h('button', {
            type: 'button',
            className: 'rw-btn',
            'data-primary': '',
            disabled: disabled || !canAdd,
            onClick: add,
          }, working || busy ? t('adding') : t('add'))))))
    }

    const DICTIONARIES = {
      zh: {
        title: '添加工作区',
        subtitle: '选择本机目录、WSL 子系统目录，或通过 SSH 连接的远程项目目录。',
        'tab.local': '本地目录',
        'tab.wsl': 'WSL 子系统',
        'tab.ssh': 'SSH 远程',
        loading: '加载中…',
        'list.aria': '目录列表',
        empty: '这里没有子目录',
        up: '上一级',
        'chooseNative': '选择本机目录…',
        'ssh.chooseMount': '选择已挂载目录…',
        add: '添加此目录',
        adding: '添加中…',
        cancel: '取消',
        'error.addFailed': '添加失败',
        'wsl.none': '没有检测到 WSL 发行版。请先在系统中安装并启动一个发行版。',
        'wsl.distro': 'WSL 发行版',
        'ssh.target': 'SSH 目标',
        'ssh.custom': '手动输入目标…',
        'ssh.placeholder': '例如 build-box 或 user@192.168.1.10:22',
        'ssh.unavailable': '没有找到 ssh.exe，无法连接远程主机。',
        'ssh.probing': '正在连接…',
        'ssh.reachable': '连接正常',
        'ssh.platform': '连接正常（{platform}）',
        'ssh.mountLabel': '本地挂载点（可选）',
        'ssh.mountPlaceholder': '例如 Z:\\ 或 \\\\server\\share',
        'ssh.mountRequired': '远程目录「{path}」可以通过 SSH 访问，但应用还看不到它的文件。请先用 sshfs-win 把它映射成盘符（或用 WSL 里的 sshfs 挂载），再把挂载点填到下面的“本地挂载点”，然后点“添加此目录”。',
      },
      en: {
        title: 'Add workspace',
        subtitle: 'Pick a local directory, a WSL distribution directory, or a project directory on an SSH host.',
        'tab.local': 'Local',
        'tab.wsl': 'WSL',
        'tab.ssh': 'SSH',
        loading: 'Loading…',
        'list.aria': 'Directory list',
        empty: 'No subdirectories here',
        up: 'Up one level',
        'chooseNative': 'Choose local folder…',
        'ssh.chooseMount': 'Choose mounted folder…',
        add: 'Add this directory',
        adding: 'Adding…',
        cancel: 'Cancel',
        'error.addFailed': 'Could not add the workspace',
        'wsl.none': 'No WSL distribution was found. Install and start one first.',
        'wsl.distro': 'WSL distribution',
        'ssh.target': 'SSH target',
        'ssh.custom': 'Enter a target…',
        'ssh.placeholder': 'for example build-box or user@192.168.1.10:22',
        'ssh.unavailable': 'ssh.exe was not found, so remote hosts cannot be reached.',
        'ssh.probing': 'Connecting…',
        'ssh.reachable': 'Connected',
        'ssh.platform': 'Connected ({platform})',
        'ssh.mountLabel': 'Local mount point (optional)',
        'ssh.mountPlaceholder': 'for example Z:\\ or \\\\server\\share',
        'ssh.mountRequired': '"{path}" is reachable over SSH, but the app cannot see its files yet. Mount it first (an sshfs-win drive, or sshfs inside WSL), put the mounted path in "Local mount point" below, then choose "Add this directory".',
      },
    }

    /** Locale namespaces are registered as one transactional effect. */
    function registerDictionaries(ctx) {
      ctx.effect(() => {
        const disposers = Object.entries(DICTIONARIES)
          .map(([locale, dictionary]) => ctx.locale.register(NS, locale, dictionary))
        return () => { for (const dispose of disposers.reverse()) dispose() }
      }, 'dsh-remote-workspaces: dictionaries')
    }

    /** Fill all three directory-flow holes with one dialog. */
    function registerFlow(ctx) {
      const register = name => ctx.slots.register({ name, locale: NS, priority: -1 }, RemoteWorkspaceFlow)
      ctx.slots.inject(HOLES[0], () => ctx.slots.inject(HOLES[1], () => ctx.slots.inject(HOLES[2], function* () {
        for (const hole of HOLES) yield register(hole)
      })))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        clientCtx = ctx
        registerDictionaries(ctx)
        registerFlow(ctx)
      },
    }
  },
})
