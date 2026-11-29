import { useState } from 'react'

import { cn } from '../../lib/cn'

/** A GitHub account's picture, or its initial when there is none to show. */
export function GithubAvatar({
  account,
  className,
}: {
  account: { readonly login: string; readonly avatarUrl: string }
  className?: string
}) {
  const { login, avatarUrl } = account
  const [failed, setFailed] = useState(false)

  if (avatarUrl === '' || failed) {
    return (
      <span
        aria-label={login}
        className={cn(
          'bg-accent text-foreground flex size-5 shrink-0 items-center justify-center rounded-full text-[9px] font-medium uppercase',
          className,
        )}
      >
        {Array.from(login)[0] ?? '?'}
      </span>
    )
  }

  return (
    <img
      src={avatarUrl}
      alt={login}
      onError={() => setFailed(true)}
      className={cn('size-5 shrink-0 rounded-full object-cover', className)}
    />
  )
}
