// Runs the orca-janitor CLI at the plugin root. The status bar item keeps this worker alive while
// the plugin is enabled, so the daily run needs no launchd or cron entry.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import { formatBytes, LOCAL, totalBytes, type Host, type Item, type State } from './protocol'

const DAY = 86_400_000
const TICK = 10 * 60_000
const IS_WIN = process.platform === 'win32'

let timer: ReturnType<typeof setInterval> | undefined
let pythonCommand: Promise<{ cmd: string; prefix: string[] }> | undefined

function buildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  let pathKey = 'PATH'
  const pathParts: string[] = []
  for (const [key, value] of Object.entries(process.env)) {
    if (key === 'ELECTRON_RUN_AS_NODE' || value === undefined) continue
    if (IS_WIN ? key.toUpperCase() === 'PATH' : key === 'PATH') {
      pathKey = key
      pathParts.push(value)
    } else {
      env[key] = value
    }
  }
  // Apps started from the Dock get a minimal PATH.
  const winOrcaBin = join(dirname(process.execPath), 'resources', 'bin')
  const extras = IS_WIN
    ? [existsSync(join(winOrcaBin, 'orca.exe')) ? winOrcaBin : '', join(homedir(), '.local', 'bin')]
    : ['/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local', 'bin'), '/usr/bin', '/bin']
  env[pathKey] = [...pathParts, ...extras].filter(Boolean).join(delimiter)
  if (IS_WIN) {
    env.PYTHONUTF8 = '1'
    env.PYTHONIOENCODING = 'utf-8'
  }
  return env
}

function getPathValue(env: NodeJS.ProcessEnv): string {
  for (const [key, value] of Object.entries(env)) {
    if (value && (IS_WIN ? key.toUpperCase() === 'PATH' : key === 'PATH')) return value
  }
  return ''
}

function probePython(
  candidate: { cmd: string; prefix: string[] },
  env: NodeJS.ProcessEnv
): Promise<boolean> {
  return new Promise((resolveProbe) => {
    execFile(
      candidate.cmd,
      [...candidate.prefix, '-c', 'import sys; print(sys.version_info[0])'],
      { env, timeout: 5000, windowsHide: true },
      (error, stdout) => resolveProbe(!error && stdout.trim() === '3')
    )
  })
}

async function resolvePython(env: NodeJS.ProcessEnv): Promise<{ cmd: string; prefix: string[] }> {
  if (!IS_WIN) return { cmd: 'python3', prefix: [] }
  const seen = new Set<string>()
  const candidates: Array<{ cmd: string; prefix: string[] }> = []
  const add = (cmd: string, prefix: string[] = []) => {
    const key = `${cmd.toLowerCase()}\0${prefix.join('\0')}`
    if (seen.has(key)) return
    seen.add(key)
    candidates.push({ cmd, prefix })
  }
  // Prefer real executables on PATH over the Microsoft Store WindowsApps stub.
  const dirs = getPathValue(env).split(delimiter).map((d) => d.trim().replace(/^"|"$/g, '')).filter(Boolean)
  for (const dir of dirs) {
    if (dir.toLowerCase().replace(/\//g, '\\').replace(/\\+$/, '').endsWith('\\microsoft\\windowsapps')) continue
    for (const exe of ['python3.exe', 'python.exe']) {
      const full = join(dir, exe)
      if (existsSync(full)) add(full)
    }
  }
  add('python')
  add('py', ['-3'])
  add('python3')
  for (const candidate of candidates) {
    if (await probePython(candidate, env)) return candidate
  }
  throw new Error('Python 3을 찾을 수 없습니다 (python, py -3, python3 실행 실패).')
}

async function runCli(args: string[], timeout: number): Promise<string> {
  const script = process.env.JANITOR_CLI ?? fileURLToPath(new URL('../orca-janitor', import.meta.url))
  const env = buildEnv()
  pythonCommand ??= resolvePython(env).catch((error) => {
    pythonCommand = undefined
    throw error
  })
  const { cmd, prefix } = await pythonCommand
  return new Promise((resolveRun, reject) => {
    execFile(
      cmd, [...prefix, script, ...args],
      { env, cwd: homedir(), timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) =>
        error ? reject(new Error(stderr.trim().slice(-2000) || error.message)) : resolveRun(stdout)
    )
  })
}

const samePath = (a: string, b: string): boolean =>
  IS_WIN ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : a === b

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const saved = (await orca.storage.get('state')) as State | null
  const fresh = (host: Host): State =>
    ({ host, busy: null, items: [], scannedAt: null, lastAuto: null, error: null })
  /** This machine: what the status bar and the daily run are about. */
  const state: State = { ...fresh(LOCAL), ...saved, host: LOCAL, busy: null }
  /** Last results of paired machines, by environment id. */
  const paired = new Map<string, State>()
  for (const old of ((await orca.storage.get('paired')) as State[] | null) ?? []) {
    paired.set(old.host.id, { ...old, busy: null })
  }
  const hosts = new Map<string, Host>()
  /** Unknown may only mean the machine is offline right now, so ask again after a while. */
  const unknownSince = new Map<string, number>()

  /** Asked here because Orca leaves the id of a paired machine's workspace out of what panels get. */
  async function focusedHost(): Promise<Host> {
    const context = await orca.host.call('workspace.readContext')
    if (!context) return LOCAL
    const unknown: Host = { kind: 'unknown', id: '', name: '' }
    const { workspaceId } = context
    if (!workspaceId) return unknown
    const known = hosts.get(workspaceId)
    if (known) return known
    if (Date.now() - (unknownSince.get(workspaceId) ?? 0) < 60_000) return unknown
    const { workspaces } = await orca.host.call('workspace.list')
    const row = workspaces.find((w) => w.id === workspaceId)
    const host: Host = row
      ? { ...LOCAL, kind: (row.hostId ?? 'local') === 'local' ? 'local' : 'unsupported' }
      : JSON.parse(await runCli(['host', workspaceId], 60_000))
    if (host.kind === 'unknown') {
      unknownSince.set(workspaceId, Date.now())
      orca.log(`no machine for workspace ${workspaceId}`)
    } else hosts.set(workspaceId, host)
    return host
  }

  /** Null when nothing can run there. */
  function stateOf(host: Host): State | null {
    if (host.kind === 'local') return state
    if (host.kind !== 'paired' || !host.id) return null
    let found = paired.get(host.id)
    if (!found) paired.set(host.id, found = fresh(host))
    return found
  }

  async function publish(changed: State): Promise<void> {
    orca.panels.post('janitor.changed', changed)
    if (changed !== state) {
      await orca.storage.set('paired', [...paired.values()])
      return
    }
    const targets = state.items.filter((item) => item.action === 'would remove')
    const count = targets.length
    const used = totalBytes(state.items.filter((item) => item.action !== 'removed'))
    await orca.host.call('statusBar.update', {
      id: 'status',
      text: state.busy ? 'Janitor…' : count ? `Janitor ${count} · ${formatBytes(totalBytes(targets))}` : 'Janitor',
      tone: state.error ? 'danger' : count ? 'warning' : 'neutral',
      tooltip: (state.error ?? (state.scannedAt
        ? `${count ? `정리할 worktree ${count}개` : '정리할 worktree 없음'} · 전체 ${formatBytes(used)}`
        : '아직 검사하지 않음')).slice(0, 256)
    }).catch((error: Error) => orca.log(`status bar: ${error.message}`))
    await orca.storage.set('state', state)
  }

  /** One run at a time per machine. `only` limits removal to the paths the person confirmed. */
  async function run(on: State, kind: 'scan' | 'clean', only?: string[]): Promise<Item[]> {
    if (on.busy) return []
    on.busy = kind
    try {
      await publish(on)
      const settings = await orca.settings.get()
      const args = [
        'clean', '--json',
        '--merged-days', String(settings.mergedDays ?? 1),
        '--idle-days', String(settings.idleDays ?? 30)
      ]
      if (on.host.kind === 'paired') args.push('--on', on.host.id)
      if (kind === 'clean') args.push('--apply')
      for (const path of only ?? []) args.push('--only', path)
      const { items } = JSON.parse(await runCli(args, 60 * 60_000)) as { items: Item[] }
      Object.assign(on, { items, scannedAt: Date.now(), error: null })
      for (const item of items) {
        if (item.action === 'removed' || item.action === 'failed') {
          orca.log(`${item.action} ${item.path} (${item.reason})`)
        }
      }
      return items
    } catch (error) {
      on.error = (error as Error).message
      orca.log(on.error)
      return []
    } finally {
      on.busy = null
      await publish(on)
    }
  }

  async function daily(): Promise<void> {
    if (state.busy || (await orca.settings.get('autoClean')) !== true) return
    if (state.lastAuto && Date.now() - state.lastAuto < DAY) return
    state.lastAuto = Date.now()
    const removed = (await run(state, 'clean')).filter((item) => item.action === 'removed')
    if (removed.length) {
      await orca.host.call('notifications.show', {
        title: 'Worktree Janitor', body: `안 쓰는 worktree ${removed.length}개(${formatBytes(totalBytes(removed))})를 정리했습니다.`
      })
    }
  }
  const tick = () => void daily().catch((error: Error) => orca.log(error.message))

  const start = (host: Host, kind: 'scan' | 'clean', only?: string[]) => {
    const on = stateOf(host)
    if (!on || on.busy) return { started: false }
    void run(on, kind, only).catch((error: Error) => orca.log(error.message))
    return { started: true }
  }
  orca.panels.handle('janitor.state', async () => {
    const host = await focusedHost().catch((error: Error): Host => {
      orca.log(error.message)
      return { kind: 'unknown', id: '', name: '' }
    })
    return stateOf(host) ?? fresh(host)
  })
  orca.panels.handle('janitor.scan', ({ host }) => start(host, 'scan'))
  // An empty list must never mean "everything".
  orca.panels.handle('janitor.clean', ({ host, paths }) =>
    paths.length ? start(host, 'clean', paths) : { started: false })
  orca.commands.register('scan', async () => {
    if (state.busy) return '이미 실행 중입니다.'
    const items = await run(state, 'scan')
    return state.error ?? `정리할 worktree ${items.filter((i) => i.action === 'would remove').length}개`
  })

  orca.events.on('workspace.created', async ({ kind, path }) => {
    if (kind !== 'worktree' || (await orca.settings.get('autoDeps')) === false) return
    const { workspaces } = await orca.host.call('workspace.list')
    const workspace = workspaces.find((w) => samePath(w.path, path))
    if (!workspace || (workspace.hostId ?? 'local') !== 'local') return
    // Not awaited: an install can outlast the event.
    void runCli(['deps', '--unless-setup', path], 30 * 60_000).then(
      (output) => orca.log(output.trim().slice(-2000)),
      (error: Error) => orca.log(`deps ${path}: ${error.message}`))
  })

  orca.settings.onDidChange(({ key }) => {
    if (key === 'autoClean') tick()
  })
  timer = setInterval(tick, TICK)
  tick()
}

export function deactivate(): void {
  clearInterval(timer)
}
