import { createFileRoute, redirect } from '@tanstack/react-router'

/** Settings has no page of its own yet, so its address leads to the first page under it. */
export const Route = createFileRoute('/_app/settings/')({
  beforeLoad: () => {
    redirect({ to: '/settings/github', replace: true, throw: true })
  },
})
