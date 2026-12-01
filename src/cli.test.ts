import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { cliEnv, createTerminalCli, explainCliFailure, findOrcaCli, parseTerminalHandle } from './cli'

test('encuentra la CLI junto al ejecutable de Orca', () => {
  const exe = join('C:', 'Programs', 'orca', 'Orca.exe')
  const name = process.platform === 'win32' ? 'orca.exe' : 'orca'
  const cli = join('C:', 'Programs', 'orca', 'resources', 'bin', name)
  assert.equal(findOrcaCli(exe, {}, (path) => path === cli), cli)
  assert.equal(findOrcaCli(exe, { ORCA_CLI_COMMAND: '/x/orca' }, (path) => path === '/x/orca'), '/x/orca')
  assert.equal(findOrcaCli(exe, {}, () => false), null)
})

test('explica los fallos de la CLI', () => {
  assert.equal(
    explainCliFailure('{"ok":false,"error":{"code":"invalid_argument","message":"Unknown model\\nmore"}}', '', 'x'),
    'Unknown model'
  )
  assert.equal(explainCliFailure('', 'boom\nstack', 'x'), 'boom')
  assert.equal(explainCliFailure('', '', 'x'), 'x')
})

test('en Windows la CLI recibe APPDATA aunque el worker no lo tenga', () => {
  const env = cliEnv({ PATH: 'x' }, 'win32', 'C:\Users\ana')
  assert.equal(env.PATH, 'x')
  assert.ok(env.APPDATA?.endsWith(join('AppData', 'Roaming')))
  assert.ok(env.LOCALAPPDATA?.endsWith(join('AppData', 'Local')))
  assert.equal(cliEnv({ APPDATA: 'D:\data' }, 'win32', 'C:\Users\ana').APPDATA, 'D:\data')
  assert.deepEqual(cliEnv({ PATH: 'x' }, 'darwin', '/Users/ana'), { PATH: 'x' })
})

test('abre, escribe y cierra por la CLI con los argumentos de Orca', async () => {
  const calls: string[][] = []
  const terminals = createTerminalCli(async (args) => {
    calls.push(args)
    return args[1] === 'create' ? { terminal: { handle: 'term_1' } } : { send: { accepted: true } }
  })
  assert.equal(await terminals.open('D:/P/web', 'Claude', 'claude "Hi"'), 'term_1')
  assert.equal(await terminals.send('term_1', 'Note'), true)
  await terminals.close('term_1')
  assert.deepEqual(calls, [
    ['terminal', 'create', '--worktree', 'path:D:/P/web', '--title', 'Claude', '--command', 'claude "Hi"', '--json'],
    ['terminal', 'send', '--terminal', 'term_1', '--text', 'Note', '--enter', '--json'],
    ['terminal', 'close', '--terminal', 'term_1', '--json']
  ])
  assert.throws(() => parseTerminalHandle({}), /did not say which terminal/)
})
