import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { ExternalLink, LoaderCircle, Plus } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import type { GithubAccess, GithubAccountAccess } from '@shuttle/api'

import { Button } from '../../components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog'
import { useApi, useShuttle, useShuttleHost } from '../../shuttle'
import { useOptionalWorkspace } from '../workspace/workspace-context'
import { GithubAvatar } from './github-avatar'
import { INSTALL_GITHUB_APP_HREF } from './links'
import { githubAccessQuery } from './queries'

/**
 * Which GitHub accounts the organization can reach, and the controls to change that: connect
 * an account the viewer can access, disconnect one, and install the App on another. It also
 * says which GitHub account the viewer acts as.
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

  const connect = useMutation(api.github.connect.mutationOptions({ onSuccess: refresh }))
  const disconnect = useMutation(api.github.disconnect.mutationOptions({ onSuccess: refresh }))

  const connected = access.accounts.filter((account) => account.connected)
  const available = access.accounts.filter((account) => !account.connected)

  return (
    <div className="flex flex-col gap-10">
      {/* Reading again failed. What was read before is still shown below. */}
      {error ? <p className="text-status-failed text-xs wrap-anywhere">{error.message}</p> : null}

      <Section
        title="Your GitHub identity"
        detail="What you say on a pull request from Shuttle, such as a review comment or a reply, is posted as this GitHub user. It also decides which accounts you can connect below."
      >
        <YourAccount you={access.you} />
      </Section>

      <Section
        title="Connected accounts"
        detail="Repositories from these accounts can be linked to folders. Which repositories each one shares is chosen on GitHub."
      >
        {connected.length === 0 ? (
          <Empty>No GitHub accounts are connected yet.</Empty>
        ) : (
          <Rows>
            {connected.map((account) => (
              <AccountRow key={account.installationId} account={account}>
                {account.settingsUrl !== null ? (
                  <Button variant="ghost" size="sm" asChild>
                    <a href={account.settingsUrl} target="_blank" rel="noreferrer">
                      Repository access
                      <ExternalLink />
                    </a>
                  </Button>
                ) : null}
                {access.canManage ? (
                  <Button variant="outline" size="sm" onClick={() => setLeaving(account)}>
                    Disconnect
                  </Button>
                ) : null}
              </AccountRow>
            ))}
          </Rows>
        )}
      </Section>

      {access.canManage ? (
        <Section
          title="Add an account"
          detail="An account can be connected once the Shuttle GitHub App is installed on it and you have access to it on GitHub."
        >
          {available.length > 0 ? (
            <Rows>
              {available.map((account) => (
                <AccountRow key={account.installationId} account={account}>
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
                </AccountRow>
              ))}
            </Rows>
          ) : access.you === null ? (
            <Empty>Link your GitHub identity above to see the accounts you can connect.</Empty>
          ) : access.installableOnlyOn === null ? (
            // For a private App, the note below says the same and why.
            <Empty>
              No other account you can access has the GitHub App installed. Install it on one to
              connect it here.
            </Empty>
          ) : null}

          {connect.error ? (
            <p className="text-status-failed text-xs wrap-anywhere">{connect.error.message}</p>
          ) : null}

          <InstallApp access={access} />
        </Section>
      ) : (
        <Empty>Only an owner or admin can connect or disconnect GitHub accounts.</Empty>
      )}

      {leaving ? (
        <DisconnectDialog
          account={leaving}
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
 * The way to GitHub's install page. A private App can go on the account that owns it and no
 * other, so once it is there the page has nothing to offer and the link is left out.
 */
function InstallApp({ access }: { access: GithubAccess }) {
  const owner = access.installableOnlyOn

  const onOwner =
    owner !== null &&
    access.accounts.some((item) => item.account.login.toLowerCase() === owner.toLowerCase())

  return (
    <>
      {owner !== null ? (
        <Empty>
          This GitHub App is private, so it can only be installed on{' '}
          <span className="text-foreground">{owner}</span>. To use other accounts, an owner of the
          App has to make it public on GitHub.
        </Empty>
      ) : null}

      {access.canInstall && !onOwner ? (
        <div>
          <Button variant="ghost" size="sm" asChild>
            <a href={INSTALL_GITHUB_APP_HREF}>
              <Plus />
              {owner !== null
                ? `Install the GitHub App on ${owner}`
                : 'Install the GitHub App on another account'}
            </a>
          </Button>
        </div>
      ) : null}
    </>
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
  pending,
  error,
  onCancel,
  onConfirm,
}: {
  account: GithubAccountAccess
  pending: boolean
  error: string | null
  onCancel: () => void
  onConfirm: () => void
}) {
  const folders = Object.values(useOptionalWorkspace()?.tree.folders ?? {})

  const linked = folders.flatMap((folder) =>
    folder.repos.filter((repo) => repo.installationId === account.installationId),
  )

  const repoCount = new Set(linked.map((repo) => repo.fullName)).size

  const folderCount = folders.filter((folder) =>
    folder.repos.some((repo) => repo.installationId === account.installationId),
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
          {!account.yours ? (
            <li>
              GitHub does not list {account.account.login} among the accounts you can access, so you
              will not be able to connect it again yourself.
            </li>
          ) : null}
          <li>Sessions that are already running keep their access until they end.</li>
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

function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="text-muted-foreground bg-muted/40 rounded-lg border px-3 py-2 text-xs leading-relaxed">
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
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5">{children}</span>
    </div>
  )
}
