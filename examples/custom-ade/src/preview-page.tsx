import { useState } from 'react'

import { Shuttle, useRunProgress, useRunSteps } from '@shuttle/react'

/**
 * `&view=preview` is a page that is not a session view: the session's plan and latest steps beside
 * its browser artifact, whose marks this page takes itself, with `Shuttle.Provider` above them and
 * no `Shuttle.Session`.
 */
export function PreviewPage({ id }: { id: string }) {
  const { activity, plan } = useRunProgress(id)
  const steps = useRunSteps(id)
  const [note, setNote] = useState('')

  return (
    <div data-preview-page className="grid h-dvh grid-cols-[260px_minmax(0,1fr)]">
      <aside className="overflow-auto border-r p-3 text-[13px]">
        <p className="text-muted-foreground mb-2 text-[11px]">
          {activity} · plan revision {plan.revision}
        </p>
        <ol className="space-y-1">
          {plan.items.map((item) => (
            <li key={item.id} data-plan-item={item.status}>
              {item.title} <span className="text-muted-foreground">{item.status}</span>
            </li>
          ))}
        </ol>
        {plan.items.length === 0 ? <p className="text-muted-foreground">No plan yet.</p> : null}
        <ul className="text-muted-foreground mt-3 space-y-1">
          {steps.map((step) => (
            <li key={step.id}>{step.label}</li>
          ))}
        </ul>
      </aside>
      <div className="flex min-h-0 flex-col">
        <Shuttle.Artifact
          id={id}
          kind="browser"
          className="min-h-0 flex-1"
          onSend={(text) => {
            setNote(text)

            return true
          }}
        />
        {note === '' ? null : (
          <pre data-preview-note className="max-h-40 overflow-auto border-t p-3 text-[11px]">
            {note}
          </pre>
        )}
      </div>
    </div>
  )
}
