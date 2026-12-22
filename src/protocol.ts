// The panel <-> worker contract.
export type Item = {
  repo: string
  path: string
  action: 'keep' | 'would remove' | 'removed' | 'failed'
  reason: string
}
export type State = {
  busy: 'scan' | 'clean' | null
  items: Item[]
  scannedAt: number | null
  /** Last start of the daily run, kept across restarts. */
  lastAuto: number | null
  error: string | null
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
