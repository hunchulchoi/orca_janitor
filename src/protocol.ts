// The panel <-> worker contract.
export type Item = {
  repo: string
  path: string
  action: 'main' | 'keep' | 'would remove' | 'removed' | 'failed'
  reason: string
  /** Size on disk when checked; null when it could not be read. */
  bytes: number | null
  /** Passes the safety checks, so the person may remove it whatever its age. */
  deletable: boolean
}
export type State = {
  busy: 'scan' | 'clean' | null
  items: Item[]
  scannedAt: number | null
  /** Last start of the daily run, kept across restarts. */
  lastAuto: number | null
  error: string | null
}

export const totalBytes = (items: readonly Item[]): number =>
  items.reduce((sum, item) => sum + (item.bytes ?? 0), 0)

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return '?'
  const mb = bytes / 1024 ** 2
  return mb < 1000 ? `${Math.round(mb)}MB` : `${(mb / 1024).toFixed(1)}GB`
}

declare module 'orca' {
  interface PluginRequests {
    'janitor.state': { output: State }
    /** Both answer at once; the result arrives as `janitor.changed`. */
    'janitor.scan': { output: { started: boolean } }
    'janitor.clean': { input: { paths: string[] }; output: { started: boolean } }
  }
  interface PluginPanelEvents {
    'janitor.changed': State
  }
}
