import { expect, test } from 'claude-code/testing'

// What the Restart Manager query prints when Excel has the file open.
const EXCEL = JSON.stringify([{ path: 'D:\\demo\\build.log', pid: 4120, service: '', name: 'EXCEL.EXE', title: 'build.log - Excel' }])
const RAN_QUERY = { exitCode: 0, stdout: EXCEL, stderr: '', isStdoutTruncated: false, isStderrTruncated: false }

// Words that mean "file in use" turn up in plenty of output that is no error:
// a grep, a log, the source of this mod.
test('a call that succeeds is left alone, whatever it prints', async ($, on) => {
  on('session.info', () => ({ value: { transcriptPath: '', platform: 'windows' } }))
  on('session.cwd', () => ({ value: 'D:\\demo' }))
  on('process.run', () => ({ value: RAN_QUERY }))
  const out = "notes.txt:3: the log said 'build.log' was being used by another process"
  on('tool.call', () => ({ result: { stdout: out, stderr: '', interrupted: false }, text: out }))

  const ran = await $.tool.call({ tool: 'Bash', command: 'grep -n busy notes.txt' })
  expect(ran.context ?? []).toEqual([])
})

test('a failed delete of a file in use names the process holding it', async ($, on) => {
  on('session.info', () => ({ value: { transcriptPath: '', platform: 'windows' } }))
  on('session.cwd', () => ({ value: 'D:\\demo' }))
  on('process.run', () => ({ value: RAN_QUERY }))
  const out = "rm: cannot remove 'build.log': Device or resource busy"
  on('tool.call', () => ({ result: out, isError: true, text: out }))

  const ran = await $.tool.call({ tool: 'Bash', command: 'rm build.log' })
  const note = (ran.context ?? []).join('\n')
  expect([/held open by EXCEL\.EXE \(PID 4120/.test(note), /Ask the user to close EXCEL\.EXE/.test(note)]).toEqual([true, true])
})
