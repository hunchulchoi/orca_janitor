import { defineCheck } from 'orca/testing'

const item = (path: string, action: string, reason: string) => ({ repo: '/r', path, action, reason, bytes: 5 * 1024 ** 3, deletable: reason !== 'uncommitted changes' })
// `lastAuto` and `autoClean: false` keep check from running the real CLI.
const host = { kind: 'local', id: '', name: '' }
const base = { host, busy: null, scannedAt: 1, lastAuto: 1, error: null, items: [] as unknown[] }
const settings = { autoClean: false }

export default defineCheck({
  empty: { settings, storage: { state: base as never } },
  error: { settings, storage: { state: { ...base, error: 'boom' } as never } },
  mixed: {
    settings,
    storage: {
      state: {
        ...base,
        items: [
          item('/r/a', 'would remove', 'merged, idle 2.0d'), item('/r/b', 'keep', 'uncommitted changes'),
          item('/r/c', 'removed', 'idle 40d'), item('/r/d', 'failed', 'busy')
        ]
      } as never
    }
  }
})
