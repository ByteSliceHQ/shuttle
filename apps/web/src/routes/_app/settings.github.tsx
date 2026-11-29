import { createFileRoute } from '@tanstack/react-router'

import { host } from '@/host'
import { GithubAccessPanel, githubAccessQuery } from '@shuttle/react'

export const Route = createFileRoute('/_app/settings/github')({
  loader: ({ context }) =>
    context.queryClient.query({ ...githubAccessQuery(host), staleTime: 'static' }),
  component: GithubPage,
})

function GithubPage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="stagger mx-auto flex w-full max-w-2xl flex-col gap-10 px-6 pt-16 pb-24">
        <section>
          <h1 className="text-2xl font-semibold tracking-tight">GitHub</h1>
          <p className="text-muted-foreground mt-2 max-w-xl text-sm leading-relaxed text-pretty">
            The GitHub accounts this organization works with. Everyone in the organization can link
            repositories from a connected account to a folder.
          </p>
        </section>

        <GithubAccessPanel />
      </div>
    </div>
  )
}
