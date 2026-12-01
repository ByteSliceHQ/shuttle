import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState, type ReactNode, type SubmitEvent } from 'react'

import { useTenant } from '@shuttle/react'
import { Button, Input } from '@shuttle/react/ui'

import { orgMembersQuery } from './org-people'
import {
  changeName,
  changePassword,
  MIN_PASSWORD_LENGTH,
  organizationNamesQuery,
  signInMethodsQuery,
} from './profile'
import { tenantQuery, type OrgRole } from './tenant'

const ROLE_LABELS: Record<OrgRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
}

/** The signed-in person's own details: what Shuttle calls them and how they sign in. */
export function ProfilePanel() {
  const tenant = useTenant()
  const { data: methods } = useSuspenseQuery(signInMethodsQuery)
  const { data: organizationNames } = useSuspenseQuery(organizationNamesQuery)

  return (
    <div className="flex flex-col gap-10">
      <Section title="Name" detail="Shown to the people you share sessions with.">
        <NameForm key={tenant.user.name} name={tenant.user.name} />
      </Section>

      <Section title="Account">
        <dl className="bg-card divide-y rounded-xl border text-sm">
          <Fact label="Email" detail="Your email address cannot be changed.">
            {tenant.user.email}
          </Fact>
          <Fact label="Organization">
            {organizationNames[tenant.org.id] ?? 'Organization'}
            <span className="text-muted-foreground"> · {ROLE_LABELS[tenant.org.role]}</span>
          </Fact>
          <Fact label="GitHub">
            <Link
              to="/settings/github"
              className="focus-visible:ring-ring/50 rounded-sm underline underline-offset-4 outline-none focus-visible:ring-2"
            >
              Your GitHub identity
            </Link>
          </Fact>
        </dl>
      </Section>

      <Section
        title="Password"
        detail={
          methods.password ? 'Changing your password signs you out everywhere but here.' : undefined
        }
      >
        {methods.password ? (
          <PasswordForm email={tenant.user.email} />
        ) : (
          <p className="text-muted-foreground text-sm leading-relaxed">
            You sign in with GitHub, so there is no password to change.
          </p>
        )}
      </Section>
    </div>
  )
}

function NameForm({ name }: { name: string }) {
  const tenant = useTenant()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState(name)
  const next = draft.trim()

  const save = useMutation({
    mutationFn: changeName,
    onSuccess: async () => {
      // The Worker says who is signed in, and the organization's people carry the name too.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: tenantQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: orgMembersQuery(tenant.org.id).queryKey }),
      ])
    },
  })

  function submit(event: SubmitEvent) {
    event.preventDefault()
    save.mutate(next)
  }

  return (
    <form className="flex flex-col gap-2" onSubmit={submit}>
      <div className="flex gap-2">
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          aria-label="Name"
          autoComplete="name"
          maxLength={100}
          required
          className="max-w-xs"
        />
        <Button type="submit" disabled={save.isPending || next === '' || next === name}>
          Save
        </Button>
      </div>
      <Outcome error={save.error} />
    </form>
  )
}

function PasswordForm({ email }: { email: string }) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')

  const change = useMutation({
    mutationFn: changePassword,
    onSuccess: () => {
      setCurrentPassword('')
      setNewPassword('')
    },
  })

  function submit(event: SubmitEvent) {
    event.preventDefault()
    change.mutate({ currentPassword, newPassword })
  }

  return (
    <form className="flex max-w-xs flex-col gap-3" onSubmit={submit}>
      {/* Not shown: it tells a password manager whose password this is. */}
      <input type="email" value={email} autoComplete="username" readOnly hidden />
      <Field label="Current password">
        <Input
          type="password"
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
          autoComplete="current-password"
          required
        />
      </Field>
      <Field label="New password">
        <Input
          type="password"
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          required
        />
      </Field>
      <div className="flex items-center gap-3">
        <Button
          type="submit"
          disabled={change.isPending || currentPassword === '' || newPassword === ''}
        >
          Change password
        </Button>
        {change.isSuccess ? (
          <span role="status" className="text-muted-foreground text-[12.5px]">
            Password changed
          </span>
        ) : null}
      </div>
      <Outcome error={change.error} />
    </form>
  )
}

function Outcome({ error }: { error: Error | null }) {
  if (error === null) {
    return null
  }

  return (
    <p role="alert" className="text-destructive text-[12.5px] leading-relaxed">
      {error.message}
    </p>
  )
}

function Section({
  title,
  detail,
  children,
}: {
  title: string
  detail?: string
  children: ReactNode
}) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-sm font-medium">{title}</h2>
        {detail !== undefined ? (
          <p className="text-muted-foreground mt-1 max-w-xl text-xs leading-relaxed text-pretty">
            {detail}
          </p>
        ) : null}
      </div>
      {children}
    </section>
  )
}

function Fact({
  label,
  detail,
  children,
}: {
  label: string
  detail?: string
  children: ReactNode
}) {
  return (
    <div className="flex items-baseline gap-4 px-4 py-3">
      <dt className="text-muted-foreground w-28 shrink-0 text-xs">{label}</dt>
      <dd className="min-w-0 flex-1 wrap-anywhere">
        {children}
        {detail !== undefined ? (
          <p className="text-muted-foreground mt-0.5 text-xs">{detail}</p>
        ) : null}
      </dd>
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-muted-foreground text-[12px] font-medium">{label}</span>
      {children}
    </label>
  )
}
