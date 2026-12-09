import { describe, it, expect } from "vitest"
import {
  unfoldLines, unescapeText, splitEscaped, parseLine, parseVCards, parseSourceVCards, phoneLabelFor, emailLabelFor,
} from "@/lib/vcard"
import { dropArchivedGroupPaths, planGroupPaths } from "@/lib/sources"

describe("lines and escapes", () => {
  it("unfolds continuation lines in any line ending", () => {
    expect(unfoldLines("NOTE:Prefers text\r\n , never before\n\t9 a.m.\rFN:Jane")).toEqual([
      "NOTE:Prefers text, never before9 a.m.",
      "FN:Jane",
    ])
  })

  it("unescapes text values", () => {
    expect(unescapeText("Line one\\nLine two\\, with comma\\; and semicolon\\\\")).toBe(
      "Line one\nLine two, with comma; and semicolon\\"
    )
  })

  it("splits on unescaped separators only", () => {
    expect(splitEscaped("City of Portland;Bureau of Transportation\\; PBOT", ";")).toEqual([
      "City of Portland",
      "Bureau of Transportation; PBOT",
    ])
    expect(splitEscaped("Politics > Legislature,Media\\, local", ",")).toEqual(["Politics > Legislature", "Media, local"])
  })
})

describe("parseLine", () => {
  it("reads groups, quoted and repeated parameters, and 2.1 bare types", () => {
    expect(parseLine('item1.TEL;type=CELL;TYPE="voice,pref":+1 503 555 0100')).toEqual({
      group: "item1",
      name: "TEL",
      params: { type: ["cell", "voice", "pref"] },
      raw: "+1 503 555 0100",
    })
    expect(parseLine("TEL;WORK:503-555-0100")?.params).toEqual({ type: ["work"] })
  })

  it("keeps a colon inside a quoted parameter out of the split", () => {
    expect(parseLine('X-SOCIALPROFILE;TYPE=twitter;X-USER="jane:doe":https://x.com/janedoe')?.raw).toBe(
      "https://x.com/janedoe"
    )
  })

  it("ignores lines without a value", () => {
    expect(parseLine("garbage")).toBeNull()
  })
})

const FILE = [
  "BEGIN:VCARD",
  "VERSION:4.0",
  "FN:Jane Smith",
  "N:Smith;Jane;;;",
  "TITLE:Commissioner",
  "PRONOUNS:she/her",
  "ORG:City of Portland;City Council",
  "CATEGORIES:Politics > Oregon Legislature > 2027 Session,Sources we trust",
  'TEL;VALUE=uri;TYPE="work,voice":tel:+1-503-555-0100;ext=12',
  "TEL;TYPE=cell:(503) 555-0199",
  "TEL;TYPE=x-pio:503-555-0111",
  "TEL:not a number",
  "EMAIL;TYPE=work:Jane.Smith@Portland.gov",
  "EMAIL;TYPE=x-press:press@portland.gov",
  "EMAIL:nope",
  "X-SOCIALPROFILE;TYPE=twitter:https://twitter.com/janesmith",
  "SOCIALPROFILE:https://bsky.app/profile/jane.bsky.social",
  "URL:https://portland.gov/smith",
  "NOTE:Prefers text\\, never before 9 a.m.\\nAsk for Maria.",
  "END:VCARD",
  "",
  "BEGIN:VCARD",
  "VERSION:3.0",
  "N:Lee;Ann;Q.;Dr.;",
  "ROLE:Spokesperson",
  "item1.TEL:503-555-0123",
  "item1.X-ABLabel:_$!<Mobile>!$_",
  "END:VCARD",
  "BEGIN:VCARD",
  "VERSION:3.0",
  "EMAIL:someone@example.org",
  "NOTE;ENCODING=QUOTED-PRINTABLE:=C3=A9",
  "END:VCARD",
].join("\r\n")

describe("parseSourceVCards", () => {
  const [jane, ann, nameless] = parseSourceVCards(FILE)

  it("finds every card in order", () => {
    expect(parseVCards(FILE)).toHaveLength(3)
    expect([jane.index, ann.index, nameless.index]).toEqual([0, 1, 2])
  })

  it("maps names, titles, pronouns and notes", () => {
    expect(jane.name).toBe("Jane Smith")
    expect(jane.title).toBe("Commissioner")
    expect(jane.pronouns).toBe("she/her")
    expect(jane.notes).toBe("Prefers text, never before 9 a.m.\nAsk for Maria.\n\nLinks: https://portland.gov/smith")
  })

  it("maps labeled phones, with the extension, and drops a bad one with a warning", () => {
    expect(jane.phones).toEqual([
      { label: "OFFICE", number: "+15035550100", extension: "12" },
      { label: "CELL", number: "+15035550199", extension: null },
      { label: "MEDIA", number: "+15035550111", extension: null },
    ])
    expect(jane.warnings).toContain("Skipped phone “not a number”: not a valid number")
  })

  it("maps labeled emails, lowercased", () => {
    expect(jane.emails).toEqual([
      { label: "WORK", email: "jane.smith@portland.gov" },
      { label: "PRESS", email: "press@portland.gov" },
    ])
    expect(jane.warnings).toContain("Skipped email “nope”: not a valid address")
  })

  it("maps social profiles by type or host", () => {
    expect(jane.xHandle).toBe("janesmith")
    expect(jane.blueskyHandle).toBe("jane.bsky.social")
  })

  it("nests ORG components and splits CATEGORIES paths", () => {
    expect(jane.groupPaths).toEqual([
      ["City of Portland", "City Council"],
      ["Politics", "Oregon Legislature", "2027 Session"],
      ["Sources we trust"],
    ])
  })

  it("falls back to N for the name, ROLE for the title, and reads Apple labels", () => {
    expect(ann.name).toBe("Ann Q. Lee")
    expect(ann.title).toBe("Spokesperson")
    expect(ann.phones).toEqual([{ label: "CELL", number: "+15035550123", extension: null }])
    expect(ann.error).toBeNull()
  })

  it("refuses a card with no name and warns about quoted-printable", () => {
    expect(nameless.error).toBe("No name (FN or N)")
    expect(nameless.warnings[0]).toMatch(/quoted-printable/)
  })

  it("keeps one membership when ORG and CATEGORIES name the same path", () => {
    const [card] = parseSourceVCards("BEGIN:VCARD\nFN:X\nORG:PBOT\nCATEGORIES:pbot\nEND:VCARD")
    expect(card.groupPaths).toEqual([["PBOT"]])
  })
})

describe("labels", () => {
  it("maps phone types, fax and cell first", () => {
    expect(phoneLabelFor(["cell", "voice"])).toBe("CELL")
    expect(phoneLabelFor(["work", "fax"])).toBe("FAX")
    expect(phoneLabelFor(["x-main"])).toBe("MAIN")
    expect(phoneLabelFor(["home"])).toBe("OTHER")
  })

  it("maps email types", () => {
    expect(emailLabelFor(["internet", "home"])).toBe("PERSONAL")
    expect(emailLabelFor([])).toBe("OTHER")
  })
})

describe("planGroupPaths", () => {
  const existing = [
    { id: "pol", name: "Politics", parentId: null },
    { id: "leg", name: "Oregon Legislature", parentId: "pol" },
  ]

  it("lists each missing level once, matching existing names without case", () => {
    expect(
      planGroupPaths(
        [
          ["politics", "Oregon Legislature", "2027 Session"],
          ["Politics", "oregon legislature", "2027 session", "Ways and Means"],
          ["City of Portland", "PBOT"],
          ["Politics"],
        ],
        existing
      )
    ).toEqual([
      "politics › Oregon Legislature › 2027 Session",
      "Politics › oregon legislature › 2027 session › Ways and Means",
      "City of Portland",
      "City of Portland › PBOT",
    ])
  })
})

describe("dropArchivedGroupPaths", () => {
  const existing = [
    { id: "pol", name: "Politics", parentId: null, archivedAt: null },
    { id: "s25", name: "2025 Session", parentId: "pol", archivedAt: new Date() },
    { id: "s27", name: "2027 Session", parentId: "pol", archivedAt: null },
  ]

  it("skips paths that reach an archived group, at the end or partway", () => {
    expect(
      dropArchivedGroupPaths(
        [["Politics", "2027 Session"], ["politics", "2025 session"], ["Politics", "2025 Session", "Ways and Means"], ["Media"]],
        existing
      )
    ).toEqual({
      kept: [["Politics", "2027 Session"], ["Media"]],
      warnings: [
        "Skipped group “politics › 2025 session”: it's archived",
        "Skipped group “Politics › 2025 Session › Ways and Means”: “Politics › 2025 Session” is archived",
      ],
    })
  })
})
