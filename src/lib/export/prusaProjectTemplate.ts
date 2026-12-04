import JSZip from 'jszip';
import { PRUSA_XL_VADER_CONFIG } from './prusaXlVaderConfig';
import { PRUSA_CORE_ONE_INDX_CONFIG } from './prusaCoreOneIndxConfig';

export type ProjectTemplate = {
  name: string;
  printer: string;
  slots: number;
  bed: [number, number][];
} & ({ format: 'legacy'; config: string } | { format: 'native'; container: Record<string, unknown> });

export type ProjectExportOptions = { template?: ProjectTemplate };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validBed(value: unknown): [number, number][] {
  if (!Array.isArray(value) || value.length < 3 || !value.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) {
    throw new Error('The project does not define a supported print bed.');
  }
  return value as [number, number][];
}

function validateSlots(slots: number): number {
  if (!Number.isInteger(slots) || slots < 2 || slots > 255) throw new Error('Choose a multicolor FFF project with 2–255 filament slots.');
  return slots;
}

export function legacyProjectTemplate(config: string, name: string): ProjectTemplate {
  const field = (key: string) => config.match(new RegExp(`^;?\\s*${key} = ([^\\r\\n]*)`, 'm'))?.[1].trim() ?? '';
  if (field('printer_technology') !== 'FFF' || !field('printer_model')) throw new Error('The project needs a recognized FFF printer profile. Save it with your printer selected.');
  const slots = validateSlots(field('filament_diameter').split(',').length);
  if (field('nozzle_diameter').split(',').some(v => !(Number(v) > 0))) throw new Error('The project has no valid nozzle configuration.');
  const bed = validBed(field('bed_shape').split(',').map(p => p.split('x').map(Number)));
  return { format: 'legacy', name, printer: field('printer_settings_id') || field('printer_model'), slots, bed, config };
}

export const bundledProjectTemplates = {
  xl5: legacyProjectTemplate(PRUSA_XL_VADER_CONFIG, 'Prusa XL · 5 tools · 0.4 mm'),
  indx8: legacyProjectTemplate(PRUSA_CORE_ONE_INDX_CONFIG, 'Prusa CORE One INDX · 8 tools · HF 0.4 mm'),
};

export async function readProjectTemplate(file: File): Promise<ProjectTemplate> {
  if (!file.name.toLowerCase().endsWith('.3mf')) throw new Error('Choose a PrusaSlicer .3mf project.');
  if (file.size > 100_000_000) throw new Error('Project templates must be smaller than 100 MB. Save an empty project to reduce the size.');
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(file); } catch { throw new Error('The file is not a readable 3MF archive.'); }
  const metadata = async (path: string) => {
    const entry = zip.file(path);
    if (!entry) return null;
    // Limit metadata independently of the archive's compressed size.
    const size = (entry as JSZip.JSZipObject & { _data?: { uncompressedSize: number } })._data?.uncompressedSize;
    if (size !== undefined && size > 2_000_000) throw new Error('The project metadata is too large for a printer template.');
    const text = await entry.async('string');
    if (text.length > 2_000_000) throw new Error('The project metadata is too large for a printer template.');
    return text;
  };
  const native = await metadata('Metadata/PrusaSlicer3_project.json');
  if (!native) {
    const config = await metadata('Metadata/Slic3r_PE.config');
    if (!config) throw new Error('This 3MF has no printer configuration. Save a project from PrusaSlicer with your printer and filaments selected.');
    return legacyProjectTemplate(config, file.name);
  }
  let data: unknown;
  try { data = JSON.parse(native); } catch { throw new Error('The PS3 project metadata is not valid JSON.'); }
  if (!record(data) || !Array.isArray(data.config_containers) || data.config_containers.length !== 1) {
    throw new Error('Use a template containing one printer configuration. Save a separate project for each printer.');
  }
  const container: unknown = data.config_containers[0];
  if (!record(container) || !record(container.preset) || !record(container.configuration)) throw new Error('The template has no complete printer preset.');
  const { preset, configuration } = container;
  if (!record(preset.hw_config) || preset.hw_config.technology !== 'fff' || !Array.isArray(preset.materials)) {
    throw new Error('Choose a multicolor FFF project saved by PrusaSlicer 3.');
  }
  for (const key of ['printer_settings', 'filament_settings', 'print_settings', 'project_settings']) {
    if (!record(configuration[key])) throw new Error(`The template is missing ${key}. Save it again from PrusaSlicer.`);
  }
  const printerSettings = configuration.printer_settings as Record<string, unknown>;
  return {
    format: 'native', name: file.name,
    printer: String(preset.hw_config.config_name ?? preset.hw_config.config_short_name ?? 'Custom printer'),
    slots: validateSlots(preset.materials.length), bed: validBed(printerSettings.bed_shape),
    // Retain settings, not models, source paths, connected-printer links or old toolpaths.
    container: JSON.parse(JSON.stringify({ preset, configuration })),
  };
}
