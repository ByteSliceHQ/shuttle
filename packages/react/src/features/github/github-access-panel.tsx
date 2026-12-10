import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { ExternalLink, LoaderCircle, Plus } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import type { GithubAccess, GithubAccountAccess } from '@shuttle/api'
import { githubFullName, githubOrigin } from '@shuttle/core/repo-ref'

import { Button } from '../../components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog'
import { cn } from '../../lib/cn'
import { useApi, useShuttle, useShuttleHost } from '../../shuttle'
import { asGithubNotConnected } from '../pulls/pull-threads'
import { useOptionalWorkspace } from '../workspace/workspace-context'
import { GithubAvatar } from './github-avatar'
import { INSTALL_GITHUB_APP_HREF } from './links'
import { githubAccessQuery } from './queries'

/**
 * Who the viewer is on GitHub, and the GitHub accounts the organization works with: the ones
 * it is connected to, the ones the viewer could connect, and the way to connect another.
 *
 * The page's loader has the answer ready before this renders.
 */
export function GithubAccessPanel() {
  const host = useShuttleHost()
  const api = useApi()
  const queryClient = useQueryClient()
  const { data: access, error } = useSuspenseQuery(githubAccessQuery(host))
  const [leaving, setLeaving] = useState<GithubAccountAccess | null>(null)

  // The sidebar follows the workspace run by itself. What was read from the API is read again.
  const refresh = () => queryClient.invalidateQueries({ queryKey: api.github.key() })

  // The workspace run says at once when an account is connected or disconnected somewhere else:
  // by a colleague, or by the App being uninstalled on GitHub. The list is read again then.
  const live = useOptionalWorkspace()?.tree.installations
  const liveIds = live ? Object.keys(live).toSorted().join(',') : null
  const seenIds = useRef(liveIds)

  useEffect(() => {
    if (seenIds.current !== liveIds) {
      seenIds.current = liveIds
      void queryClient.invalidateQueries({ queryKey: api.github.access.key() })
    }
  }, [liveIds, queryClient, api])

  const connect = useMutation(api.github.connect.mutationOptions({ onSuccess: refresh }))
  const disconnect = useMutation(api.github.disconnect.mutationOptions({ onSuccess: refresh }))

  // Connected accounts, then, for someone who may connect them, those that are waiting.
  const listed = access.accounts.filter((account) => account.connected || access.canManage)

  return (
    <div className="flex flex-col gap-10">
      {/* Reading again failed. What was read before is still shown below. */}
      {error ? <p className="text-status-failed text-xs wrap-anywhere">{error.message}</p> : null}

      <Section
        title="Your GitHub identity"
        detail={
          access.canManage
            ? 'What you say on a pull request from Shuttle, such as a review comment or a reply, is posted as this GitHub user. It also decides which accounts you can connect below.'
            : 'What you say on a pull request from Shuttle, such as a review comment or a reply, is posted as this GitHub user.'
        }
      >
        <YourAccount you={access.you} />
      </Section>

      <Section
        title="GitHub accounts"
        detail="Repositories from a connected account can be linked to folders. Which repositories an account shares is chosen on GitHub."
      >
        {listed.length > 0 ? (
          <Rows>
            {listed.map((account) => (
              <AccountRow key={account.installationId} account={account}>
                {account.connected && account.settingsUrl !== null ? (
                  <Button variant="ghost" size="sm" asChild>
                    <a href={account.settingsUrl} target="_blank" rel="noreferrer">
                      Repository access
                      <ExternalLink />
                    </a>
                  </Button>
                ) : null}
                {account.connected && access.canManage ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      // What went wrong with an earlier connect is no longer the news.
                      connect.reset()
                      setLeaving(account)
                    }}
                  >
                    Disconnect
                  </Button>
                ) : null}
                {!account.connected ? (
                  <Button
                    variant="brand"
                    size="sm"
                    disabled={connect.isPending}
                    onClick={() => connect.mutate({ installationId: account.installationId })}
                  >
                    {connect.isPending &&
                    connect.variables.installationId === account.installationId ? (
                      <LoaderCircle className="animate-spin" />
                    ) : null}
                    Connect
                  </Button>
                ) : null}
              </AccountRow>
            ))}
          </Rows>
        ) : (
          <Hint>No GitHub accounts are connected yet.</Hint>
        )}

        {connect.error ? (
          <p className="text-status-failed text-xs wrap-anywhere">
            {asGithubNotConnected(connect.error).message}
          </p>
        ) : null}

        <ConnectAnother access={access} />
      </Section>

      {leaving ? (
        <DisconnectDialog
          account={leaving}
          identified={access.you !== null}
          pending={disconnect.isPending}
          error={disconnect.error?.message ?? null}
          onCancel={() => {
            disconnect.reset()
            setLeaving(null)
          }}
          onConfirm={() =>
            disconnect.mutate(
              { installationId: leaving.installationId },
              { onSuccess: () => setLeaving(null) },
            )
          }
        />
      ) : null}
    </div>
  )
}

/**
 * What comes under the list: the way to connect an account that is not in it, or the one line
 * that says why there is none.
 *
 * Connecting another account means installing the App on it, which happens on GitHub and comes
 * back with the account connected. A private App can go on the account that owns it and no
 * other, so once it is there nothing more can be connected.
 */
function ConnectAnother({ access }: { access: GithubAccess }) {
  const owner = access.installableOnlyOn

  if (!access.canManage) {
    return <Hint>Only an owner or admin can connect or disconnect accounts.</Hint>
  }

  const onOwner =
    owner !== null &&
    access.accounts.some((item) => item.account.login.toLowerCase() === owner.toLowerCase())

  if (onOwner) {
    return (
      <Hint>
        This GitHub App is private to <span className="text-foreground">{owner}</span>, so no other
        account can be connected.
      </Hint>
    )
  }

  if (!access.canInstall) {
    return (
      <Hint>
        {access.you === null
          ? 'Link your GitHub identity above to see the accounts you can connect.'
          : 'This deployment has no GitHub App to install, so only accounts that already have it can be connected.'}
      </Hint>
    )
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button variant="ghost" size="sm" asChild>
        <a href={INSTALL_GITHUB_APP_HREF}>
          <Plus />
          {owner !== null ? `Connect ${owner}` : 'Connect another account'}
        </a>
      </Button>
      <Hint className="pl-2.5">
        Opens GitHub to install the Shuttle app on {owner ?? 'an account'}, then brings you back
        here. An account that already has it is listed above to connect.
        {access.you === null
          ? ' Link your GitHub identity above to see accounts that already have it.'
          : null}
      </Hint>
    </div>
  )
}

function YourAccount({ you }: { you: { login: string; avatarUrl: string } | null }) {
  const { connectGithub } = useShuttle().identity

  if (you !== null) {
    return (
      <Rows>
        <div className="flex items-center gap-3 px-4 py-3">
          <GithubAvatar account={you} className="size-7 text-[11px]" />
          <span className="text-foreground min-w-0 flex-1 truncate text-sm font-medium">
            @{you.login}
          </span>
        </div>
      </Rows>
    )
  }

  return (
    <div className="bg-card/50 flex flex-wrap items-center gap-3 rounded-xl border border-dashed px-4 py-3">
      <p className="text-muted-foreground min-w-0 flex-1 text-xs leading-relaxed">
        You have not linked a GitHub user.
      </p>
      {connectGithub ? (
        <Button variant="outline" size="sm" onClick={connectGithub}>
          Link GitHub account
        </Button>
      ) : null}
    </div>
  )
}

/** Asks before disconnecting, naming what goes with the account. */
function DisconnectDialog({
  account,
  identified,
  pending,
  error,
  onCancel,
  onConfirm,
}: {
  account: GithubAccountAccess
  /** Whether the viewer has a GitHub identity, without which no account reads as theirs. */
  identified: boolean
  pending: boolean
  error: string | null
  onCancel: () => void
  onConfirm: () => void
}) {
  const folders = Object.values(useOptionalWorkspace()?.tree.folders ?? {})

  const linked = folders.flatMap((folder) =>
    folder.repos.filter((repo) => githubOrigin(repo)?.installationId === account.installationId),
  )

  // Shuttle's copy of a repository goes with its last link, and every link to one is this account's.
  const copies = linked.some((repo) => repo.store !== null)

  const repoCount = new Set(linked.map((repo) => githubFullName(repo) ?? repo.id)).size

  const folderCount = folders.filter((folder) =>
    folder.repos.some((repo) => githubOrigin(repo)?.installationId === account.installationId),
  ).length

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onCancel()
        }
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Disconnect {account.account.login}?</DialogTitle>
          <DialogDescription>
            This organization will no longer be able to link repositories from{' '}
            {account.account.login}.
          </DialogDescription>
        </DialogHeader>

        <ul className="text-muted-foreground flex list-disc flex-col gap-1.5 pl-4 text-xs leading-relaxed">
          {repoCount > 0 ? (
            <li>
              {plural(repoCount, 'repository', 'repositories')} will be unlinked from{' '}
              {plural(folderCount, 'folder', 'folders')}.
            </li>
          ) : null}
          {identified && !account.yours ? (
            <li>
              GitHub does not list {account.account.login} among the accounts you can access, so you
              will not be able to connect it again yourself.
            </li>
          ) : null}
          {copies ? (
            <li>
              Shuttle deletes its copy of each, with the work sessions saved there. A session that
              is still running keeps the files in its sandbox, but can no longer save them or move
              to another machine.
            </li>
          ) : null}
          <li>Sessions that are already running keep their access to GitHub until they end.</li>
          {account.settingsUrl !== null ? (
            <li>
              The GitHub App stays installed on {account.account.login}. To revoke access
              altogether, uninstall it on GitHub from its{' '}
              <a
                href={account.settingsUrl}
                target="_blank"
                rel="noreferrer"
                className="text-foreground underline-offset-2 hover:underline"
              >
                settings page
              </a>
              .
            </li>
          ) : (
            // GitHub would not name the installation, which is what an uninstalled App looks like.
            <li>
              If the GitHub App is still installed on {account.account.login}, uninstalling it on
              GitHub revokes access altogether.
            </li>
          )}
        </ul>

        {error !== null ? <p className="text-status-failed text-xs">{error}</p> : null}

        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="destructive" size="sm" disabled={pending} onClick={onConfirm}>
            {pending ? <LoaderCircle className="animate-spin" /> : null}
            Disconnect
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

function Section({
  title,
  detail,
  children,
}: {
  title: string
  detail: string
  children: ReactNode
}) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-sm font-medium">{title}</h2>
        <p className="text-muted-foreground mt-1 max-w-xl text-xs leading-relaxed text-pretty">
          {detail}
        </p>
      </div>
      {children}
    </section>
  )
}

function Rows({ children }: { children: ReactNode }) {
  return <div className="bg-card divide-y rounded-xl border">{children}</div>
}

function Hint({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn('text-muted-foreground text-xs leading-relaxed text-pretty', className)}>
      {children}
    </p>
  )
}

function AccountRow({ account, children }: { account: GithubAccountAccess; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3">
      <GithubAvatar account={account.account} className="size-7 text-[11px]" />
      <span className="min-w-0 flex-1">
        <span className="text-foreground block truncate text-sm font-medium">
          {account.account.login}
        </span>
        <span className="text-muted-foreground block text-xs">
          {account.account.type === 'Organization' ? 'Organization' : 'Personal account'}
          {account.connected ? null : ' · Not connected'}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5">{children}</span>
    </div>
  )
}
