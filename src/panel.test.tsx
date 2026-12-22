import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

const item = (path: string, action: string) => ({ repo: '/r', path, action, reason: 'merged' })

test('removes only after a second press, and only what was shown', async () => {
  const cleaned: string[][] = []
  const state = {
    busy: null, scannedAt: 1, lastAuto: null, error: null,
    items: [item('/r/a', 'would remove'), item('/r/b', 'keep')]
  }
  const host = mockHost({
    settings: { autoClean: false },
    requests: {
      'janitor.state': () => state as never,
      'janitor.clean': ({ paths }) => { cleaned.push(paths); return { started: true } }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: '정리' })
  assert.deepEqual(cleaned, [])
  await view.press({ text: '삭제' })
  assert.deepEqual(cleaned, [['/r/a']])
  await view.toggle({ label: '매일 자동 정리' })
  assert.equal(host.data().settings.autoClean, true)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
