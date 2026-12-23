import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { LOCAL, type State } from './protocol'
import * as main from './worker'

// A stand-in CLI that records its arguments and never touches a worktree.
const dir = mkdtempSync(join(tmpdir(), 'janitor-'))
const log = join(dir, 'log')
process.env.JANITOR_CLI = join(dir, 'cli.py')
writeFileSync(process.env.JANITOR_CLI, `import sys, json
open(${JSON.stringify(log)}, "a").write(json.dumps(sys.argv[1:]) + "\\n")
if sys.argv[1] == "host":
    known = sys.argv[2].startswith("mini-repo::")
    print(json.dumps({"kind": "paired" if known else "unknown", "id": "env-1" if known else "", "name": "mini" if known else ""}))
    sys.exit()
print(json.dumps({"items": [{"repo": "/r", "path": "/r/a", "reason": "merged", "bytes": 2147483648, "deletable": True,
  "action": "removed" if "--apply" in sys.argv else "would remove"}]}))
`)
const calls = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[])

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 25))
  assert.ok(done(), 'timed out')
}

async function worker(settings: Record<string, boolean | number>, workspaces: unknown[] = [], focus: () => string | null = () => null) {
  writeFileSync(log, '')
  const host = mockHost({
    settings: { autoClean: false, autoDeps: true, mergedDays: 1, idleDays: 30, ...settings },
    results: {
      'workspace.list': { workspaces, truncated: false },
      'workspace.readContext': () => {
        const workspaceId = focus()
        return workspaceId === null ? null
          : { ...(workspaceId && { workspaceId }), branch: 'main', displayName: 'main', terminals: [] }
      }
    } as never
  })
  return mountWorker(main, { host })
}
const idle = (w: Awaited<ReturnType<typeof worker>>) => () =>
  (w.posts.at(-1)?.payload as { busy: unknown } | undefined)?.busy === null

test('scan never applies, clean passes only the confirmed paths', async () => {
  const w = await worker({ mergedDays: 2 })
  await w.request('janitor.scan', { host: LOCAL })
  await until(idle(w))
  assert.deepEqual(calls(), [['clean', '--json', '--merged-days', '2', '--idle-days', '30']])
  assert.deepEqual(await w.request('janitor.clean', { host: LOCAL, paths: [] }), { started: false })
  await w.request('janitor.clean', { host: LOCAL, paths: ['/r/a'] })
  await until(() => calls().length === 2 && idle(w)())
  assert.deepEqual(calls()[1].slice(-3), ['--apply', '--only', '/r/a'])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('the daily run needs autoClean and happens once', async () => {
  const off = await worker({})
  await new Promise((r) => setTimeout(r, 200))
  assert.deepEqual(calls(), [])
  await off.deactivate()
  const on = await worker({ autoClean: true })
  await until(() => calls().length === 1 && idle(on)())
  assert.ok(calls()[0].includes('--apply'))
  const stored = on.host.data().storage as { state: { lastAuto: number } }
  assert.ok(stored.state.lastAuto > 0)
  await on.deactivate()
})

test('installs dependencies only in new local worktrees', async () => {
  const row = (path: string, hostId: string) =>
    ({ id: path, kind: 'worktree', name: 'x', path, branch: 'x', hostId })
  const created = (path: string) => ({ workspaceId: path, kind: 'worktree' as const, path, branch: 'x' })
  const w = await worker({}, [row('/local', 'local'), row('/remote', 'ssh:box')])
  await w.emit('workspace.created', created('/remote'))
  await w.emit('workspace.created', created('/local'))
  await until(() => calls().length === 1)
  assert.deepEqual(calls(), [['deps', '--unless-setup', '/local']])
  await w.deactivate()
})

test('resolves the machine by workspace and keeps each one apart', async () => {
  let focused: string | null = null
  const row = { id: 'ssh-ws', kind: 'worktree', name: 'x', path: '/x', branch: 'x', hostId: 'ssh:box' }
  const w = await worker({}, [{ ...row, id: 'here', hostId: 'local' }, row], () => focused)
  const state = async (workspaceId: string | null) => {
    focused = workspaceId
    return (await w.request('janitor.state')) as State
  }
  assert.equal((await state('')).host.kind, 'unknown')
  assert.equal((await state(null)).host.kind, 'local')
  assert.equal((await state('here')).host.kind, 'local')
  assert.equal((await state('ssh-ws')).host.kind, 'unsupported')
  assert.equal((await state('gone::/r/a')).host.kind, 'unknown')
  assert.equal((await state('gone::/r/a')).host.kind, 'unknown') // not asked again at once
  assert.deepEqual(calls().map((c) => c[0]), ['host'])
  const mini = await state('mini-repo::/r/a')
  assert.deepEqual(mini.host, { kind: 'paired', id: 'env-1', name: 'mini' })

  for (const kind of ['unsupported', 'unknown'] as const) {
    assert.deepEqual(await w.request('janitor.clean', { host: { kind, id: '', name: '' }, paths: ['/r/a'] }), { started: false })
  }
  await w.request('janitor.clean', { host: mini.host, paths: ['/r/a'] })
  await until(() => calls().length === 3 && idle(w)())
  assert.deepEqual(calls()[2].slice(-5), ['--on', 'env-1', '--apply', '--only', '/r/a'])
  assert.equal((await state('mini-repo::/r/a')).items.length, 1)
  assert.equal((await state('here')).items.length, 0)
  await w.deactivate()
})
