# OG Images

This directory holds the editable sources for Open Graph / Twitter card images of the
marketing pages.

## Files

| Page                    | Source SVG       |
| ----------------------- | ---------------- |
| `/` (home)              | `home.svg`       |
| `/solutions.html`       | `solutions.svg`  |
| `/industries.html`      | `industries.svg` |
| `/platform.html`        | `platform.svg`   |
| `/company.html`         | `company.svg`    |
| `/contact.html`         | `contact.svg`    |

All sources are 1200x630 SVG (the OG image canonical aspect) with a green
gradient, the Report.Farm wordmark and the page title.

There are no PNG files here. Every page's `og:image` and `twitter:image` point at
`/brand/og-home.png`, which does exist (`public/brand/og-home.png`). Do not point a
page at `og/<name>.png` until that file has been made and added.

## Making PNG versions

Twitter and some older link previews want PNG or JPG rather than SVG.
`scripts/make-og.mjs` writes a 1200x630 `.png` beside every `.svg` here. It needs
`sharp`, which is not in `package.json`; adding it is a dependency decision for the
project owner. After making them, change the pages' `og:image` and `twitter:image`
to the new files in the same step.
