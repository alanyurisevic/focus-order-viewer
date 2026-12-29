# Focus Order Viewer

A bookmarklet that shows where the Tab key goes on any web page, and where it gets lost.

![Numbered markers and lines over a booking form, with a panel listing eight problems](screenshot.png)

## Use it

1. Open `index.html` and drag the **Focus Order** button to your bookmarks bar.
2. Go to the page you want to check and click the bookmark. Click it again to close.
3. Press Tab all the way through. Traps can only be found by really tabbing.

There is nothing to install or build, and the bookmarklet sends nothing anywhere. If a site blocks bookmarklets, paste `focus-order.js` into the browser console and run `focusOrder()`.

To host the page on GitHub Pages: **Settings → Pages → Deploy from a branch → main**.

## What it finds

| Problem | What it means |
| --- | --- |
| Trap | Tab stops moving, or loops back before the end |
| No visible change | Nothing looks different when the element is focused |
| Hard to see | The focus change has less than 3:1 contrast |
| Thin | The focus outline or border is under 2px |
| Only the text cursor | A field shows focus with nothing but the blinking line |
| Hidden stop | Focus lands on something off screen or see-through |
| Not reachable | It looks clickable, but Tab never gets there |
| Backwards | The order on screen and in the code disagree |
| Queue jumper | A `tabindex` above 0 pulls an element to the front |
| No name | A screen reader has nothing useful to say |

Round black markers are fine. Square red ones have a problem. **Copy report** gives you a plain-text list for a ticket or an email.

## How it works

It works out the order from the page, including shadow DOM, slots, radio groups, `inert` and open modal dialogs. Then it focuses each element for a moment, with the page's own focus handlers held back, and compares how it looks before and after.

For visibility, it compares the colour of the same spot with and without focus, and adds up the thickness of outlines, borders and shadow rings. The 3:1 and 2px targets come from WCAG 2.2 success criterion 2.4.13, Focus Appearance, which is level AAA. Treat a flag as a prompt to look, not an automatic AA failure.

## Limits

- Focus contrast is worked out from styles, not pixels. Focus over pictures and gradients, or shown by movement or opacity, is listed under "check by eye"
- The background is taken from parent elements, so an element placed on top of an unrelated one can be misjudged
- An iframe counts as one stop, and its contents aren't checked
- Image maps and scrollable areas that take focus by themselves aren't listed
- Clickable elements are found by their role, `onclick` or pointer cursor, so some are missed
- Names are a close estimate, not the full accessible name calculation
- Safari skips links by default, so its real order can differ until you turn on "Press Tab to highlight each item on a webpage"

A clean result is a good sign, not proof that a page is accessible.

## Tests

The tests compare the predicted order with real Tab presses in Chromium.

```sh
npm install
npx playwright install chromium
npm test
```

## License

MIT
