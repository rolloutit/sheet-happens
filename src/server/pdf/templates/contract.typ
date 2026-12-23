// Contract documents: the subcontractor order and the employment contract amendment.
//
// The payload is a `PrintedContract` (src/server/contracts/printed.ts): blocks of finished text. The
// Word file is made from the same one, so nothing may be worded, formatted or left out here.

#import "lib/theme.typ": border, brand-mark, ink, muted, org-brand, paper

#let data = json("/data.json")

#set document(title: data.reference)
#set page(
  paper: "a4",
  fill: paper,
  margin: (x: 20mm, top: 18mm, bottom: 18mm),
  footer: context align(right, text(size: 7.5pt, fill: muted)[
    #data.reference · #counter(page).display("1") / #counter(page).final().first()
  ]),
)
#set text(font: "Inter", size: 9pt, fill: ink, lang: data.language)
#set par(leading: 0.62em, spacing: 0.75em)

#let runs(list, ..style) = for run in list {
  text(weight: if run.bold { "bold" } else { "regular" }, ..style, run.text)
}
#let strong-runs(list, ..style) = text(weight: "bold", ..style)[#list.map(run => run.text).join()]

// `par[…]` rather than `par(…)`: an emptied text is `none`, which only a content block accepts.
#let lines(list) = for line in list {
  if line.bullet {
    // Not Typst's own list: neighbouring items would be joined with the plain lines around them.
    grid(columns: (9pt, 1fr), [•], par[#runs(line.runs)])
  } else {
    par[#runs(line.runs)]
  }
}

#let party(value) = {
  par[#runs(value.role, fill: muted)]
  par[#strong-runs(value.name, size: 10.5pt)]
  for line in value.lines {
    par[#runs(line.label, fill: muted)#text(fill: muted)[: ]#runs(line.runs)]
  }
}

#if org-brand.mark != none {
  brand-mark(height: 18pt)
  v(6pt)
}

#for block-data in data.blocks {
  if block-data.type == "title" {
    align(center, strong-runs(block-data.runs, size: 14pt))
    v(8pt)
  } else if block-data.type == "parties" {
    table(
      columns: (1fr, 1fr),
      inset: 7pt,
      stroke: 0.6pt + border.darken(15%),
      ..block-data.parties.map(party),
    )
    v(4pt)
  } else if block-data.type == "fieldTable" {
    table(
      columns: (32%, 1fr),
      inset: (x: 7pt, y: 6pt),
      stroke: 0.6pt + border.darken(15%),
      ..block-data.rows.map(row => (strong-runs(row.label), [#lines(row.lines)])).flatten(),
    )
    v(4pt)
  } else if block-data.type == "paragraph" {
    block(below: 14pt, par[#runs(block-data.runs)])
  } else if block-data.type == "numberedList" {
    v(4pt)
    for (index, item) in block-data.items.enumerate(start: 1) {
      // A grid like the bullets, and for the same reason.
      block(above: 9pt, grid(columns: (16pt, 1fr), [#index.], par[#runs(item.runs)]))
    }
    v(8pt)
  } else if block-data.type == "signatures" {
    // A signature on another page than its name is worth little.
    block(breakable: false, above: 42pt, grid(
      columns: (1fr, 1fr),
      column-gutter: 30pt,
      ..block-data.signatures.map(signature => align(center, {
        line(length: 100%, stroke: 0.6pt + muted)
        for entry in signature { par[#runs(entry.runs)] }
      })),
    ))
  }
}
