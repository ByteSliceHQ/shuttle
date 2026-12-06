/**
 * How a credential reaches git: through the environment of the one command that needs it.
 *
 * Git reads `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>` as configuration
 * for that process alone. Each header becomes an `http.<origin>/.extraHeader` there, so it is sent
 * only to the remote's origin and never appears on a command line (where a machine's process list
 * shows it), in a URL, or in a repository's `.git/config`.
 */

/** Header names to values, sent with every git request to one origin. */
export type GitHeaders = Readonly<Record<string, string>>

/** Environment variables for one git command. */
export type GitCommandEnv = Readonly<Record<string, string>>

/** A remote and the headers that authenticate requests to it. */
export interface GitCredential {
  readonly url: string
  readonly headers: GitHeaders
}

/** `url`'s scheme, host and port, with a trailing slash, as git matches an `http.<url>.*` key. */
export function gitOrigin(url: string): string {
  const parsed = new URL(url)

  return `${parsed.protocol}//${parsed.host}/`
}

/**
 * The environment that makes git send each credential's headers to its remote's origin. Several
 * credentials for different origins may be given; one for the same origin as an earlier one adds
 * its headers to the same key. An empty list gives an empty environment.
 */
export function gitAuthEnv(credentials: readonly GitCredential[]): GitCommandEnv {
  const entries = credentials.flatMap((credential) =>
    Object.entries(credential.headers).map(([name, value]) => ({
      key: `http.${gitOrigin(credential.url)}.extraHeader`,
      value: `${name}: ${value}`,
    })),
  )

  if (entries.length === 0) {
    return {}
  }

  const env = new Map([['GIT_CONFIG_COUNT', String(entries.length)]])

  for (const [index, entry] of entries.entries()) {
    env.set(`GIT_CONFIG_KEY_${index}`, entry.key)
    env.set(`GIT_CONFIG_VALUE_${index}`, entry.value)
  }

  return Object.fromEntries(env)
}

/** An `Authorization: Basic` header for `user` and `secret`, as git hosts take a token. */
export function basicAuthHeaders(user: string, secret: string) {
  return { Authorization: `Basic ${btoa(`${user}:${secret}`)}` }
}
