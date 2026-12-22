import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

// A stand-in CLI that records its arguments and never touches a worktree.
const dir = mkdtempSync(join(tmpdir(), 'janitor-'))
const log = join(dir, 'log')
process.env.JANITOR_CLI = join(dir, 'cli.py')
writeFileSync(process.env.JANITOR_CLI, `import sys, json
open(${JSON.stringify(log)}, "a").write(json.dumps(sys.argv[1:]) + "\\n")
print(json.dumps({"items": [{"repo": "/r", "path": "/r/a", "reason": "merged", "bytes": 2147483648, "deletable": True,
  "action": "removed" if "--apply" in sys.argv else "would remove"}]}))
`)
const calls = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[])

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 25))
  assert.ok(done(), 'timed out')
}

async function worker(settings: Record<string, boolean | number>, workspaces: unknown[] = []) {
  writeFileSync(log, '')
  const host = mockHost({
    settings: { autoClean: false, autoDeps: true, mergedDays: 1, idleDays: 30, ...settings },
    results: { 'workspace.list': { workspaces, truncated: false } }
  })
  return mountWorker(main, { host })
}
const idle = (w: Awaited<ReturnType<typeof worker>>) => () =>
  (w.posts.at(-1)?.payload as { busy: unknown } | undefined)?.busy === null

test('scan never applies, clean passes only the confirmed paths', async () => {
  const w = await worker({ mergedDays: 2 })
  await w.request('janitor.scan')
  await until(idle(w))
  assert.deepEqual(calls(), [['clean', '--json', '--merged-days', '2', '--idle-days', '30']])
  assert.deepEqual(await w.request('janitor.clean', { paths: [] }), { started: false })
  await w.request('janitor.clean', { paths: ['/r/a'] })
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
