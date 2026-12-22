import { describe, expect, test } from 'bun:test'

import { idleWaitRefusal } from './idle-wait'

describe('a command that only waits', () => {
  test.each([
    'sleep 90; echo waited',
    'sleep 180',
    'sleep 2m && echo "still waiting"',
    'echo waiting\nsleep 11\n',
    'sleep 6; sleep 6',
    'sleep 5 6',
  ])('is refused, and says to end the turn: %s', (command) => {
    expect(idleWaitRefusal(command)).toContain('end your turn')
  })

  test.each([
    'sleep 3',
    'sleep 10; echo ready',
    'sleep 60; curl -sf localhost:3000/healthz',
    'sleep 30 && tail -5 build.log',
    'until curl -sf localhost:3000; do sleep 1; done',
    'sleep 60; echo $(cat build.log)',
    'sleep 60 &',
    'sleep 60; echo done > marker',
    'bun test',
    'echo hello',
    '',
  ])('is run when it is short or looks at something: %s', (command) => {
    expect(idleWaitRefusal(command)).toBeNull()
  })
})
