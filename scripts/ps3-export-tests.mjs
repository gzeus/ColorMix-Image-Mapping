// Run: node scripts/ps3-export-tests.mjs [path/to/PrusaSlicer.exe]
// An optional alpha15 binary verifies actual import/re-export in an isolated data directory.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import JSZip from 'jszip';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const output = resolve('node_modules/.tmp/ps3-export-tests');
await mkdir(output, { recursive: true });
await build({ entryPoints: ['src/lib/export/export3mf.ts', 'src/lib/export/prusaProjectTemplate.ts', 'src/lib/colorMix.ts', 'src/lib/colorUtils.ts', 'src/lib/geometry/prusaPaint.ts', 'src/lib/geometry/readPrusaPaint.ts'], outbase: 'src/lib', outdir: output, bundle: true, packages: 'external', platform: 'node', format: 'esm' });
const { export3mf } = await import(pathToFileURL(resolve(output, 'export/export3mf.js')));
const { buildColorMixPalette } = await import(pathToFileURL(resolve(output, 'colorMix.js')));
const { makePaletteColor } = await import(pathToFileURL(resolve(output, 'colorUtils.js')));
const { encodePrusaTriangleState } = await import(pathToFileURL(resolve(output, 'geometry/prusaPaint.js')));
const { readPaintTree } = await import(pathToFileURL(resolve(output, 'geometry/readPrusaPaint.js')));
const { bundledProjectTemplates, readProjectTemplate } = await import(pathToFileURL(resolve(output, 'export/prusaProjectTemplate.js')));
let exported;
const originalDocument = globalThis.document;
const originalFileReader = globalThis.FileReader;
const originalCreateURL = URL.createObjectURL;
const originalRevokeURL = URL.revokeObjectURL;
globalThis.document = { createElement: tag => tag === 'canvas' ? { getContext: () => null } : { click() {} } };
globalThis.FileReader = class {
  readAsArrayBuffer(blob) { blob.arrayBuffer().then(result => { this.result = result; this.onload({ target: this }); }); }
};
URL.createObjectURL = blob => { exported = blob; return 'blob:export-test'; };
URL.revokeObjectURL = () => {};
const colors = ['#009BC3', '#C9378C', '#F6B921', '#FFFFFF', '#252E2E', '#FF0000', '#0000FF', '#00FF00'];
const vertices = [0,0,0, 10,0,0, 0,0,10, 0,10,0];
const faces = [[0,2,1], [0,1,3], [1,2,3], [2,0,3]];
const fixtures = [];
for (const count of [2, 4, 5, 6, 8]) {
  const materials = buildColorMixPalette(colors.slice(0, count).map((hex, i) => makePaletteColor(hex, i)));
  fixtures.push({ name: `colormix-${count}`, physical: count, materials, indices: [0, count - 1, count, materials.length - 1] });
  fixtures.push({ name: `native-colormix-${count}`, physical: count, materials, indices: [0, count - 1, count, materials.length - 1], native: true });
}
for (const fixture of fixtures.filter(f => f.physical === 5)) fixtures.push({...fixture,name:fixture.name+'-indx',target:8});
for (const count of [1, 4, 8, 16]) {
  const materials = Array.from({ length: count }, (_, i) => makePaletteColor(colors[i % colors.length], i));
  fixtures.push({ name: `plain-${count}`, physical: Math.max(2, count), materials, indices: [0, count - 1, 0, count - 1] });
}
for (const ids of [[17,45,255], [3,17,255]]) {
  const physical = [0,1].map(i => ({ ...makePaletteColor(colors[i], i), extruderId:i+1 }));
  const virtual = ids.map((id, i) => ({ id, color:colors[i+2], kind:'fullspectrum', components:[{extruder:1,ratio:0.5},{extruder:2,ratio:0.5}] }));
  const setup = { physicalExtruders:physical, fullSpectrum:JSON.stringify({ version:1, physical_extruders:physical.map(m => ({id:m.extruderId,color:m.hex.toUpperCase()})), virtual_extruders:virtual }) };
  const materials = [...physical, ...virtual.map((v, i) => ({...makePaletteColor(v.color, i+2), extruderId:v.id, components:v.components}))];
  fixtures.push({name:`imported-${ids[0]}`,physical:2,materials,indices:[0,1,2,4],native:true,setup});
}
function trianglePaint(xml) { return [...xml.matchAll(/mmu_segmentation="([^"]*)"/g)].map(m => m[1]); }
function leaves(tree) { return tree.split ? tree.children.flatMap(leaves) : [tree.state]; }
try {
  for (const fixture of fixtures) {
    const mesh = {
      name: `${fixture.name} & "escaped"`, vertices, materials: fixture.materials,
      extruderSetup:fixture.setup,
      triangles: faces.map(([a,b,c], i) => ({ a,b,c,materialIndex:fixture.indices[i] })),
    };
    if (fixture.native) {
      const text = fixture.indices.map(i => encodePrusaTriangleState(fixture.materials[i].extruderId ?? i+1)).join('') + '3';
      mesh.triangles.forEach(face => { face.prusaPaint = text; });
    }
    const sourceSnapshot = JSON.stringify(mesh);
    // Regression: the object/volume range must describe the repaired output, not the input.
    mesh.triangles.push({a:0,b:0,c:1,materialIndex:0});
    await export3mf(mesh, fixture.name + '.3mf');
    const neutral = await JSZip.loadAsync(await exported.arrayBuffer());
    assert(!neutral.file('Metadata/Slic3r_PE.config') && !neutral.file('Metadata/PrusaSlicer3_project.json'), 'Default export must not include any printer or filament presets');
    const neutralSpectrum = JSON.parse(await neutral.file('Metadata/Prusa_Slicer_full_spectrum.json').async('string'));
    assert.equal(neutralSpectrum.physical_extruders.length, fixture.physical, 'Default export must not add physical slots');
    if (fixture.setup) assert.equal(await neutral.file('Metadata/Prusa_Slicer_full_spectrum.json').async('string'), fixture.setup.fullSpectrum, 'Default export must preserve imported metadata exactly');
    if (fixture.physical > 8) {
      await assert.rejects(export3mf(mesh, 'too-many.3mf', {template:bundledProjectTemplates.indx8}), /needs 16 physical filaments/);
      continue;
    }
    const template = (fixture.target ?? fixture.physical) <= 5 ? bundledProjectTemplates.xl5 : bundledProjectTemplates.indx8;
    await export3mf(mesh, fixture.name + '.3mf', {template});
    mesh.triangles.pop();
    assert.equal(JSON.stringify(mesh), sourceSnapshot, 'Export must not mutate source painting or extruders');
    const bytes = Buffer.from(await exported.arrayBuffer());
    const path = resolve(output, fixture.name + '.3mf');
    await writeFile(path, bytes);
    const zip = await JSZip.loadAsync(bytes);
    const model = await zip.file('3D/3dmodel.model').async('string');
    const spectrum = JSON.parse(await zip.file('Metadata/Prusa_Slicer_full_spectrum.json').async('string'));
    assert.equal(trianglePaint(model).length, 4);
    const capacity = template.slots;
    assert.equal(spectrum.physical_extruders.length, capacity);
    const config = await zip.file('Metadata/Slic3r_PE.config').async('string');
    const objectConfig = await zip.file('Metadata/Slic3r_PE_model.config').async('string');
    assert(!model.includes('name="Application"'), 'Application tag must not bypass alpha15 legacy painting loader');
    assert(model.includes('name="slic3rpe:Version3mf">1<'));
    assert(model.includes('ColorMix Image Mapper'));
    assert(objectConfig.includes('lastid="3"'));
    assert(objectConfig.includes('&amp; &quot;escaped&quot;'));
    assert.equal(config.match(/; nozzle_diameter = ([^\r\n]*)/)[1].split(',').length, capacity);
    assert.equal(config.match(/; filament_colour = ([^\r\n]*)/)[1], template.config.match(/; filament_colour = ([^\r\n]*)/)[1], 'Filament preset colors must not be overwritten');
    assert.deepEqual(config.match(/; extruder_colour = ([^\r\n]*)/)[1].split(';'), spectrum.physical_extruders.map(e => e.color));
    const sourceMixes = fixture.materials.slice(fixture.physical).filter(m => m.components);
    for (let i = 0; i < sourceMixes.length; i++) {
      assert.equal(spectrum.virtual_extruders[i].id, fixture.setup ? (sourceMixes[i].extruderId <= capacity ? 6 : sourceMixes[i].extruderId) : capacity + i + 1);
      assert.deepEqual(spectrum.virtual_extruders[i].components, sourceMixes[i].components);
    }
    if (fixture.native) {
      const expected = fixture.indices.map(i => {
        const id = fixture.materials[i].extruderId ?? i+1;
        if (fixture.setup) return id <= fixture.physical || id > capacity ? id : 6;
        return id <= fixture.physical ? id : id + capacity - fixture.physical;
      });
      for (const text of trianglePaint(model)) assert.deepEqual(leaves(readPaintTree(text)), expected, 'Native subtree colors must follow the remapped recipe IDs');
    }
    if (process.argv[2]) {
      const target = resolve(output, fixture.name + '-ps3.3mf');
      const run = spawnSync(process.argv[2], ['--datadir', resolve(output, 'ps3-data'), '--no-single-instance', '--export-3mf', '--output', target, path], { encoding: 'utf8', timeout: 60000 });
      await writeFile(resolve(output, fixture.name + '-ps3.log'), (run.stdout ?? '') + (run.stderr ?? ''));
      assert.equal(run.status, 0, `${fixture.name}: PS3 CLI failed: ${(run.stdout ?? '').slice(-1500)} ${(run.stderr ?? '')}`);
      const ps3 = await JSZip.loadAsync(await readFile(target));
      const actual = JSON.parse(await ps3.file('Metadata/PrusaSlicer3_project.json').async('string')).config_containers[0];
      if (fixture.name === 'native-colormix-5' || fixture.name === 'native-colormix-5-indx') {
        const nativeZip = await JSZip.loadAsync(await readFile(target));
        const templateData = JSON.parse(await nativeZip.file('Metadata/PrusaSlicer3_project.json').async('string'));
        const temperatures = Array.from({length:capacity}, (_,i)=>191+i);
        templateData.config_containers[0].configuration.filament_settings.temperature = temperatures;
        templateData.config_containers[0].configuration.print_settings.layer_height = 0.23;
        templateData.objects = [];
        nativeZip.remove('3D/3dmodel.model');
        nativeZip.remove('Metadata/Slic3r_facets_annotation.json');
        nativeZip.file('Metadata/PrusaSlicer3_project.json', JSON.stringify(templateData));
        const nativeFile = new File([await nativeZip.generateAsync({type:'uint8array'})], 'my-ps3.3mf');
        const uploaded = await readProjectTemplate(nativeFile);
        assert.equal(uploaded.format, 'native');
        const snapshot = JSON.stringify(uploaded);
        await export3mf(mesh, 'native-merged.3mf', {template:uploaded});
        assert.equal(JSON.stringify(uploaded), snapshot, 'Template must remain unchanged after export');
        const nativeBytes = Buffer.from(await exported.arrayBuffer());
        const merged = await JSZip.loadAsync(nativeBytes);
        const mergedData = JSON.parse(await merged.file('Metadata/PrusaSlicer3_project.json').async('string'));
        assert.deepEqual(mergedData.config_containers[0].preset, templateData.config_containers[0].preset, 'Preserve every template preset');
        for (const key of ['filament_settings','printer_settings','print_settings']) assert.deepEqual(mergedData.config_containers[0].configuration[key], templateData.config_containers[0].configuration[key], 'Preserve '+key);
        assert(!merged.file('Metadata/Slic3r_PE.config'), 'Native template must not inject a legacy profile');
        const nativePath = resolve(output, 'native-merged.3mf'), roundtrip = resolve(output, 'native-merged-ps3.3mf');
        await writeFile(nativePath, nativeBytes);
        const nativeRun = spawnSync(process.argv[2], ['--datadir',resolve(output,'ps3-data'),'--no-single-instance','--export-3mf','--output',roundtrip,nativePath],{encoding:'utf8',timeout:60000});
        assert.equal(nativeRun.status, 0, 'Actual PS3 must load the native template merge: '+nativeRun.stdout+nativeRun.stderr);
        const nativeOutput = await JSZip.loadAsync(await readFile(roundtrip));
        const nativeResult = JSON.parse(await nativeOutput.file('Metadata/PrusaSlicer3_project.json').async('string')).config_containers[0];
        assert.deepEqual(nativeResult.configuration.filament_settings.temperature, temperatures);
        assert.equal(nativeResult.configuration.print_settings.layer_height, 0.23);
        assert.deepEqual(nativeResult.virtual_extruders.map(v=>[v.id,v.color]), spectrum.virtual_extruders.map(v=>[v.id,v.color]), 'Native template merge preserves mixing IDs and colors');
        const nativeAnnotations = JSON.parse(await nativeOutput.file('Metadata/Slic3r_facets_annotation.json').async('string'));
        assert.deepEqual(nativeAnnotations[0].mmSegmentationFacets.map(p=>p.dividing), trianglePaint(model));
        await writeFile(resolve(output,fixture.target === 8 ? 'uploaded-template-indx.3mf' : 'uploaded-template.3mf'),Buffer.from(await nativeFile.arrayBuffer()));
        console.log('PASS uploaded native PS3 template: preset/filament/print settings preserved, original models replaced, actual alpha15 paint roundtrip');
      }
      assert.equal(actual.preset.hw_config.tool_count, capacity);
      assert.deepEqual(actual.configuration.project_settings.extruder_colour, spectrum.physical_extruders.map(e => e.color));
      assert.equal(actual.virtual_extruders.length, spectrum.virtual_extruders.length);
      for (let i = 0; i < spectrum.virtual_extruders.length; i++) {
        const recipe = spectrum.virtual_extruders[i], imported = actual.virtual_extruders[i];
        assert.deepEqual([imported.id, imported.color, imported.kind], [recipe.id, recipe.color, recipe.kind]);
        assert.deepEqual(imported.components.map(c => c.extruder), recipe.components.map(c => c.extruder));
        // PS3 stores recipes in integer percentages (thirds become 33/33/34).
        imported.components.forEach((c, j) => assert(Math.abs(c.ratio - recipe.components[j].ratio) < 0.010001));
        assert(Math.abs(imported.components.reduce((sum, c) => sum + c.ratio, 0) - 1) < 1e-8);
      }
      // PS3 stores version-2 paint in the annotation JSON rather than XML attributes.
      const annotations = JSON.parse(await ps3.file('Metadata/Slic3r_facets_annotation.json').async('string'));
      const paint = annotations.flatMap(a => a.mmSegmentationFacets ?? []).sort((a,b) => a.triangle - b.triangle);
      assert.deepEqual(paint.map(p => p.dividing), trianglePaint(model), `${fixture.name}: PS3 must preserve all triangle painting`);
    }
    console.log(`PASS ${fixture.name}: ${capacity}-slot project, painting and recipes${process.argv[2] ? ', actual PS3 alpha15 round-trip' : ''}`);
  }
  console.log('PASS: repaired volume bounds, escaped names, configuration colors and printer-neutral defaults and explicit template capacity checks');
} finally {
  globalThis.document = originalDocument;
  globalThis.FileReader = originalFileReader;
  URL.createObjectURL = originalCreateURL;
  URL.revokeObjectURL = originalRevokeURL;
}
