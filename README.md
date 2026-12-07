# 3D Image Mapper

A client-side Vite + React app for mapping uploaded images onto procedural shapes or imported STL, 3MF, and OBJ models for multicolor printing. The image is sampled onto generated geometry, quantized into a small material palette, assigned per triangle, previewed with three.js, and exported as a face-material-colored 3MF.

## Run Locally

```bash
npm install
npm run dev
```

## What It Does

- Upload PNG, JPG, or WebP images.
- Map the image around a cylinder or procedural vase, or onto a plane or arc.
- Import custom STL, 3MF, or OBJ geometry, scale it uniformly, and rotate it.
- Project onto visible surfaces from a chosen view or wrap around the vertical axis.
- Bake multiple image placements onto a custom model with one shared filament palette, and export the current composition or the last baked result.
- Control stretch/contain/cover fit, scale, offsets, horizontal mirror, and horizontal repeat.
- Quantize to 2, 3, 4, 5, 8, or 16 colors.
- Edit the palette directly or use a manual filament palette.
- Optionally displace the outside wall by image brightness.
- Preview the result in 3D with orbit controls and view presets.
- Export a 3MF archive with `/3D/3dmodel.model`, `[Content_Types].xml`, `_rels/.rels`, material colors, and PrusaSlicer-oriented metadata.
- Open the same 3MF in EasyPrint or desktop PrusaSlicer, with upload progress and cancellation.

## Open in EasyPrint or PrusaSlicer

The export panel offers **Export 3MF**, **Open in EasyPrint**, and, on desktop systems, **Open in PrusaSlicer**. All three use the same export detail, cleanup, selected current/baked result, native painting, and ColorMix metadata. The slicer actions upload the generated 3MF directly to Prusa's anonymous import service; no application backend or API key is required. **Export 3MF** remains a local download and sends no file to Prusa.

EasyPrint opens in a new tab, keeping this app open. Because browsers only allow new tabs right after a click, the tab is opened immediately with a placeholder and redirected to EasyPrint when the upload finishes; it is closed again if the upload is cancelled or fails. Upload progress is shown in a pop-up dialog, which also keeps a **Continue to EasyPrint** button as a fallback. EasyPrint may ask the user to sign in. The desktop action invokes `prusaslicer://` and requires an installed PrusaSlicer with its URL handler registered; accept the browser's prompt to launch it. This action is hidden on Android and iOS, including iPads reporting a desktop user agent.

Uploads have a 100 MB limit. **Cancel upload** in the dialog (or Esc) aborts an active upload or export preparation; if packaging is already running, its result is discarded before uploading. The returned handoff links work for 30 minutes. Errors leave the current project open so the user can retry or download locally. The source name is **ColorMix Image Mapper**; HTTPS deployments also send the app URL without query parameters or fragments as attribution. A clickable return link in EasyPrint requires Prusa to allow-list the app's URL prefix.

The upload preserves the archive's painting and filament metadata. Interpretation of those features depends on the destination slicer's support; verify the filament assignments and painting there before printing. See the [Prusa import documentation](https://slicer.printables.com/developers/import).

## Image Mapping

The outer side surface uses angular coordinate `u` and height coordinate `v`. Triangle material assignment samples the mapped image at the triangle center. Inner walls, rim, and bottom use the last palette color as the inside/base material.

## Custom Models

Under **Shape > Model source**, choose **Custom STL / 3MF / OBJ (EXPERIMENTAL)** and load a model. You can also drop a model and an image into the app. Models are visible before loading an image.

- Set **Scale %** or any dimension; proportions stay locked. Rotate X/Y/Z in 90-degree steps to choose the printing orientation. The model is centered and placed on the bed.
- Choose **Camera > Orthographic / Perspective** in the preview toolbar. Switching cameras preserves the orbit direction, target, and apparent size without regenerating geometry. Both camera types support orbit, zoom, pan, resizing, and the Front/Side/Top/Reset presets.
- In **Place image from a view**, click **Project from view** to enter placement mode; the same button becomes **Apply**. Projection calculations pause and the current model/paint stays frozen. The source image appears directly on its surfaces as a GPU overlay with **30% transparency**. Orbit or use Front/Side/Top to choose a direction, **Move image** to drag, **Image size** or Image settings to resize/offset/mirror, and **Image angle** to rotate. You can replace the image while placing it. These changes update only the overlay until **Apply** starts one projection calculation. The applied placement then stays fixed as the camera moves. **Cancel placement** or Escape restores the previous image/placement and mesh without calculating; undo treats the applied placement as one change. Baking/export and model/filament changes are disabled while positioning.
- **Visible surfaces only** prevents projection through foreground geometry and leaves surfaces beyond a 75-degree facing angle unpainted. Turning it off projects through the whole model.
- **Wrap around vertical axis** maps angle to image X and height to image Y. Rotate the model to change its wrapping axis. Image offsets move the artwork/seam; horizontal repetition is optional.
- **Inside / unpainted** selects the base color, including transparent image areas. **Shape shading** helps inspect geometry but only affects the preview lighting, not exported colors. It is automatically used before an image is loaded.
- **Standard / Fine** controls interactive paint sampling, with a 400,000-triangle refinement budget. Larger imported meshes retain all source triangles; use export detail to add finer paint sampling above that count. Refinement concentrates on the projected image and its color/footprint boundaries, spending the remaining budget on the highest-priority shared-edge splits instead of abandoning an entire pass. It preserves the original surface and watertight shared edges.
- **Color storage** defaults to **PrusaSlicer paint ? original mesh**. Each original face carries recursive `mmu_segmentation` paint data; the exported geometry keeps the original face count. Uniform paint branches are collapsed. Choose **Subdivided mesh ? legacy** to retain the previous export method.
- **Extra paint detail on export** (or **Triangulate detail on export** in legacy mode) enables **2x / 4x finer** sampling and an independent **1 million / 2 million** sampling budget. Each temporary paint region is resampled from the image, rather than inheriting a coarse face's color. Extra detail is relative to Standard/Fine and is constrained by the selected budget; higher settings do not guarantee printable detail beyond the printer's resolution.
- **Clean small color islands** uses **Max island mm?** for imported models (default 0.05 mm?). It merges small islands into larger neighboring colors by shared boundary length, without crossing the image/visibility mask. Small lettering can also be removed, so keep the threshold low. Simple shapes retain the original triangle-count cleanup setting.
- **Preview export** prepares and displays the exact refined/cleaned paint used by the next export. Changes to the image, model, palette, or export options invalidate that prepared result. Export preparation runs in a separate worker and can be cancelled; final 3MF packaging is not cancellable. The ordinary preview remains lighter. Relief remains available for simple shapes.

### Importing existing MMU painting

Loading a compatible painted 3MF asks: **The 3MF file includes multimaterial painting. Do you want to import it?** Accept to show the existing whole-face and sub-triangle paint immediately, with its physical colors and exact virtual extruder IDs, colors, and mixing recipes. Decline to load blank geometry. The importer reads ordinary PrusaSlicer extruder colors from `Metadata/Slic3r_PE.config` and ColorMix recipes from `Metadata/Prusa_Slicer_full_spectrum.json`; object/volume extruder assignments supply the color for unpainted regions.

Imported painting forms the base for subsequent image projections and bakes. The original mesh remains intact, and native paint export retains the extruder setup. **Export last baked texture** exports the imported painting until you bake another texture. The palette and native color-storage mode stay locked while imported paint is present; **Clear all painting** removes it and any added bakes, and undo restores them.

Supported imports use PrusaSlicer painting versions up to 2, physical extruders, and fixed-ratio full-spectrum virtual extruders. Invalid paint, missing extruder definitions, unsupported recipes (including height-gradient extruders), or more than 2 million paint regions produce an explanation and fall back to blank geometry. The source-geometry and file-size limits still apply. Paint is decoded for rendering and further projection without expanding the exported geometry. Mirrored build instances retain their color regions while correcting winding. This imports paint and colors, not printer profiles, supports, toolpaths, or source image layers.

### Baking multiple images

In the custom model's projection toolbar, click **Bake current texture** to commit the current image placement on top of all earlier bakes. Baking uses the current export detail and cleanup settings. Then load another image, or orbit and use **Project from view** to place the same logo on another side. Adjusting placement activates the image again; the bake button stays disabled until there is an active placement. Newer images cover older paint only inside their footprint and visibility mask. Transparent pixels preserve the underlying paint; partial transparency blends with it.

All placements share the project's filament scheme, color palette, and unpainted color. These controls lock after the first bake, including automatic palette quantization. **Clear baked textures** unlocks them. Undo restores placements and images; replacing the model or resetting settings starts a fresh stack. Baked placements stay attached when the model is scaled or rotated. There is no fixed image-count limit, but memory and processing time increase with the number and size of images, and the sampling budget is shared across the composition.

**Export content** offers **Export current preview** (all bakes plus the active image, using the selected export detail/cleanup) or **Export last baked texture** (the complete project as of the last bake, excluding subsequent image, geometry, and export-setting changes). **Preview export** displays the selected result. The latest baked mesh is cached in browser memory; earlier full meshes are not kept in undo history. Immutable image pixels and placement settings are retained for resampling and undo, and repeated placements of the same processed image share pixel data. If undo restores an older bake, its stored settings allow the cache to be rebuilt. This cache lasts for the current tab session only: reload closes the project, so export a 3MF to keep the printable result. Reimporting that 3MF can restore its PrusaSlicer painting and extruders, but not the original editable image layers.

STL supports ASCII and binary encoding. STL/OBJ coordinates are interpreted as millimeters with Z up; use scaling and rotation to correct other conventions. 3MF import reads declared units, build/component transforms, and referenced model parts. Compatible PrusaSlicer painting and extruders can be imported on request; other textures and printer/slicing settings are not imported. Multiple build items are retained together as one exported mesh; this is not a slicer-project editor. Imports are limited to 80 MB and 800,000 source triangles. Native paint exports keep that source geometry; legacy exports may contain up to 2 million geometry triangles and need simplification before reimport. Open/non-manifold geometry is reported, not automatically repaired.

Native paint keeps the model geometry small, but temporary render/sampling triangles and PrusaSlicer paint trees still consume memory. It does not provide unlimited color resolution. Very small image features may be lost at the triangle limit; cylindrical projection distorts complex appendages and end faces. Printed ColorMix appearance still depends on layer height, filament, and surface orientation.

## Validation

`npm run build` checks TypeScript and the production bundle. `scripts/custom-model-browser-tests.mjs` exercises import formats, 3MF units/assemblies, mesh refinement, occlusion, the React/worker workflow, dragging, export metadata and geometry roundtripping, partial-budget refinement, area-based cleanup, export cancellation/preview, and returning to simple shapes. It requires Vite at `http://127.0.0.1:5173` and a local Chromium browser with remote debugging on port 9223. Run it with `node scripts/custom-model-browser-tests.mjs`. If present, the repository's Benchbin and Gecko 3MF files are also tested. Screenshots go to `node_modules/.tmp/`. With the same server/browser running and the repository Benchy file present, `node scripts/benchy-detail-benchmark.mjs` compares preview/export triangle counts, processing time, and image-boundary overshoot on the actual Benchy geometry. Add `--paint --package` to verify native paint on the Benchy and save `node_modules/.tmp/benchy-native-paint.3mf`, or `--high --package` to exercise legacy 4x / 2-million-triangle export. Browser downloads are suppressed during these tests.

For camera and deferred placement, run `node scripts/projection-placement-browser-tests.mjs` with the same server/browser setup. It checks rendered overlay colors, orientation, 30% transparency, camera switching, zero worker and mesh updates while positioning, one calculation on Apply, undo, and cancel.

For painted 3MF import, first run the native paint browser test below to create its fixture, then `node scripts/imported-paint-browser-tests.mjs`. It covers actual accept/decline dialogs, physical and sparse virtual IDs, inherited volume colors, mirrored subtrees, overlay projection, fallback handling, and export/reimport.

For layered painting, run `node scripts/baked-textures-browser-tests.mjs` with the same Vite/browser setup. It checks multi-view compositing, transparency and overlap, transforms, native/legacy parity, many layers, palette locking, undo, and real 3MF exports of cached versus current paint.

For native paint, run `node scripts/native-paint-browser-tests.mjs`, then `python scripts/native-paint-cli-tests.py`. The latter uses an isolated PrusaSlicer data directory and requires PrusaSlicer 2.9.6 (override the executable with `PRUSA_SLICER`). It verifies preservation of the original 12-face fixture and its exact paint strings through PrusaSlicer, then slices it and checks all five ColorMix tools are used. The browser test checks extended material states, all subdivision headers, and decoded color placement against the rendered preview.

## 3MF Compatibility

The exporter follows the sibling Color Mix Shading app's PrusaSlicer strategy, writing `slic3rpe:mmu_segmentation` triangle attributes and `Metadata/Prusa_Slicer_full_spectrum.json` with virtual material recipes. It also includes a model thumbnail. Native sub-triangle paint uses the same attribute with a recursive subdivision tree instead of a single material state. The independent encoder follows the [PrusaSlicer 2.9.6 serialization and subdivision format](https://github.com/prusa3d/PrusaSlicer/blob/version_2.9.6/src/libslic3r/TriangleSelector.cpp) and [3MF hex serialization](https://github.com/prusa3d/PrusaSlicer/blob/version_2.9.6/src/libslic3r/Model.cpp). The app renders a temporary colored surface for preview; it exports the original geometric mesh plus paint annotations. A generic texture preview alone is not the exported color representation. Import also follows the [PrusaSlicer 3MF metadata layout](https://github.com/prusa3d/PrusaSlicer/blob/version_2.9.6/src/libslic3r/Format/3mf.cpp) and [full-spectrum extruder format](https://github.com/prusa3d/PrusaSlicer/blob/version_2.9.6/src/libslic3r/Feature/FullSpectrum/VirtualExtruder.cpp).

The exporter writes PrusaSlicer `slic3rpe:mmu_segmentation` triangle painting, `Metadata/Prusa_Slicer_full_spectrum.json` mixing recipes, and the legacy project files `Metadata/Slic3r_PE.config` and `Metadata/Slic3r_PE_model.config`. The volume range describes the final repaired triangle list.

The default **Printer-neutral ? PS2.9.7** export contains no printer, print or filament presets. Physical slots, imported extruder IDs and ColorMix recipes stay unchanged. It does not silently select an XL, change temperatures, or add unused physical filaments. PS3 alpha15 cannot reliably load ColorMix recipes from this neutral format using its current defaults.

For PS3, open **Advanced ? 3MF export mode ? PrusaSlicer 3 ? printer project** and select a printer template. This mode is explicit and applies to local downloads, EasyPrint and desktop PrusaSlicer handoffs. The normal mode stays the default after a reload.

- Bundled templates: **Prusa XL, five 0.4 mm tools** and **Prusa CORE One INDX, eight HF 0.4 mm tools**. These use the existing supplied reference profiles; review the template's slicing settings for your machine.
- **Upload my PrusaSlicer project** accepts a native PS3 project or a recognized legacy PS2.9 FFF project. Save a separate project for each printer, with the desired print and filament presets. Empty projects are ideal; only settings are extracted if a project also contains models. Existing models, painting, source paths, connected-printer links and toolpaths are not copied.
- Native PS3 templates retain their printer, print and filament configuration and preset metadata. Only the new model, project display colors and virtual mixing recipes are replaced. Legacy templates retain their print/filament settings and use the PS3 legacy importer. Advanced exports are centered on the selected template's bed.
- Painting and virtual extruder IDs are remapped together to the selected printer's filament-slot count, including native sub-triangle painting and imported sparse IDs. The source model and template remain unchanged. A template with too few slots produces an explanation rather than dropping colors or changing printers.
- Custom templates stay in memory for the current tab. To expand the bundled printer list, add a named template to `bundledProjectTemplates` in `src/lib/export/prusaProjectTemplate.ts` using a supplied and verified project profile. Do not select or substitute a template automatically.

Run `npm run test:export` for archive regression checks, or `npm run test:export -- "path/to/PrusaSlicer.exe"` to verify actual alpha15 project roundtrips. The optional CLI checks also verify uploaded native templates and preservation of custom temperature and layer-height values. Run `node scripts/project-template-browser-tests.mjs` after the CLI suite with Vite on port 5173 and headless Chrome CDP on port 9223 to test the Advanced controls and uploaded-project workflow.

## Known Limitations

- No dithering; procedural shapes support triangle-count color island cleanup.
- Procedural meshes and model file parsing run on the main thread; custom projection/refinement runs in a worker.
- Vase normals are approximate.
- Filament color matching uses RGB distance.
- PrusaSlicer behavior should be tested against target versions and MMU workflows.

## Roadmap

- Region selection for image placements.
- Region cleanup / island removal.
- Lab color matching.
- Real filament preset library.
- Curved plaque, lampshade, and ornament shapes.
- Better PrusaSlicer compatibility testing.
