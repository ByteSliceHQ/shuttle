import { createFileRoute, redirect } from '@tanstack/react-router'

/** Settings has no page of its own, so its address leads to the person's own: their profile. */
export const Route = createFileRoute('/_app/settings/')({
  beforeLoad: () => {
    redirect({ to: '/settings/profile', replace: true, throw: true })
  },
})
