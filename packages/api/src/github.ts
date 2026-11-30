import { oc } from '@orpc/contract'
import { z } from 'zod'

import { RepoRefZ } from './repo-ref'
import { GithubInstallation } from './workspace'

/**
 * A GitHub account (a user or an organization) the GitHub App is installed on, as the signed-in
 * person sees it from one Shuttle organization.
 */
export const GithubAccountAccess = GithubInstallation.extend({
  /** Whether this Shuttle organization uses the installation. */
  connected: z.boolean(),
  /**
   * Whether GitHub says the signed-in person can access the installation. Only someone who can
   * may connect it; an account a colleague connected is listed all the same.
   */
  yours: z.boolean(),
  /** The page on GitHub where the installation's repositories are chosen. Null when unknown. */
  settingsUrl: z.string().nullable(),
})
export type GithubAccountAccess = z.infer<typeof GithubAccountAccess>

/** What an organization can reach on GitHub, and who the person asking is there. */
export const GithubAccess = z.object({
  /**
   * The person's own GitHub account, which Shuttle uses for what they say on a pull request
   * and to learn which installations they can connect. Null when they have not linked one.
   */
  you: z.object({ login: z.string(), avatarUrl: z.string() }).nullable(),
  /** Whether the person may connect and disconnect accounts for the organization. */
  canManage: z.boolean(),
  /** Connected accounts first, then those the person could connect. */
  accounts: z.array(GithubAccountAccess),
  /** Whether this deployment can send the person to GitHub to install the App. */
  canInstall: z.boolean(),
  /**
   * The one GitHub account the App can be installed on, when the App is private. Null when it
   * can be installed on any account, or when GitHub would not say.
   */
  installableOnlyOn: z.string().nullable(),
})
export type GithubAccess = z.infer<typeof GithubAccess>

const InstallationId = z.object({
  installationId: z.coerce.number<number | string>().int().positive(),
})

export const githubContract = {
  /**
   * The repositories the organization's installations can reach, narrowed to those whose name or
   * owner contains `q`. At most fifty are returned.
   */
  repos: oc
    .route({ method: 'GET', path: '/github/repos' })
    .input(z.object({ q: z.string().optional() }))
    .output(z.object({ repos: z.array(RepoRefZ), note: z.string().optional() })),

  /** The GitHub accounts the organization is connected to, and those the person could connect. */
  access: oc.route({ method: 'GET', path: '/github/access' }).output(GithubAccess),

  /**
   * Connects one installation the person can access to the organization. Other installations
   * they can access are left as they are.
   */
  connect: oc
    .route({ method: 'POST', path: '/github/accounts' })
    .input(InstallationId)
    .output(GithubInstallation),

  /**
   * Disconnects an installation from the organization and unlinks its repositories from the
   * organization's folders. The App stays installed on GitHub, and other organizations that use
   * the installation keep it.
   */
  disconnect: oc
    .route({ method: 'DELETE', path: '/github/accounts/{installationId}' })
    .input(InstallationId)
    .output(
      z.object({
        installationId: z.number(),
        unlinked: z.array(z.object({ folderId: z.string(), fullName: z.string() })),
      }),
    ),
}
