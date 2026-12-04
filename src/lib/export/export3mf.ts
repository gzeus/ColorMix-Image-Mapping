import { encodePrusaTriangleState } from '../geometry/prusaPaint';
import { remapPaintTree } from '../geometry/readPrusaPaint';
import JSZip from 'jszip';
import type { MeshData } from '../geometry/meshTypes';
import type { ProjectTemplate, ProjectExportOptions } from './prusaProjectTemplate';

const MODEL_CONTENT_TYPE = 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml';
const START_PART_RELATIONSHIP = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
const CORE_NAMESPACE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
const PRUSA_NAMESPACE = 'http://schemas.slic3r.org/3mf/2017/06';
const BED_CENTER_X_MM = 180;
const BED_CENTER_Y_MM = 180;
const THUMBNAIL_PATH = 'Metadata/Thumbnail.png';

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function repairMeshForExport(mesh: MeshData): MeshData {
  const vertexMap = new Map<string, number>();
  const vertices: number[] = [];
  const remap: number[] = [];
  const precision = 100000;

  for (let i = 0; i < mesh.vertices.length; i += 3) {
    const x = Math.round(mesh.vertices[i] * precision) / precision;
    const y = Math.round(mesh.vertices[i + 1] * precision) / precision;
    const z = Math.round(mesh.vertices[i + 2] * precision) / precision;
    // Imported parts are already indexed. Do not fuse touching but separate shells.
    const key = mesh.preserveTopology ? `${i / 3}` : `${x},${y},${z}`;
    let nextIndex = vertexMap.get(key);
    if (nextIndex === undefined) {
      nextIndex = vertices.length / 3;
      vertexMap.set(key, nextIndex);
      vertices.push(x, y, z);
    }
    remap[i / 3] = nextIndex;
  }

  const triangleKeys = new Set<string>();
  const triangles: MeshData['triangles'] = [];
  mesh.triangles.forEach((triangle) => {
    const a = remap[triangle.a];
    const b = remap[triangle.b];
    const c = remap[triangle.c];
    if (a === b || b === c || a === c) {
      return;
    }
    const sorted = [a, b, c].sort((left, right) => left - right).join(',');
    if (triangleKeys.has(sorted)) {
      return;
    }
    triangleKeys.add(sorted);
    triangles.push({ ...triangle, a, b, c });
  });

  return { ...mesh, vertices, triangles };
}

function contentTypesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />
  <Default Extension="model" ContentType="${MODEL_CONTENT_TYPE}" />
  <Default Extension="png" ContentType="image/png" />
  <Default Extension="json" ContentType="application/json" />
  <Default Extension="config" ContentType="application/octet-stream" />
</Types>`;
}

function relsXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="${START_PART_RELATIONSHIP}" />
  <Relationship Target="/${THUMBNAIL_PATH}" Id="rel1" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail" />
</Relationships>`;
}

function getColorMixPhysicalCount(mesh: MeshData): number | null {
  const hasVirtualRecipes = mesh.materials.some((material) => (material.components?.length ?? 0) > 1);
  if (!hasVirtualRecipes) {
    return null;
  }
  return Math.max(2, ...mesh.materials.flatMap((material) => material.components?.map((component) => component.extruder) ?? []));
}

function prusaLayout(mesh: MeshData, template?: ProjectTemplate) {
  const colorMixPhysicalCount = getColorMixPhysicalCount(mesh);
  const usedMaterialCount = (mesh.paintPreview?.triangles ?? mesh.triangles).reduce((count, face) => Math.max(count, face.materialIndex + 1), 1);
  const sourcePhysicalCount = mesh.extruderSetup?.physicalExtruders.length ?? colorMixPhysicalCount ?? Math.max(2, usedMaterialCount);
  const physicalCount = template?.slots ?? sourcePhysicalCount;
  if (physicalCount < sourcePhysicalCount) throw new Error(`This model needs ${sourcePhysicalCount} physical filaments, but ${template?.name} has ${physicalCount} slots. Choose a larger printer template or use fewer source filaments.`);
  const idMap = new Map<number, number>();
  if (mesh.extruderSetup && physicalCount !== sourcePhysicalCount) {
    // Imported virtual IDs may be sparse. Keep existing IDs whenever they do
    // not collide with the padded physical slots (including IDs near 255).
    const spectrum = JSON.parse(mesh.extruderSetup.fullSpectrum) as { virtual_extruders: Array<{ id: number }> };
    const reserved = new Set(spectrum.virtual_extruders.filter(e => e.id > physicalCount).map(e => e.id));
    let next = physicalCount + 1;
    for (const entry of spectrum.virtual_extruders) {
      if (entry.id > physicalCount) continue;
      while (reserved.has(next)) next++;
      if (next > 255) throw new Error('No free PrusaSlicer extruder IDs remain after adding physical tool slots.');
      idMap.set(entry.id, next);
      reserved.add(next++);
    }
  } else if (!mesh.extruderSetup && colorMixPhysicalCount !== null && physicalCount !== sourcePhysicalCount) {
    mesh.materials.slice(sourcePhysicalCount).forEach((_, offset) => idMap.set(sourcePhysicalCount + offset + 1, physicalCount + offset + 1));
  }
  return { colorMixPhysicalCount, sourcePhysicalCount, physicalCount, template, idMap };
}

function templateSlotColor(template: ProjectTemplate | undefined, index: number): string {
  let value: unknown;
  if (template?.format === 'legacy') value = template.config.match(/^; extruder_colour = ([^\r\n]*)/m)?.[1].split(';')[index];
  else if (template?.format === 'native') {
    const config = template.container.configuration as { project_settings?: { extruder_colour?: unknown[] } };
    value = config.project_settings?.extruder_colour?.[index];
  }
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : '#808080';
}

function prusaProjectConfig(mesh: MeshData, template: ProjectTemplate): string {
  if (template.format !== 'legacy') throw new Error('Expected a legacy project template.');
  const { physicalCount, sourcePhysicalCount } = prusaLayout(mesh, template);
  const colors = Array.from({ length: physicalCount }, (_, index) =>
    (index < sourcePhysicalCount ? mesh.extruderSetup?.physicalExtruders[index]?.hex ?? mesh.materials[index]?.hex ?? mesh.materials[mesh.materials.length - 1]?.hex ?? '#808080' : templateSlotColor(template, index)).toUpperCase());
  // Project display colors are separate from the template's filament presets.
  const line = `; extruder_colour = ${colors.join(';')}`;
  return /^; extruder_colour = /m.test(template.config)
    ? template.config.replace(/^; extruder_colour = [^\r\n]*/m, line)
    : template.config + '\n' + line + '\n';
}

function prusaModelConfig(mesh: MeshData): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="1" instances_count="1">
    <metadata type="object" key="name" value="${escapeXml(mesh.name)}" />
    <volume firstid="0" lastid="${mesh.triangles.length - 1}">
      <metadata type="volume" key="name" value="${escapeXml(mesh.name)}" />
      <metadata type="volume" key="volume_type" value="ModelPart" />
      <metadata type="volume" key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1" />
      <mesh edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0" />
    </volume>
  </object>
</config>`;
}

function parseHexColor(hex: string): [number, number, number] {
  const normalized = hex.replace('#', '').trim();
  const fullHex = normalized.length === 3
    ? normalized.split('').map((character) => `${character}${character}`).join('')
    : normalized.padEnd(6, '0').slice(0, 6);
  return [
    Number.parseInt(fullHex.slice(0, 2), 16) || 0,
    Number.parseInt(fullHex.slice(2, 4), 16) || 0,
    Number.parseInt(fullHex.slice(4, 6), 16) || 0,
  ];
}

function averageHexColor(left: string, right: string): string {
  const leftRgb = parseHexColor(left);
  const rightRgb = parseHexColor(right);
  return `#${leftRgb.map((channel, index) => Math.round((channel + rightRgb[index]) / 2).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function prusaFullSpectrumJson(mesh: MeshData, template?: ProjectTemplate): string {
  const { colorMixPhysicalCount, physicalCount, sourcePhysicalCount, idMap } = prusaLayout(mesh, template);
  if (mesh.extruderSetup) {
    if (physicalCount === sourcePhysicalCount) return mesh.extruderSetup.fullSpectrum;
    const spectrum = JSON.parse(mesh.extruderSetup.fullSpectrum);
    for (let id = sourcePhysicalCount + 1; id <= physicalCount; id++) spectrum.physical_extruders.push({ id, color: templateSlotColor(template, id - 1) });
    spectrum.virtual_extruders = spectrum.virtual_extruders.map((entry: { id: number }) => ({ ...entry, id: idMap.get(entry.id) ?? entry.id }));
    return JSON.stringify(spectrum, null, 4);
  }
  const physicalExtruders = Array.from({ length: physicalCount }, (_, index) => ({
    color: (index < sourcePhysicalCount ? mesh.extruderSetup?.physicalExtruders[index]?.hex ?? mesh.materials[index]?.hex ?? mesh.materials[mesh.materials.length - 1]?.hex ?? '#808080' : templateSlotColor(template, index)).toUpperCase(),
    id: index + 1,
  }));

  const virtualExtruders = colorMixPhysicalCount === null ? [] : mesh.materials.slice(sourcePhysicalCount).map((material, offset) => {
    const paletteIndex = offset + physicalCount;
    return {
      color: material.hex.toUpperCase(),
      components: material.components ?? [{ extruder: 1, ratio: 1 }],
      id: paletteIndex + 1,
      kind: 'fullspectrum',
    };
  });
  virtualExtruders.push({
    color: averageHexColor(physicalExtruders[0].color, physicalExtruders[1].color),
    components: [
      { extruder: 1, ratio: 0.5 },
      { extruder: 2, ratio: 0.5 },
    ],
    id: Math.max(physicalCount, ...virtualExtruders.map((extruder) => extruder.id)) + 1,
    kind: 'fullspectrum',
  });

  return JSON.stringify({
    physical_extruders: physicalExtruders,
    version: 1,
    virtual_extruders: virtualExtruders,
  }, null, 4);
}

function paintTexts(mesh: MeshData, template?: ProjectTemplate): string[] {
  const { idMap } = prusaLayout(mesh, template);
  const remappedPaint = new Map<string, string>();
  return mesh.triangles.map((triangle) => {
    const materialIndex = Math.max(0, Math.min(mesh.materials.length - 1, triangle.materialIndex));
    const sourceId = mesh.materials[materialIndex]?.extruderId ?? materialIndex + 1;
    let prusaState = triangle.prusaPaint ?? encodePrusaTriangleState(sourceId);
    if (idMap.size) {
      const cached = remappedPaint.get(prusaState);
      if (cached !== undefined) prusaState = cached;
      else {
        const source = prusaState;
        prusaState = remapPaintTree(source, state => idMap.get(state) ?? state);
        if (remappedPaint.size < 10_000) remappedPaint.set(source, prusaState);
      }
    }
    return prusaState;
  });
}

function modelXml(mesh: MeshData, paint: string[], template?: ProjectTemplate): string {
  const vertices = [];
  for (let i = 0; i < mesh.vertices.length; i += 3) {
    const x = mesh.vertices[i];
    const y = -mesh.vertices[i + 2];
    const z = mesh.vertices[i + 1];
    vertices.push(`<vertex x="${x.toFixed(5)}" y="${y.toFixed(5)}" z="${z.toFixed(5)}" />`);
  }
  const triangles = mesh.triangles.map((triangle, i) =>
    `<triangle v1="${triangle.a}" v2="${triangle.b}" v3="${triangle.c}"${template?.format === 'native' ? '' : ` slic3rpe:mmu_segmentation="${paint[i]}"`} />`).join('');
  let transform = `${BED_CENTER_X_MM.toFixed(5)} ${BED_CENTER_Y_MM.toFixed(5)} 0`;
  if (template) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity;
    for (let i = 0; i < mesh.vertices.length; i += 3) {
      minX = Math.min(minX, mesh.vertices[i]); maxX = Math.max(maxX, mesh.vertices[i]);
      minY = Math.min(minY, -mesh.vertices[i+2]); maxY = Math.max(maxY, -mesh.vertices[i+2]);
      minZ = Math.min(minZ, mesh.vertices[i+1]);
    }
    const xs = template.bed.map(p => p[0]), ys = template.bed.map(p => p[1]);
    transform = `${((Math.min(...xs)+Math.max(...xs)-minX-maxX)/2).toFixed(5)} ${((Math.min(...ys)+Math.max(...ys)-minY-maxY)/2).toFixed(5)} ${(-minZ).toFixed(5)}`;
  }
  const native = template?.format === 'native';
  return `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="${CORE_NAMESPACE}" xmlns:slic3rpe="${PRUSA_NAMESPACE}">
  <metadata name="slic3rpe:Version3mf">1</metadata>
  <metadata name="slic3rpe:MmPaintingVersion">2</metadata>
  <metadata name="Title">${escapeXml(mesh.name)}</metadata>
  <metadata name="Description">${escapeXml(mesh.name)}</metadata>
  ${template?.format === 'legacy' ? '<!-- No Application tag: Version3mf selects PS3’s legacy loader, which reads the project settings and painting. -->\n  <metadata name="Designer">ColorMix Image Mapper</metadata>' : '<metadata name="Application">ColorMix Image Mapper</metadata>'}
  <resources>
    <object id="1" type="model" name="${escapeXml(mesh.name)}">
      <mesh>
        <vertices>${vertices.join('')}</vertices>
        <triangles>${triangles}</triangles>
      </mesh>
    </object>
    ${native ? `<object id="2" type="model" name="${escapeXml(mesh.name)}"><components><component objectid="1" /></components></object><object id="3" type="model" name="${escapeXml(mesh.name)}"><components><component objectid="2" /></components></object>` : ''}
  </resources>
  <build>
    <item objectid="${native ? 3 : 1}" printable="1" transform="1 0 0 0 1 0 0 0 1 ${transform}" />
  </build>
</model>`;
}

type ProjectedTriangle = {
  points: [number, number][];
  depth: number;
  color: string;
};

function projectIso(x: number, y: number, z: number): [number, number, number] {
  const angle = Math.PI / 6;
  const px = (x - z) * Math.cos(angle);
  const py = y + (x + z) * Math.sin(angle);
  const depth = x + z - y * 0.15;
  return [px, py, depth];
}

function createThumbnailBlob(model: MeshData): Promise<Blob> {
  const mesh = model.paintPreview ? { ...model, ...model.paintPreview } : model;
  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 240;
  const context = canvas.getContext('2d');
  if (!context || mesh.triangles.length === 0) {
    return Promise.resolve(new Blob());
  }

  context.fillStyle = '#f3f5f7';
  context.fillRect(0, 0, canvas.width, canvas.height);

  const stride = Math.max(1, Math.ceil(mesh.triangles.length / 8000));
  const projected: ProjectedTriangle[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let index = 0; index < mesh.triangles.length; index += stride) {
    const triangle = mesh.triangles[index];
    const vertexIndexes = [triangle.a, triangle.b, triangle.c];
    const points = vertexIndexes.map((vertexIndex) => {
      const offset = vertexIndex * 3;
      const [x, y, depth] = projectIso(mesh.vertices[offset], mesh.vertices[offset + 1], mesh.vertices[offset + 2]);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      return { x, y, depth };
    });
    projected.push({
      color: mesh.materials[Math.max(0, Math.min(mesh.materials.length - 1, triangle.materialIndex))]?.hex ?? '#cccccc',
      depth: points.reduce((sum, point) => sum + point.depth, 0) / points.length,
      points: points.map((point) => [point.x, point.y]),
    });
  }

  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);
  const scale = Math.min((canvas.width - 52) / width, (canvas.height - 44) / height);
  const offsetX = (canvas.width - width * scale) / 2 - minX * scale;
  const offsetY = (canvas.height + height * scale) / 2 + minY * scale;

  projected.sort((left, right) => left.depth - right.depth);
  projected.forEach((triangle) => {
    context.beginPath();
    triangle.points.forEach(([x, y], pointIndex) => {
      const px = x * scale + offsetX;
      const py = offsetY - y * scale;
      if (pointIndex === 0) {
        context.moveTo(px, py);
      } else {
        context.lineTo(px, py);
      }
    });
    context.closePath();
    context.fillStyle = triangle.color;
    context.globalAlpha = 0.96;
    context.fill();
  });
  context.globalAlpha = 1;

  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob ?? new Blob()), 'image/png');
  });
}

export async function create3mfBlob(mesh: MeshData, options: ProjectExportOptions = {}): Promise<Blob> {
  const repairedMesh = repairMeshForExport(mesh);
  if (!repairedMesh.triangles.length) throw new Error('The model has no valid triangles to export.');
  const thumbnailBlob = await createThumbnailBlob(repairedMesh);
  const zip = new JSZip();
  zip.file('[Content_Types].xml', contentTypesXml());
  zip.file('_rels/.rels', relsXml());
  const paint = paintTexts(repairedMesh, options.template);
  zip.file('3D/3dmodel.model', modelXml(repairedMesh, paint, options.template));
  zip.file(THUMBNAIL_PATH, thumbnailBlob);
  const spectrum = prusaFullSpectrumJson(repairedMesh, options.template);
  zip.file('Metadata/Prusa_Slicer_full_spectrum.json', spectrum);
  if (options.template?.format === 'legacy') {
    zip.file('Metadata/Slic3r_PE.config', prusaProjectConfig(repairedMesh, options.template));
    zip.file('Metadata/Slic3r_PE_model.config', prusaModelConfig(repairedMesh));
  } else if (options.template?.format === 'native') {
    const spectrumData = JSON.parse(spectrum);
    const container = JSON.parse(JSON.stringify(options.template.container));
    container.configuration.project_settings.extruder_colour = spectrumData.physical_extruders.map((e: { color: string }) => e.color);
    container.virtual_extruders = spectrumData.virtual_extruders;
    zip.file('Metadata/PrusaSlicer3_project.json', JSON.stringify({
      project: { id: '', version: 1 },
      objects: [{ id: 3, volumes: [{ id: 2, type: 'ModelPart', volume_settings: {} }], object_settings: { extruder: 0 } }],
      config_containers: [container],
    }));
    zip.file('Metadata/Slic3r_facets_annotation.json', '[{"id":2,"mmSegmentationFacetsVersion":2,"mmSegmentationFacets":[' + paint.map((dividing, triangle) => JSON.stringify({ triangle, dividing })).join(',') + ']}]');
  }
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  return new Blob([blob], { type: 'model/3mf' });
}

export async function export3mf(mesh: MeshData, fileName: string, options: ProjectExportOptions = {}): Promise<void> {
  const blob = await create3mfBlob(mesh, options);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName.toLowerCase().endsWith('.3mf') ? fileName : `${fileName}.3MF`;
  anchor.click();
  URL.revokeObjectURL(url);
}
