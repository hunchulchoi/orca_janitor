// Runs the orca-janitor CLI at the plugin root. The status bar item keeps this worker alive while
// the plugin is enabled, so the daily run needs no launchd or cron entry.
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import { formatBytes, totalBytes, type Item, type State } from './protocol'

const DAY = 86_400_000
const TICK = 10 * 60_000

let timer: ReturnType<typeof setInterval> | undefined

function runCli(args: string[], timeout: number): Promise<string> {
  const script = process.env.JANITOR_CLI ?? fileURLToPath(new URL('../orca-janitor', import.meta.url))
  // Apps started from the Dock get a minimal PATH.
  const path = [
    process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', `${homedir()}/.local/bin`, '/usr/bin', '/bin'
  ].filter(Boolean).join(':')
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env
  return new Promise((resolve, reject) => {
    execFile(
      'python3', [script, ...args],
      { env: { ...env, PATH: path }, timeout, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) =>
        error ? reject(new Error(stderr.trim().slice(-2000) || error.message)) : resolve(stdout)
    )
  })
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const saved = (await orca.storage.get('state')) as State | null
  const state: State = saved
    ? { ...saved, busy: null }
    : { busy: null, items: [], scannedAt: null, lastAuto: null, error: null }

  async function publish(): Promise<void> {
    orca.panels.post('janitor.changed', state)
    const targets = state.items.filter((item) => item.action === 'would remove')
    const count = targets.length
    const used = totalBytes(state.items.filter((item) => item.action !== 'removed'))
    await orca.host.call('statusBar.update', {
      id: 'status',
      text: state.busy ? 'Janitor…' : count ? `Janitor ${count} · ${formatBytes(totalBytes(targets))}` : 'Janitor',
      tone: state.error ? 'danger' : count ? 'warning' : 'neutral',
      tooltip: state.error ?? (state.scannedAt
        ? `${count ? `정리할 worktree ${count}개` : '정리할 worktree 없음'} · 전체 ${formatBytes(used)}`
        : '아직 검사하지 않음')
    }).catch((error: Error) => orca.log(`status bar: ${error.message}`))
    await orca.storage.set('state', state)
  }

  /** One run at a time. `only` limits removal to the paths the person confirmed. */
  async function run(kind: 'scan' | 'clean', only?: string[]): Promise<Item[]> {
    if (state.busy) return []
    state.busy = kind
    try {
      await publish()
      const settings = await orca.settings.get()
      const args = [
        'clean', '--json',
        '--merged-days', String(settings.mergedDays ?? 1),
        '--idle-days', String(settings.idleDays ?? 30)
      ]
      if (kind === 'clean') args.push('--apply')
      for (const path of only ?? []) args.push('--only', path)
      const { items } = JSON.parse(await runCli(args, 60 * 60_000)) as { items: Item[] }
      Object.assign(state, { items, scannedAt: Date.now(), error: null })
      for (const item of items) {
        if (item.action === 'removed' || item.action === 'failed') {
          orca.log(`${item.action} ${item.path} (${item.reason})`)
        }
      }
      return items
    } catch (error) {
      state.error = (error as Error).message
      orca.log(state.error)
      return []
    } finally {
      state.busy = null
      await publish()
    }
  }

  async function daily(): Promise<void> {
    if (state.busy || (await orca.settings.get('autoClean')) !== true) return
    if (state.lastAuto && Date.now() - state.lastAuto < DAY) return
    state.lastAuto = Date.now()
    const removed = (await run('clean')).filter((item) => item.action === 'removed')
    if (removed.length) {
      await orca.host.call('notifications.show', {
        title: 'Worktree Janitor', body: `안 쓰는 worktree ${removed.length}개(${formatBytes(totalBytes(removed))})를 정리했습니다.`
      })
    }
  }
  const tick = () => void daily().catch((error: Error) => orca.log(error.message))

  const start = (kind: 'scan' | 'clean', only?: string[]) => {
    if (state.busy) return { started: false }
    void run(kind, only).catch((error: Error) => orca.log(error.message))
    return { started: true }
  }
  orca.panels.handle('janitor.state', () => state)
  orca.panels.handle('janitor.scan', () => start('scan'))
  // An empty list must never mean "everything".
  orca.panels.handle('janitor.clean', ({ paths }) =>
    paths.length ? start('clean', paths) : { started: false })
  orca.commands.register('scan', async () => {
    if (state.busy) return '이미 실행 중입니다.'
    const items = await run('scan')
    return state.error ?? `정리할 worktree ${items.filter((i) => i.action === 'would remove').length}개`
  })

  orca.events.on('workspace.created', async ({ kind, path }) => {
    if (kind !== 'worktree' || (await orca.settings.get('autoDeps')) === false) return
    const { workspaces } = await orca.host.call('workspace.list')
    const workspace = workspaces.find((w) => w.path === path)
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
