/** One line per tool call, keyed by its tool_use_id. */
export type WhoLocksNotes = Record<string, string>

declare module 'claude-code' {
  interface PluginState {
    'who-locks': { notes: Shaped<WhoLocksNotes> }
  }
}
