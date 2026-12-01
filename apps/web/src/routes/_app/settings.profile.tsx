import { createFileRoute } from '@tanstack/react-router'

import { organizationNamesQuery, signInMethodsQuery } from '@/features/auth/profile'
import { ProfilePanel } from '@/features/auth/profile-panel'

export const Route = createFileRoute('/_app/settings/profile')({
  loader: ({ context: { queryClient } }) =>
    Promise.all([
      queryClient.query({ ...signInMethodsQuery, staleTime: 'static' }),
      queryClient.query({ ...organizationNamesQuery, staleTime: 'static' }),
    ]),
  component: ProfilePage,
})

function ProfilePage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="stagger mx-auto flex w-full max-w-2xl flex-col gap-10 px-6 pt-16 pb-24">
        <section>
          <h1 className="text-2xl font-semibold tracking-tight">Profile</h1>
          <p className="text-muted-foreground mt-2 max-w-xl text-sm leading-relaxed text-pretty">
            Your own details in Shuttle. They follow you into every organization you belong to.
          </p>
        </section>

        <ProfilePanel />
      </div>
    </div>
  )
}
