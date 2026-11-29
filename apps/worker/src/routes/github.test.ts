import { describe, expect, test } from 'bun:test'

import { fakeEnv } from '../testing/fake-env'
import { finishSetup, startInstall } from './github'

const ORG_ID = 'org1'

const app = {
  GITHUB_APP_SLUG: 'shuttle-test',
  GITHUB_STATE_SECRET: 'state-secret',
  SHUTTLE_WEB_URL: 'https://shuttle.example.com',
}

const oauth = { ...app, GITHUB_CLIENT_ID: 'client-id', GITHUB_CLIENT_SECRET: 'client-secret' }

function location(response: Response): URL {
  expect(response.status).toBe(302)

  return new URL(response.headers.get('location') ?? '')
}

describe('connecting github', () => {
  test('installing goes to the account picker, where any account can be chosen', async () => {
    for (const env of [fakeEnv(oauth), fakeEnv(app)]) {
      const target = location(await startInstall(env, ORG_ID))

      expect(target.origin + target.pathname).toBe(
        'https://github.com/apps/shuttle-test/installations/select_target',
      )

      expect(target.searchParams.get('state')).toStartWith(`install:${ORG_ID}:`)
    }
  })

  test('without an App slug there is nowhere to send the person', async () => {
    const response = await startInstall(fakeEnv({ ...oauth, GITHUB_APP_SLUG: undefined }), ORG_ID)

    expect(response.status).toBe(503)
  })

  test('coming back from an install identifies the person before connecting it', async () => {
    const env = fakeEnv(oauth)
    const state = location(await startInstall(env, ORG_ID)).searchParams.get('state') ?? ''

    const setup = new URL('https://worker.example.com/github/setup?installation_id=7')

    setup.searchParams.set('state', state)

    const target = location(await finishSetup(setup, env))

    expect(target.origin + target.pathname).toBe('https://github.com/login/oauth/authorize')
  })

  test('a change to an installation, which carries no state, connects nothing', async () => {
    const setup = new URL(
      'https://worker.example.com/github/setup?installation_id=7&setup_action=update',
    )

    const target = location(await finishSetup(setup, fakeEnv(oauth)))

    expect(target.toString()).toBe('https://shuttle.example.com/settings/github')
  })

  test('an install that only asked the owners connects nothing', async () => {
    const setup = new URL('https://worker.example.com/github/setup?setup_action=request')
    const target = location(await finishSetup(setup, fakeEnv(oauth)))

    expect(target.toString()).toBe('https://shuttle.example.com/settings/github?github=requested')
  })
})
