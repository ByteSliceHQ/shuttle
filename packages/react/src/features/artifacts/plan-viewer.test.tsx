import { describe, expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { artifactTypeFor, defaultArtifactTypes, launchableArtifactTypes } from './artifact-types'
import { PlanList, planStanding } from './plan-viewer'

const items = [
  { id: 'frame', title: 'Page frame', status: 'completed' },
  { id: 'list', title: 'Trip list', status: 'in_progress', detail: 'Two of three rows' },
  { id: 'map', title: 'Map', status: 'cancelled' },
  { id: 'form', title: 'Booking form', status: 'pending' },
] as const

describe('the plan artifact', () => {
  test('counts what is done of what was not dropped', () => {
    expect(planStanding(items)).toEqual({ done: 1, total: 3 })
    expect(planStanding([])).toEqual({ done: 0, total: 0 })
  })

  test('lists every step with where it stands', () => {
    const drawn = renderToStaticMarkup(<PlanList items={items} />)

    expect(drawn).toContain('1 of 3 done')
    expect(drawn).toContain('Two of three rows')

    for (const label of ['Done', 'In progress', 'Dropped', 'To do']) {
      expect(drawn).toContain(`aria-label="${label}"`)
    }
  })

  test('says so when there is no plan', () => {
    expect(renderToStaticMarkup(<PlanList items={[]} />)).toContain('No plan yet')
  })

  test('is one of Shuttle’s own, and can be opened by hand', () => {
    expect(artifactTypeFor(defaultArtifactTypes, 'plan')?.label).toBe('Plan')
    expect(launchableArtifactTypes(defaultArtifactTypes).map((type) => type.kind)).toContain('plan')
  })
})
