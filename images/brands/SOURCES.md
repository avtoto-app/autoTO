# Brand logo sources

The following SVG files were copied without redrawing or approximating the logo artwork from the `logos/` directory of:

- Source collection: https://github.com/diegojasso/car-logos-SVG
- Source collection README states that its SVG logos are sourced from Wikimedia Commons.
- The collection's `data.json` maps each manufacturer to its corresponding SVG file.

Local files:
- `bmw.svg`
- `mercedes-benz.svg`
- `mazda.svg`
- `aston-martin.svg`
- `kia.svg` (its source provenance is not established by the collection listed above)
- `hyundai.svg` (official emblem path extracted from the source SVG; blue wordmark intentionally omitted)

The logos are trademarks of their respective manufacturers. The source collection's code/data license does not replace the terms applicable to each trademark or logo.


## Visual treatment rule for AutoTO

- Preserve every manufacturer's official logo artwork, proportions, lettering, and paths. Never redraw or approximate a logo.
- If the official logo is monochrome, render its existing artwork with the shared silver-chrome SVG gradient (metallic highlights and darker reflections), not flat white.
- If the official logo is natively colored, retain its original brand colors without applying the chrome treatment.
- Current local classification: Aston Martin, Kia, Mazda, and Hyundai use the chrome finish; Mercedes-Benz already contains metallic silver/graphite gradients; BMW retains its official blue, white, and grey colors.
- Apply this rule to every new logo added to the app.
