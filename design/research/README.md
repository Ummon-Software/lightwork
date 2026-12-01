# Market check, 1 December 2026

A first screening for marks close to the Lightwork name, wordmark and logo.
It is not legal clearance: only a trademark lawyer's search gives that.

## The name

Other software already uses it. Found by web search:

| Who | What | Where |
| --- | --- | --- |
| Lightworks, LWKS Software Ltd | Video editor for Linux, macOS and Windows, first released 1989 | UK, [lwks.com](https://lwks.com) |
| LightWork Software | HR software: performance, time, recruiting | DeLand, Florida, [lightworksoftware.com](https://www.lightworksoftware.com/) |
| LightWork AI | AI front desk for letting and estate agents | London, [lightwork.co](https://blog.lightwork.co/) |
| Lightwork Design Ltd | LightWorks 3D rendering, owned by Siemens | Sheffield, [Wikipedia](https://en.wikipedia.org/wiki/Lightwork_Design_Ltd.) |

Lightworks is the closest: desktop software, on Linux, one letter away.
Whether any of these names is a registered trademark was not confirmed from their sites.
The LightWork Software logo file is named `lightwork_software_logo_registedtm_transparent`, which suggests it is.

## The logo

Text search found no brand whose logo is several lines merging into one.
Text search cannot compare shapes, so logo A was also compared by outline against 4,522 brand icons
from two public collections, [simple-icons](https://github.com/simple-icons/simple-icons) and
[gilbarbara/logos](https://github.com/gilbarbara/logos), as drawn, mirrored and turned.
Wordmark-shaped images were skipped.

- [closest-icons-three-trails.png](closest-icons-three-trails.png): the 47 closest to the three-trail logo.
- [closest-icons-five-trails.png](closest-icons-five-trails.png): the 23 closest to the five-trail version.

None is a line merge. The nearest in idea is the n8n icon: nodes joined by a line that splits in two.

Not covered: logos outside those two collections, and anything registered but little used.
A reverse image search would cover more, but means uploading the logo to a search engine.

Things the logo will remind people of, whatever a search says:

- The USB symbol, one line splitting into three. Logo A in one colour is its mirror image.
- Git merge and branch icons.
- With rainbow colours, a prism splitting white light, most famously on the cover of The Dark Side of the Moon.
  Logo A has no prism and curved, separate lines, but straight rays in spectrum colours would sit close to it.

## The wordmark

The letters are drawn for this brand, so no one else has the same drawing.
Rounded single-line lowercase is a common style; the curved w and k are what set this one apart.

## Trademark registers

Pending: a search of USPTO, TMview and WIPO for LIGHTWORK and near spellings in classes 9 and 42,
and for logos of lines converging into one.

## How the comparison was run

    rsvg-convert each icon to a 96 px PNG
    python3 -I compare.py <logo.png> <icons-dir> <out.txt> <top-n>
