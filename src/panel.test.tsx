import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

const item = (path: string, action: string) => ({ repo: '/r', path, action, reason: 'merged', bytes: 3 * 1024 ** 3, deletable: path !== '/r/c' })

const LOCAL = { kind: 'local', id: '', name: '' }
const MINI = { kind: 'paired', id: 'env-1', name: 'mac mini' }
// As Orca sends it to panels for a paired machine: without the workspace id.
const CHANGED = { context: { branch: 'main', displayName: 'main', terminals: [] } }

test('removes only after a second press, and only what was shown', async () => {
  const cleaned: string[][] = []
  const state = {
    host: LOCAL, busy: null, scannedAt: 1, lastAuto: null, error: null,
    items: [item('/r/a', 'would remove'), item('/r/b', 'keep'), item('/r/c', 'keep')]
  }
  const host = mockHost({
    settings: { autoClean: false },
    requests: {
      'janitor.state': () => state as never,
      'janitor.clean': ({ paths }) => { cleaned.push(paths); return { started: true } }
    }
  })
  const view = await mount(panel, { host })
  assert.deepEqual(view.rowsOf({ label: 'worktree별 사용량' }), ['/r/a', '/r/b', '/r/c'])
  assert.ok(JSON.stringify(view.tree()).includes('9.0GB'))
  await view.press({ text: '정리' })
  assert.deepEqual(cleaned, [])
  await view.press({ text: '삭제' })
  assert.deepEqual(cleaned, [['/r/a']])
  await view.selectRows({ label: 'worktree별 사용량' }, ['/r/b'])
  await view.press({ text: '선택 삭제 1개' })
  assert.equal(cleaned.length, 1)
  await view.press({ text: '삭제' })
  assert.deepEqual(cleaned[1], ['/r/b'])
  await view.toggle({ label: '매일 자동 정리' })
  assert.equal(host.data().settings.autoClean, true)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('extracts worktree name from Windows backslash paths', async () => {
  const state = {
    host: LOCAL, busy: null, scannedAt: 1, lastAuto: null, error: null,
    items: [item('C:\\projects\\workspace\\feat-win', 'would remove')]
  }
  const host = mockHost({
    settings: { autoClean: false },
    requests: { 'janitor.state': () => state as never }
  })
  const view = await mount(panel, { host })
  const rendered = JSON.stringify(view.tree())
  assert.ok(rendered.includes('"title":"feat-win"'))
  assert.ok(rendered.includes('"name":"feat-win"'))
  await view.unmount()
})

test('follows the focused workspace, and a pending delete stays on its machine', async () => {
  const cleaned: unknown[] = []
  const scanned: unknown[] = []
  const view = (host: object, path: string, scannedAt: number | null) => ({
    host, busy: null, scannedAt, lastAuto: null, error: null,
    items: scannedAt ? [item(path, 'would remove')] : []
  })
  const states: Record<string, object> = {
    here: view(LOCAL, '/r/here', 1),
    mini: view(MINI, '/r/mini', 1),
    offline: view({ kind: 'unknown', id: '', name: '' }, '', null),
    new: view({ ...MINI, id: 'env-2', name: 'new' }, '', null)
  }
  let focused = 'here'
  const host = mockHost({
    settings: { autoClean: false },
    requests: {
      'janitor.state': () => states[focused] as never,
      'janitor.scan': ({ host: on }) => { scanned.push(on); return { started: true } },
      'janitor.clean': (input) => { cleaned.push(input); return { started: true } }
    }
  })
  const panelView = await mount(panel, { host })
  const shown = () => JSON.stringify(panelView.tree())
  assert.ok(shown().includes('/r/here'))
  focused = 'mini'
  await panelView.emit('workspace.changed', CHANGED)
  await panelView.settled()
  assert.ok(shown().includes('mac mini') && shown().includes('/r/mini') && !shown().includes('/r/here'))
  assert.ok(!shown().includes('"매일 자동 정리"'))

  await panelView.press({ text: '정리' })
  focused = 'here'
  await panelView.emit('workspace.changed', CHANGED)
  await panelView.settled()
  assert.ok(shown().includes('mac mini에서 worktree 1개'))
  await panelView.press({ text: '삭제' })
  assert.deepEqual(cleaned, [{ host: MINI, paths: ['/r/mini'] }])

  // Another machine's progress must not replace what is on screen.
  await panelView.post('janitor.changed', states.mini as never)
  assert.ok(shown().includes('/r/here'))
  assert.deepEqual(scanned, [])

  focused = 'offline'
  await panelView.emit('workspace.changed', CHANGED)
  await panelView.settled()
  assert.ok(shown().includes('어느 PC인지 알 수 없습니다') && !shown().includes('"검사"'))
  assert.deepEqual(scanned, [])
  focused = 'new'
  await panelView.emit('workspace.changed', CHANGED)
  await panelView.settled()
  assert.equal(scanned.length, 1)
  assert.deepEqual(panelView.errors, [])
  assert.deepEqual(panelView.refusals, [])
  await panelView.unmount()
})
