import { changeLabels, Files, OpenFile, useFiles } from '@shuttle/react'

/**
 * The session's files as a contents page: a sentence that says what changed, the files under it by
 * name, and the one being read below. There is no tree, no tab and no bar.
 */
export function Sheets() {
  const { repo, state } = useFiles()

  return (
    <div className="nb-sheets">
      <Files.Repos className="nb-contents" />
      <Files.Summary className="nb-summary" />
      <Files.CompareError className="nb-summary" />
      <p className="nb-contents">
        <Files.Compare>Compare with something else</Files.Compare>
        <Files.CompareAll />
        <Files.Search>Find a file</Files.Search>
      </p>
      {state === 'empty' ? <p className="nb-notice">Nothing is written yet.</p> : null}
      <ul>
        {repo?.changes.map(({ path, status }) => (
          <li key={path}>
            <Files.Open path={`${repo.name}/${path}`}>{path}</Files.Open>{' '}
            <small>{changeLabels[status].toLowerCase()}</small>
          </li>
        ))}
      </ul>
      <OpenFile.Root className="nb-sheet">
        <p className="nb-contents">
          <OpenFile.View value="diff">What changed</OpenFile.View>
          <OpenFile.View value="file">All of it</OpenFile.View>
          <OpenFile.Edit>Correct it</OpenFile.Edit>
          <OpenFile.Save />
          <OpenFile.Cancel>Leave it as it was</OpenFile.Cancel>
          <OpenFile.Note />
        </p>
        <OpenFile.Code />
      </OpenFile.Root>
      <Files.QuickOpen />
    </div>
  )
}
