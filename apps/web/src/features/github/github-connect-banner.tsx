import { getRouteApi, useNavigate } from '@tanstack/react-router'
import { Check, X } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button, cn } from '@shuttle/react/ui'

/** The signed-in layout, which is where the `github` search param is declared and checked. */
const appRoute = getRouteApi('/_app')

/** How connecting GitHub went, as GitHub's way back to the app says it in the address. */
function useGithubSearchParam() {
  return appRoute.useSearch({ select: (search) => search.github })
}

type GithubConnectResult = NonNullable<ReturnType<typeof useGithubSearchParam>>

function messageFor(result: GithubConnectResult): string {
  switch (result) {
    case 'connected':
      return 'GitHub account connected. Its repositories can now be linked to folders.'
    case 'requested':
      return 'Install request sent to the GitHub organization’s owners. Once they approve it, connect the account on the GitHub page.'
    case 'already_connected':
      return 'That GitHub account is already connected to another Shuttle organization.'
    case 'missing_installation':
      return 'GitHub did not say which account was installed. Try installing again.'
    case 'invalid_state':
      return 'The link back from GitHub expired or was tampered with. Try again.'
    case 'not_found':
      return 'GitHub does not list that account among the ones you can access, so it was not connected.'
    case 'unchanged':
      return 'Nothing new was connected. An account that already has the GitHub App is in the list, to connect if it is not yet.'
    case 'forbidden':
      return 'The account was not connected. Only an owner or admin of this organization can connect one, signed in here in the browser that comes back from GitHub.'
    case 'error':
      return 'Connecting GitHub failed. Check the worker logs and the App credentials, then try again.'

    default: {
      const exhaustive: never = result
      return exhaustive
    }
  }
}

export function GithubConnectBanner() {
  const github = useGithubSearchParam()
  const navigate = useNavigate()
  // Kept apart from the address, so the banner outlives the param being taken out of it.
  const [result, setResult] = useState<GithubConnectResult | null>(github ?? null)

  // The answer is shown once. Left in the address, a reload or a shared link would show it again.
  useEffect(() => {
    if (github !== undefined) {
      void navigate({ to: '.', search: (prev) => ({ ...prev, github: undefined }), replace: true })
    }
  }, [github, navigate])

  if (result === null) {
    return null
  }

  const ok = result === 'connected' || result === 'requested' || result === 'unchanged'

  return (
    <div
      role="status"
      className={cn(
        // The text and its icon are set down to the middle of the dismiss button's height, and stay
        // at the top when the message runs to a second line.
        'flex items-start gap-2 border-b px-4 py-2.5 text-xs leading-relaxed',
        ok
          ? 'border-status-completed/30 bg-status-completed/10 text-status-completed'
          : 'border-status-failed/30 bg-status-failed/10 text-status-failed',
      )}
    >
      {ok ? (
        <Check className="mt-[5px] size-3.5 shrink-0" />
      ) : (
        <X className="mt-[5px] size-3.5 shrink-0" />
      )}
      <p className="min-w-0 flex-1 py-0.5 text-pretty">{messageFor(result)}</p>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss"
        className="text-inherit hover:bg-transparent hover:text-inherit"
        onClick={() => setResult(null)}
      >
        <X />
      </Button>
    </div>
  )
}
