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
/** Which machine a workspace is on. Paired ones run their own copy of the janitor. */
export type Host = {
  kind: 'local' | 'paired' | 'unsupported' | 'unknown'
  /** The paired environment's id; empty otherwise. */
  id: string
  name: string
}
export const LOCAL: Host = { kind: 'local', id: '', name: '' }
export type State = {
  host: Host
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
    /** The state of the machine the focused workspace is on. */
    'janitor.state': { output: State }
    /** Both answer at once; the result arrives as `janitor.changed`. */
    'janitor.scan': { input: { host: Host }; output: { started: boolean } }
    'janitor.clean': { input: { host: Host; paths: string[] }; output: { started: boolean } }
  }
  interface PluginPanelEvents {
    'janitor.changed': State
  }
}
