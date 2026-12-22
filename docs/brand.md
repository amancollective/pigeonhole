# Pigeonhole brand

![Pigeonhole brand board](brand-board.png)

**The idea:** Pigeonhole: every inbox sorted into one set of pigeonholes, on your own servers.

## Files

All in [`assets/brand`](../assets/brand).

| File | Use it for |
| --- | --- |
| `pigeonhole-logo.svg` | The main logo on dark backgrounds. |
| `pigeonhole-logo-on-light.svg` | The logo on light backgrounds. |
| `pigeonhole-logo-transparent.png` | The main logo where SVG isn't accepted. |
| `pigeonhole-logo-on-bg.svg` / `.png` | The logo on its own background colour, for social posts and previews. |
| `pigeonhole-wordmark.svg`, `pigeonhole-wordmark-on-light.svg` | The name alone, where the symbol already appears nearby. |
| `pigeonhole-symbol.svg`, `pigeonhole-symbol-on-light.svg` | The symbol alone: avatars, favicons, small spaces. |
| `pigeonhole-app-icon.svg`, `pigeonhole-app-icon-1024.png` | App and home screen icons. |

## Colour

| Name | Hex | Use |
| --- | --- | --- |
| Night | `#0E1A2B` | The main background. |
| Panel | `#132238` | Cards and panels. |
| Ink | `#E9EEF6` | Headings and text. |
| Body | `#A9B7CB` | Longer text. |
| Coral | `#FF4F6D` | From the logo: buttons and highlights, with Night text on them. |
| Green | `#5BD6A0` | Things that worked, such as a delivered webhook. |

Ink on Night has a contrast of 15.0 to 1 and Body 8.6 to 1. Night on Coral is 5.5 to 1.

## Type

- **Logo:** the wordmark is drawn as outlines in the SVG files. Use the files instead of retyping it.
- **Headings and text:** Space Grotesk.
- **Code:** JetBrains Mono.

All are free under the SIL Open Font Licence and ship in [`site/fonts`](../site/fonts).

## Logo rules

- Leave clear space around the logo at least half the symbol's height on every side.
- Smallest size: 96 pixels wide for the full logo, 20 pixels for the symbol.
- Use the main files on dark backgrounds and the `-on-light` files on light ones. Don't put the logo on busy photos.
- Don't stretch, rotate, recolour, add shadows or outlines, or rearrange the symbol and the name.

## Voice

Plain and exact, like a good log line: "imap.fastmail.com didn't accept the password for ops@northwind.io. For accounts with two-step sign-in, use an app password."

## Using the name and logo

The code is released under the GNU Affero General Public Licence, version 3, but the Pigeonhole name and logo identify this project. You're welcome to use them to point to Pigeonhole, for example in an article, a tutorial or a link to this repository. Please don't use them as the name or logo of your own product, a fork you publish, or a hosted service, and don't suggest that Pigeonhole or Aman Dudeja endorses something it doesn't. If you publish your own version, give it its own name.
