import { assert, test } from 'orca/testing'
import { openRequests } from './requests'

test('de Requests sale lo abierto del proyecto, primero lo que espera por ti', async () => {
  const files: Record<string, string> = {
    'requests.json': JSON.stringify({
      version: 2,
      threads: [
        { id: 't1', topic: 'Pricing', project: 'Web' },
        { id: 't2', topic: 'Other', project: 'api' }
      ],
      items: [
        { id: 'a', thread: 't1', title: 'Queued thing', status: 'queue' },
        { id: 'b', thread: 't1', title: 'Done thing', status: 'done' },
        { id: 'c', thread: 't1', title: 'Needs you', status: 'need' },
        { id: 'd', thread: 't2', title: 'Other project', status: 'need' },
        { id: 'e', thread: 't1', title: 'Working', status: 'run' }
      ]
    })
  }
  const read = async (file: string) => files[file] ?? null
  assert.deepEqual(await openRequests(read, 'requests.json', 'web'), [
    { id: 'c', title: 'Needs you', status: 'need' },
    { id: 'e', title: 'Working', status: 'run' },
    { id: 'a', title: 'Queued thing', status: 'queue' }
  ])
  assert.deepEqual(await openRequests(read, 'missing.json', 'web'), [])
  files['broken.json'] = '{oops'
  assert.deepEqual(await openRequests(read, 'broken.json', 'web'), [])
})
