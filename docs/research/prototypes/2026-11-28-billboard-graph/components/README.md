# Offline shadcn/ui components

The TSX files in this directory are unmodified MIT-licensed registry sources from
[shadcn/ui New York v4](https://ui.shadcn.com/r/styles/new-york-v4/button.json).
For each of `button`, `badge`, `input`, `native-select`, `card` and `sheet`, the source is
`https://ui.shadcn.com/r/styles/new-york-v4/<name>.json`, field `files[0].content`.
The project's `cn` alias points at `utils.js`.

`registry.tsx` selects component variants. When changing the registry or Tailwind
theme, run `npm ci` in the prototype directory, then `node components/generate.mjs`.
This server-renders the components and compiles their Tailwind utilities into
`registry.json` and `utilities.css`. Keep these generated files with the sources.
The normal offline build (`node build.mjs`) uses these precompiled assets and
does not require React, npm installation, or a CDN on the reader's machine.

`render.js` forwards component slots, classes and variants to the list, Graph,
drawer and full-page DOM. NativeSelect also renders the registry wrapper and icon.
Native interactive elements retain their existing handlers and focus behavior.
`github.css` supplies shared GitHub Issues theme adjustments.

The drawer retains the native dialog's existing `show()` / `showModal()`, focus,
escape and split-pane behavior. Its issue heading uses SheetHeader and SheetTitle.
The issue body and comments use Card, CardHeader and CardContent. Graph nodes
use Card and CardTitle on the original focusable buttons. Diagram layout owns
their 240 ¡Á 128 px boxes, internal padding and the three-line title clamp.
