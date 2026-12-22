import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

const item = (path: string, action: string) => ({ repo: '/r', path, action, reason: 'merged', bytes: 3 * 1024 ** 3, deletable: path !== '/r/c' })

test('removes only after a second press, and only what was shown', async () => {
  const cleaned: string[][] = []
  const state = {
    busy: null, scannedAt: 1, lastAuto: null, error: null,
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
    busy: null, scannedAt: 1, lastAuto: null, error: null,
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
