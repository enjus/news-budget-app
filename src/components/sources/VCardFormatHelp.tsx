// The vCard format the import accepts, on the import page itself so an admin
// preparing a file doesn't need the repo. Keep in step with src/lib/vcard.ts
// and the fuller spec in docs/sources.md.

const PROPERTIES: [string, string][] = [
  ["FN", "Name. Falls back to N (Family;Given;…). A contact with neither is skipped."],
  ["TITLE", "Title. Falls back to ROLE."],
  ["PRONOUNS", "Pronouns (X-PRONOUNS also works)."],
  ["NOTE", "Notes. URL lines are added to the notes as links."],
  ["TEL", "A phone. TYPE sets the label; an extension goes in ;ext=7 or after “x” or “ext.” in the number."],
  ["EMAIL", "An email address. TYPE sets the label."],
  ["X-SOCIALPROFILE", "An X, Bluesky, LinkedIn or Instagram handle, from TYPE or the profile link."],
  ["ORG", "One group path, nested at each semicolon: ORG:City of Portland;Bureau of Transportation."],
  ["CATEGORIES", "One group per comma, nested with “>”: CATEGORIES:Politics > Oregon Legislature > 2027 Session,Transportation."],
]

export function VCardFormatHelp() {
  return (
    <details className="rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">File format</summary>
      <div className="mt-3 space-y-3 text-muted-foreground">
        <p>
          vCard 3.0 or 4.0, one <code>BEGIN:VCARD</code> … <code>END:VCARD</code> block per contact, up to 2,000
          contacts or 2 MB per file. Other properties (photos, addresses, birthdays) are ignored.
        </p>
        <dl className="grid gap-x-3 gap-y-1.5 sm:grid-cols-[9rem_1fr]">
          {PROPERTIES.map(([name, text]) => (
            <div key={name} className="contents">
              <dt>
                <code className="text-foreground">{name}</code>
              </dt>
              <dd className="mb-1 sm:mb-0">{text}</dd>
            </div>
          ))}
        </dl>
        <p>
          <span className="text-foreground">Phone labels</span> from TYPE: fax → Fax; cell, mobile → Cell; media, pio,
          press → PIO/media line; main → Main; work, voice, office → Office; anything else → Other.{" "}
          <span className="text-foreground">Email labels:</span> press, media → Press; work → Work; home, personal →
          Personal; anything else → Other.
        </p>
        <p>
          Groups match existing ones regardless of capitalization, and missing levels are created. A path that runs
          into an archived group is skipped. Escape commas and semicolons in text as <code>\,</code> and{" "}
          <code>\;</code>. A long line can wrap onto the next if that line starts with one space, which is removed.
        </p>
      </div>
    </details>
  )
}
