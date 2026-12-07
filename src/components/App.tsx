import { withoutImportedPaint } from '../lib/geometry/prusaExtruders';
import type { ProjectionLayer } from '../lib/geometry/projectModel';
import { defaultCustomExportSettings, useCustomExport, type CustomExportSettings, type PreparedModel } from '../lib/geometry/useCustomExport';
import { CustomModelControls } from './CustomModelControls';
import { projectionFrame, transformModel, defaultCustomSettings, type CustomSettings, type ModelSource } from '../lib/geometry/customModel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExportPanel } from './ExportPanel';
import { ImageControls } from './ImageControls';
import { PaletteControls } from './PaletteControls';
import { Preview3D } from './Preview3D';
import { ReliefControls } from './ReliefControls';
import { ShapeControls } from './ShapeControls';
import { buildColorMixPalette, defaultColorMixFilaments } from '../lib/colorMix';
import { makePaletteColor, type PaletteColor } from '../lib/colorUtils';
import { create3mfBlob, export3mf } from '../lib/export/export3mf';
import { bundledProjectTemplates, readProjectTemplate, type ProjectTemplate } from '../lib/export/prusaProjectTemplate';
import { PrusaHandoffDialog } from './PrusaHandoffDialog';
import { canOpenPrusaSlicer, closePreopenedTab, openPrusaDestination, preopenEasyPrintTab, uploadPrusa3mf, type PrusaTarget } from '../lib/export/prusaImport';
import { cleanupSmallColorIslands } from '../lib/geometry/cleanupColorIslands';
import { generateCylinder } from '../lib/geometry/generateCylinder';
import { generateArc, generatePlane } from '../lib/geometry/generatePanel';
import { generateVase } from '../lib/geometry/generateVase';
import type { ImageMappingSettings, MeshData, ReliefSettings, ShapeSettings } from '../lib/geometry/meshTypes';
import { validateMeshManifold, type MeshValidationResult } from '../lib/geometry/validateMesh';
import { createProcessedCanvas, drawMappedImagePreview, fileToCanvas, makeImageSampler } from '../lib/imageSampling';
import { quantizeCanvas } from '../lib/quantization';

const defaultMapping: ImageMappingSettings = { fitMode: 'stretch', offsetU: 0, offsetV: 0, scale: 1, mirrorX: false, flipY: false, repeatX: true, repeatY: false };
const defaultShape: ShapeSettings = {
  type: 'arc',
  heightMm: 110,
  widthMm: 90,
  diameterMm: 70,
  arcAngleDeg: 120,
  bottomDiameterMm: 54,
  middleDiameterMm: 82,
  topDiameterMm: 48,
  wallThicknessMm: 3,
  bottomThicknessMm: 2,
  radialSegments: 256,
  heightSegments: 256,
  openTop: true,
  addBottom: true,
  scaleLocked: true,
};
const defaultRelief: ReliefSettings = { enabled: false, strengthMm: 0, invert: false, blurPx: 0 };
const fallbackPalette = ['#f4efe5', '#263238', '#cf4b35', '#2e7d6f'].map((hex, index) => makePaletteColor(hex, index));

type BakedRecipe = {
  settings: CustomSettings;
  exportSettings: CustomExportSettings;
  extraDetail: boolean;
  cleanup: boolean;
  title: string;
};

type EditableSnapshot = {
  bakedLayers: ProjectionLayer[];
  bakedRecipe: BakedRecipe | null;
  activeTexture: boolean;
  imageCanvas: HTMLCanvasElement | null;
  imageTitle: string;
  customExportSettings: CustomExportSettings;
  modelSource: ModelSource;
  customModel: MeshData | null;
  customSettings: CustomSettings;
  mapping: ImageMappingSettings;
  shape: ShapeSettings;
  relief: ReliefSettings;
  colorCount: number;
  lockManualPalette: boolean;
  palette: PaletteColor[];
  colorMixEnabled: boolean;
  colorMixFilaments: PaletteColor[];
  insideMaterialIndex: number;
  cleanupColorIslands: boolean;
  colorIslandMaxTriangles: number;
  triangulateBeforeExport: boolean;
};

function clonePalette(colors: PaletteColor[]): PaletteColor[] {
  return colors.map((color) => ({
    ...color,
    components: color.components?.map((component) => ({ ...component })),
  }));
}

function arcRadiusFor(heightMm: number, aspectRatio: number, arcAngleDeg: number): number {
  const angle = Math.max(5, Math.min(330, arcAngleDeg)) * (Math.PI / 180);
  return Math.max(5, (heightMm * aspectRatio) / angle);
}

function fitPanelShapeToImage(shape: ShapeSettings, canvas: HTMLCanvasElement): ShapeSettings {
  const aspectRatio = canvas.width / Math.max(1, canvas.height);
  const heightMm = 110;
  if (shape.type === 'plane') {
    return { ...shape, heightMm, widthMm: heightMm * aspectRatio };
  }
  if (shape.type === 'arc') {
    return { ...shape, heightMm, diameterMm: arcRadiusFor(heightMm, aspectRatio, shape.arcAngleDeg) * 2 };
  }
  return shape;
}

function defaultShapeForImage(type: ShapeSettings['type'], canvas: HTMLCanvasElement | null): ShapeSettings {
  const nextShape = { ...defaultShape, type };
  return canvas ? fitPanelShapeToImage(nextShape, canvas) : nextShape;
}

function fileTitleFromName(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '').trim() || 'image';
}

function safeFileNamePart(value: string): string {
  return value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim() || 'image';
}

export default function App() {
  const [projectionEditing, setProjectionEditing] = useState(false);
  const [projectionFromView, setProjectionFromView] = useState(false);
  const placementSnapshot = useRef<EditableSnapshot | null>(null);
  const skipProjectionRebuild = useRef(false);
  const skipProjectionQuantization = useRef(false);
  const [bakedLayers, setBakedLayers] = useState<ProjectionLayer[]>([]);
  const [bakedRecipe, setBakedRecipe] = useState<BakedRecipe | null>(null);
  const [activeTexture, setActiveTexture] = useState(true);
  const [exportTarget, setExportTarget] = useState<'current' | 'baked'>('current');
  const bakedCache = useRef<{ layers: ProjectionLayer[]; result: PreparedModel; title: string; settings: CustomSettings } | null>(null);
  const [customExportSettings, setCustomExportSettings] = useState(defaultCustomExportSettings);
  const [showingExportPreview, setShowingExportPreview] = useState(false);
  const { preparing: preparingExport, prepare: prepareCustomExport, cancel: cancelExportPreparation } = useCustomExport();
  const preparedExport = useRef<{ key: object; result: PreparedModel } | null>(null);
  const [modelSource, setModelSource] = useState<ModelSource>('simple');
  const [customModel, setCustomModel] = useState<MeshData | null>(null);
  const importedPainting = Boolean(customModel?.extruderSetup);
  const paletteLocked = bakedLayers.length > 0 || importedPainting;
  const [customSettings, setCustomSettings] = useState<CustomSettings>(defaultCustomSettings);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [isBuilding, setIsBuilding] = useState(false);
  const importSequence = useRef(0);
  const imageImportSequence = useRef(0);
  const [imageLoading, setImageLoading] = useState(false);
  const [imageCanvas, setImageCanvas] = useState<HTMLCanvasElement | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageTitle, setImageTitle] = useState('image');
  const [mappedPreviewUrl, setMappedPreviewUrl] = useState<string | null>(null);
  const [mapping, setMapping] = useState(defaultMapping);
  const [shape, setShape] = useState(defaultShape);
  const [relief, setRelief] = useState(defaultRelief);
  const [colorCount, setColorCount] = useState(4);
  const [lockManualPalette, setLockManualPalette] = useState(false);
  const [palette, setPalette] = useState<PaletteColor[]>(fallbackPalette);
  const [colorMixEnabled, setColorMixEnabled] = useState(true);
  const [colorMixFilaments, setColorMixFilaments] = useState<PaletteColor[]>(defaultColorMixFilaments());
  const [insideMaterialIndex, setInsideMaterialIndex] = useState(3);
  const [mesh, setMesh] = useState<MeshData | null>(null);
  const [meshValidation, setMeshValidation] = useState<MeshValidationResult | null>(null);
  const [status, setStatus] = useState('Ready for an image.');
  const [isExporting, setIsExporting] = useState(false);
  const [projectExport, setProjectExport] = useState(false);
  const [projectTemplateId, setProjectTemplateId] = useState('xl5');
  const [customProjectTemplate, setCustomProjectTemplate] = useState<ProjectTemplate | null>(null);
  const [templateLoading, setTemplateLoading] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const templateSequence = useRef(0);
  const selectedProjectTemplate = projectTemplateId === 'custom' ? customProjectTemplate
    : bundledProjectTemplates[projectTemplateId as keyof typeof bundledProjectTemplates];
  const loadProjectTemplate = async (file: File) => {
    const sequence = ++templateSequence.current;
    setTemplateLoading(true); setTemplateError(null); setCustomProjectTemplate(null);
    try {
      const template = await readProjectTemplate(file);
      if (sequence === templateSequence.current) { setCustomProjectTemplate(template); setProjectTemplateId('custom'); }
    } catch (error) {
      if (sequence === templateSequence.current) setTemplateError(error instanceof Error ? error.message : 'Project template could not be loaded.');
    } finally { if (sequence === templateSequence.current) setTemplateLoading(false); }
  };
  const [prusaUpload, setPrusaUpload] = useState<{ target: PrusaTarget; progress: number | null } | null>(null);
  const [prusaHandoff, setPrusaHandoff] = useState<{ target: PrusaTarget; url: string } | null>(null);
  const prusaController = useRef<AbortController | null>(null);
  useEffect(() => () => prusaController.current?.abort(), []);
  const [cleanupColorIslands, setCleanupColorIslands] = useState(true);
  const [colorIslandMaxTriangles, setColorIslandMaxTriangles] = useState(8);
  const [triangulateBeforeExport, setTriangulateBeforeExport] = useState(true);
  const undoStack = useRef<EditableSnapshot[]>([]);

  const processedCanvas = useMemo(() => (imageCanvas ? createProcessedCanvas(imageCanvas, relief.blurPx) : null), [imageCanvas, relief.blurPx]);
  const processedPixels = useMemo(() => processedCanvas?.getContext('2d', { willReadFrequently: true })?.getImageData(0, 0, processedCanvas.width, processedCanvas.height) ?? null, [processedCanvas]);
  const colorMixPalette = useMemo(() => customModel?.extruderSetup ? customModel.materials : buildColorMixPalette(colorMixFilaments), [colorMixFilaments, customModel]);
  const effectivePalette = customModel?.extruderSetup ? customModel.materials : colorMixEnabled ? colorMixPalette : palette;
  const insideMaterialLimit = colorMixEnabled ? colorMixFilaments.length : effectivePalette.length;
  const effectiveInsideMaterialIndex = Math.max(0, Math.min(Math.max(0, insideMaterialLimit - 1), insideMaterialIndex));
  const padColor = effectivePalette[effectiveInsideMaterialIndex] ?? fallbackPalette[0];
  const exportKey = useMemo(() => ({}), [bakedLayers, activeTexture, customModel, customSettings, mapping, processedCanvas, effectivePalette, effectiveInsideMaterialIndex, customExportSettings, triangulateBeforeExport, cleanupColorIslands, modelSource, exportTarget]);
  useEffect(() => setPrusaHandoff(null), [exportKey, projectExport, selectedProjectTemplate]);
  const latestExportKey = useRef(exportKey);
  latestExportKey.current = exportKey;
  const customSurfaceAspect = useMemo(() => {
    if (modelSource !== 'custom' || !customModel) return undefined;
    const frame = projectionFrame(transformModel(customModel, customSettings), customSettings);
    return frame.width / frame.height;
  }, [modelSource, customModel, customSettings.scale, customSettings.rotation, customSettings.projection, customSettings.direction, customSettings.up]);
  const imageAspectRatio = imageCanvas ? imageCanvas.width / Math.max(1, imageCanvas.height) : null;

  const snapshotEditableState = useCallback((): EditableSnapshot => ({
    bakedLayers, bakedRecipe, activeTexture, imageCanvas, imageTitle,
    customExportSettings: { ...customExportSettings },
    modelSource, customModel, customSettings: { ...customSettings },
    mapping: { ...mapping },
    shape: { ...shape },
    relief: { ...relief },
    colorCount,
    lockManualPalette,
    palette: clonePalette(palette),
    colorMixEnabled,
    colorMixFilaments: clonePalette(colorMixFilaments),
    insideMaterialIndex,
    cleanupColorIslands,
    colorIslandMaxTriangles,
    triangulateBeforeExport,
  }), [bakedLayers, bakedRecipe, activeTexture, imageCanvas, imageTitle, customExportSettings, modelSource, customModel, customSettings, cleanupColorIslands, colorCount, colorIslandMaxTriangles, colorMixEnabled, colorMixFilaments, insideMaterialIndex, lockManualPalette, mapping, palette, relief, shape, triangulateBeforeExport]);

  const pushUndo = useCallback(() => {
    if (projectionEditing) return;
    undoStack.current.push(snapshotEditableState());
    if (undoStack.current.length > 80) {
      undoStack.current.shift();
    }
  }, [snapshotEditableState, projectionEditing]);

  const beginProjection = (settings: CustomSettings, fromView = true) => {
    placementSnapshot.current = snapshotEditableState();
    setProjectionFromView(fromView);
    setProjectionEditing(true);
    setCustomSettings(settings);
    setActiveTexture(true);
  };

  const applyProjection = (settings: CustomSettings) => {
    if (imageLoading) return;
    const previous = placementSnapshot.current;
    if (!previous) return;
    undoStack.current.push(previous);
    if (undoStack.current.length > 80) undoStack.current.shift();
    placementSnapshot.current = null;
    setCustomSettings(settings);
    setActiveTexture(true);
    setProjectionEditing(false);
  };

  const cancelProjection = useCallback(() => {
    const previous = placementSnapshot.current;
    if (!previous) return;
    placementSnapshot.current = null;
    imageImportSequence.current++;
    setImageLoading(false);
    skipProjectionRebuild.current = true;
    skipProjectionQuantization.current = true;
    setCustomSettings(previous.customSettings);
    setMapping(previous.mapping);
    setImageCanvas(previous.imageCanvas);
    setImageTitle(previous.imageTitle);
    setActiveTexture(previous.activeTexture);
    setShape(previous.shape);
    setProjectionEditing(false);
    setStatus('Placement cancelled. Previous preview restored.');
  }, []);

  const undo = useCallback(() => {
    const previous = undoStack.current.pop();
    if (!previous) {
      return;
    }
    importSequence.current++;
    imageImportSequence.current++;
    setImageLoading(false);
    setModelLoading(false);
    setBakedLayers(previous.bakedLayers);
    setBakedRecipe(previous.bakedRecipe);
    setActiveTexture(previous.activeTexture);
    setImageCanvas(previous.imageCanvas);
    setImageTitle(previous.imageTitle);
    if (!previous.bakedLayers.length) setExportTarget('current');
    setCustomExportSettings(previous.customExportSettings);
    setModelSource(previous.modelSource);
    setCustomModel(previous.customModel);
    setCustomSettings(previous.customSettings);
    setMapping(previous.mapping);
    setShape(previous.shape);
    setRelief(previous.relief);
    setColorCount(previous.colorCount);
    setLockManualPalette(previous.lockManualPalette);
    setPalette(previous.palette);
    setColorMixEnabled(previous.colorMixEnabled);
    setColorMixFilaments(previous.colorMixFilaments);
    setInsideMaterialIndex(previous.insideMaterialIndex);
    setCleanupColorIslands(previous.cleanupColorIslands);
    setColorIslandMaxTriangles(previous.colorIslandMaxTriangles);
    setTriangulateBeforeExport(previous.triangulateBeforeExport);
    setStatus('Undid last change.');
  }, []);

  const commitCustomSettings = useCallback((next: CustomSettings) => {
    pushUndo();
    setCustomSettings(next);
    if (next.projection !== customSettings.projection || next.direction !== customSettings.direction || next.up !== customSettings.up || next.imageRotation !== customSettings.imageRotation || next.visibleOnly !== customSettings.visibleOnly) setActiveTexture(true);
  }, [pushUndo, customSettings]);

  const changeModelSource = (next: ModelSource) => {
    pushUndo();
    importSequence.current++;
    imageImportSequence.current++;
    setImageLoading(false);
    setModelLoading(false);
    setModelSource(next);
    if (next === 'custom' && !customModel) setMapping(current => ({ ...current, fitMode: 'contain', repeatX: false, repeatY: false }));
  };

  const loadModel = useCallback(async (file: File) => {
    const sequence = ++importSequence.current;
    setModelSource('custom');
    setModelLoading(true);
    setModelError(null);
    try {
      const { importModel } = await import('../lib/geometry/importModel');
      const imported = await importModel(file, { detectPainting: true });
      if (sequence !== importSequence.current) return;
      const includePainting = Boolean(imported.extruderSetup) && window.confirm('The 3MF file includes multimaterial painting. Do you want to import it?');
      const model = includePainting ? imported : imported.extruderSetup ? withoutImportedPaint(imported) : imported;
      pushUndo();
      setBakedLayers([]);
      setBakedRecipe(null);
      bakedCache.current = null;
      setActiveTexture(!imported.extruderSetup && !imported.paintingWarning);
      setExportTarget('current');
      setCustomModel(model);
      setModelError(imported.paintingWarning ?? null);
      if (includePainting) {
        const physical = imported.extruderSetup!.physicalExtruders;
        setColorMixFilaments(physical);
        setPalette(imported.materials);
        setColorMixEnabled(imported.materials.length > physical.length);
        setInsideMaterialIndex(0);
        setLockManualPalette(true);
        setCustomExportSettings(current => ({ ...current, encoding: 'subtriangle' }));
        setBakedRecipe({ settings: defaultCustomSettings, exportSettings: { ...customExportSettings, encoding: 'subtriangle' }, extraDetail: false, cleanup: false, title: imported.name });
      }
      setCustomSettings(defaultCustomSettings);
      setModelSource('custom');
      setMapping(current => ({ ...current, fitMode: 'contain', repeatX: false, repeatY: false, scale: 1, offsetU: 0, offsetV: 0 }));
      setStatus('Model loaded. Preparing preview...');
    } catch (error) {
      if (sequence === importSequence.current) setModelError(error instanceof Error ? error.message : 'Could not load the model.');
    } finally {
      if (sequence === importSequence.current) setModelLoading(false);
    }
  }, [pushUndo, customExportSettings]);

  const commitMapping = useCallback((next: ImageMappingSettings) => {
    if (modelSource === 'custom' && !projectionEditing) {
      placementSnapshot.current = snapshotEditableState();
      setProjectionFromView(false);
      setProjectionEditing(true);
    } else {
      pushUndo();
    }
    setMapping(next);
    setActiveTexture(true);
  }, [pushUndo, modelSource, projectionEditing, snapshotEditableState]);

  const commitShape = useCallback((next: ShapeSettings) => {
    pushUndo();
    setShape(next);
  }, [pushUndo]);

  const commitRelief = useCallback((next: ReliefSettings) => {
    pushUndo();
    setRelief(next);
  }, [pushUndo]);

  const commitPalette = useCallback((next: PaletteColor[]) => {
    pushUndo();
    setPalette(next);
  }, [pushUndo]);

  const commitColorMixFilaments = useCallback((next: PaletteColor[]) => {
    pushUndo();
    setColorMixFilaments(next);
  }, [pushUndo]);

  useEffect(() => {
    if (projectionEditing) return;
    if (skipProjectionQuantization.current) { skipProjectionQuantization.current = false; return; }
    if (!processedCanvas || lockManualPalette || colorMixEnabled || paletteLocked) {
      return;
    }
    setStatus('Quantizing image...');
    setPalette(quantizeCanvas(processedCanvas, colorCount));
  }, [colorCount, colorMixEnabled, lockManualPalette, processedCanvas, paletteLocked, projectionEditing]);

  useEffect(() => {
    if (!processedCanvas) {
      setMappedPreviewUrl(null);
      return;
    }
    const preview = drawMappedImagePreview(processedCanvas, mapping, padColor, customSurfaceAspect);
    if (!preview) {
      return;
    }
    const url = preview.toDataURL('image/png');
    setMappedPreviewUrl((previous) => {
      if (previous) URL.revokeObjectURL(previous);
      return url;
    });
  }, [mapping, padColor, processedCanvas, customSurfaceAspect]);

  const buildMesh = useCallback((mode: 'preview' | 'export' | 'highExport'): MeshData | null => {
    if (!processedCanvas || effectivePalette.length === 0) {
      return null;
    }
    const sampler = makeImageSampler(processedCanvas, mapping, padColor);
    const nextShape = mode === 'highExport'
      ? {
          ...shape,
          radialSegments: Math.min(1024, Math.round(shape.radialSegments * 2)),
          heightSegments: Math.min(1024, Math.round(shape.heightSegments * 2)),
        }
      : shape;
    const withExtruders = (result: MeshData) => ({ ...result, extruderSetup: customModel?.extruderSetup });
    switch (nextShape.type) {
      case 'cylinder':
        return withExtruders(generateCylinder(nextShape, sampler, relief, effectivePalette, effectiveInsideMaterialIndex));
      case 'vase':
        return withExtruders(generateVase(nextShape, sampler, relief, effectivePalette, effectiveInsideMaterialIndex));
      case 'plane':
        return withExtruders(generatePlane(nextShape, sampler, relief, effectivePalette, effectiveInsideMaterialIndex));
      case 'arc':
        return withExtruders(generateArc(nextShape, sampler, relief, effectivePalette, effectiveInsideMaterialIndex));
    }
  }, [customModel, effectiveInsideMaterialIndex, effectivePalette, mapping, padColor, processedCanvas, relief, shape]);

  useEffect(() => {
    if (projectionEditing) {
      setIsBuilding(false);
      setStatus('Position the image, then click Apply. Projection calculations are paused.');
      return;
    }
    if (skipProjectionRebuild.current) { skipProjectionRebuild.current = false; return; }
    preparedExport.current = null;
    setShowingExportPreview(false);
    if (modelSource === 'custom') {
      setMeshValidation(null);
      if (!customModel) { setMesh(null); setIsBuilding(false); setStatus('Load an STL, 3MF, or OBJ model.'); return; }
      const cached = bakedCache.current;
      if (!activeTexture && cached?.layers === bakedLayers && (Boolean(cached.result.mesh.paintPreview) === (customExportSettings.encoding === 'subtriangle')) && cached.settings.scale === customSettings.scale && cached.settings.rotation.every((v, i) => v === customSettings.rotation[i])) {
        setMesh(cached.result.mesh);
        setMeshValidation(cached.result.validation);
        setIsBuilding(false);
        setStatus(bakedLayers.length ? `${bakedLayers.length} textures baked. Load another image or project this image from a new view.` : 'Imported MMU painting ready. Add an image to paint over it.');
        return;
      }
      setIsBuilding(true);
      setStatus('Preparing model and image detail...');
      const worker = new Worker(new URL('../lib/geometry/projection.worker.ts', import.meta.url), { type: 'module' });
      const pixels = activeTexture ? processedPixels : null;
      worker.onmessage = ({ data }) => {
        setIsBuilding(false);
        if (data.error) { setMesh(null); setStatus(data.error); return; }
        setMesh(data.mesh);
        setMeshValidation(data.validation);
        setStatus(importedPainting && !activeTexture && !bakedLayers.length ? 'Imported MMU painting ready. Add an image to paint over it.' : !processedCanvas && !bakedLayers.length ? 'Model ready. Add an image to paint it.' : data.limited
          ? `Preview ready. ${customExportSettings.encoding === 'subtriangle' ? 'Paint sampling' : 'Triangle'} budget reached; use export detail for finer colors.`
          : data.painted === 0 ? 'No image colors visible. Adjust placement or choose Project from view.'
          : 'Preview ready. Use Preview export to check extra detail and cleanup.');
      };
      worker.onerror = () => { setMesh(null); setIsBuilding(false); setStatus('Model processing failed. Try a smaller model.'); };
      const timer = window.setTimeout(() => worker.postMessage({ source: customModel, settings: customSettings, mapping, layers: bakedLayers,
        pixels,
        palette: effectivePalette, baseIndex: effectiveInsideMaterialIndex, paintEncoding: customExportSettings.encoding,
      }), 180);
      return () => { window.clearTimeout(timer); worker.terminate(); };
    }
    setIsBuilding(false);
    if (!processedCanvas || effectivePalette.length === 0) {
      setMesh(null);
      return;
    }
    setStatus('Generating preview...');
    const timer = window.setTimeout(() => {
      const nextMesh = buildMesh('preview');
      setMesh(nextMesh);
      setMeshValidation(nextMesh ? validateMeshManifold(nextMesh) : null);
      setStatus(nextMesh ? 'Preview ready. 3MF color compatibility depends on slicer support. Tested target: PrusaSlicer.' : 'Upload an image to generate the preview.');
    }, 220);
    return () => window.clearTimeout(timer);
  }, [buildMesh, effectivePalette, processedCanvas, modelSource, customModel, customSettings, mapping, effectiveInsideMaterialIndex, exportKey, projectionEditing]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && projectionEditing && !preparingExport && !isExporting) {
        event.preventDefault(); cancelProjection(); return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !event.shiftKey) {
        event.preventDefault();
        if (!preparingExport && !isExporting) { if (projectionEditing) cancelProjection(); else undo(); }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [undo, preparingExport, isExporting, projectionEditing, cancelProjection]);

  const loadImage = useCallback(async (file: File) => {
    if (!file.type.startsWith('image/')) {
      setStatus('Drop an image file to load it.');
      return;
    }
    const sequence = ++imageImportSequence.current;
    setImageLoading(true);
    setStatus('Loading image...');
    try {
      const canvas = await fileToCanvas(file);
      if (sequence !== imageImportSequence.current) return;
      pushUndo();
      setActiveTexture(true);
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      setImageUrl(URL.createObjectURL(file));
      setImageTitle(fileTitleFromName(file.name));
      setImageCanvas(canvas);
      setShape((current) => fitPanelShapeToImage(current, canvas));
      if (modelSource === 'simple') setMesh(null);
      if (!projectionEditing) setMeshValidation(null);
      setStatus('Image loaded. Generating preview...');
    } catch (error) {
      if (sequence === imageImportSequence.current) setStatus(error instanceof Error ? error.message : 'Image failed to load.');
    } finally {
      if (sequence === imageImportSequence.current) setImageLoading(false);
    }
  }, [imageUrl, modelSource, pushUndo, projectionEditing]);

  useEffect(() => {
    const preventDragDefault = (event: DragEvent) => {
      event.preventDefault();
    };
    const handleDrop = (event: DragEvent) => {
      event.preventDefault();
      if (preparingExport || isExporting) return;
      const files = Array.from(event.dataTransfer?.files ?? []);
      const modelFile = files.find(candidate => /\.(stl|3mf|obj)$/i.test(candidate.name));
      if (modelFile && !projectionEditing) void loadModel(modelFile);
      const file = files.find((candidate) => candidate.type.startsWith('image/'));
      if (file) {
        void loadImage(file);
      } else if (!modelFile) {
        setStatus('Drop an image, STL, 3MF, or OBJ file.');
      }
    };
    window.addEventListener('dragover', preventDragDefault);
    window.addEventListener('drop', handleDrop);
    return () => {
      window.removeEventListener('dragover', preventDragDefault);
      window.removeEventListener('drop', handleDrop);
    };
  }, [loadImage, loadModel, preparingExport, isExporting, projectionEditing]);

  const prepareExportModel = async (target: 'current' | 'baked' = 'current'): Promise<PreparedModel> => {
    if (!customModel) throw new Error('Load a custom model first.');
    if (target === 'baked' && !bakedLayers.length && !importedPainting) throw new Error('Bake a texture first.');
    if (target === 'baked' && bakedCache.current?.layers === bakedLayers) return bakedCache.current.result;
    if (target === 'current' && preparedExport.current?.key === exportKey) return preparedExport.current.result;
    const recipe = target === 'baked' ? bakedRecipe : null;
    const exportSettings = recipe?.exportSettings ?? customExportSettings;
    const settings = recipe?.settings ?? customSettings;
    const extraDetail = recipe?.extraDetail ?? triangulateBeforeExport;
    const cleanup = recipe?.cleanup ?? cleanupColorIslands;
    const pixels = target === 'current' && activeTexture ? processedPixels : null;
    setStatus('Preparing export detail and color cleanup...');
    const result = await prepareCustomExport({
      source: customModel, settings, mapping, layers: bakedLayers,
      pixels,
      palette: effectivePalette, baseIndex: effectiveInsideMaterialIndex, paintEncoding: exportSettings.encoding,
      refinement: extraDetail ? { multiplier: exportSettings.multiplier, budget: exportSettings.budget } : undefined,
      cleanupAreaMm2: cleanup ? exportSettings.islandAreaMm2 : undefined,
    });
    if (latestExportKey.current !== exportKey) throw new Error('Settings changed. Prepare the export again.');
    if (target === 'current') preparedExport.current = { key: exportKey, result };
    else bakedCache.current = { layers: bakedLayers, result, title: recipe?.title ?? imageTitle, settings };
    return result;
  };

  const exportDetailStatus = (result: PreparedModel) => {
    const cleanup = result.cleanup?.replacedIslandCount
      ? ` Cleaned ${result.cleanup.replacedIslandCount} islands (${result.cleanup.replacedTriangleCount} triangles).`
      : result.cleanup ? ' No small color islands found.' : '';
    return `${result.mesh.triangles.length.toLocaleString()} geometry triangles.${result.mesh.paintLeafCount !== undefined ? ` ${result.mesh.paintLeafCount.toLocaleString()} paint regions.` : ''}${result.limited ? ' Sampling budget reached; some detail remains coarse.' : ''}${cleanup}`;
  };

  const handleBake = async () => {
    if (projectionEditing || imageLoading || !processedCanvas || !activeTexture || isBuilding || modelLoading || preparingExport || isExporting) return;
    try {
      const result = await prepareExportModel('current');
      const pixels = processedPixels!;
      const layers = [...bakedLayers, { settings: { ...customSettings }, mapping: { ...mapping }, pixels }];
      pushUndo();
      bakedCache.current = { layers, result, title: imageTitle, settings: customSettings };
      setBakedLayers(layers);
      setBakedRecipe({ settings: customSettings, exportSettings: customExportSettings, extraDetail: triangulateBeforeExport, cleanup: cleanupColorIslands, title: imageTitle });
      setActiveTexture(false);
      setExportTarget('current');
      setMesh(result.mesh);
      setMeshValidation(result.validation);
      setStatus(`${layers.length} textures baked. Project from another view or choose another image.`);
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Could not bake the texture.'); }
  };

  const clearBakedTextures = () => {
    pushUndo();
    setBakedLayers([]);
    setBakedRecipe(null);
    bakedCache.current = null;
    setActiveTexture(true);
    setExportTarget('current');
    if (customModel?.extruderSetup) {
      setCustomModel(withoutImportedPaint(customModel));
      setColorMixEnabled(true);
      setColorMixFilaments(defaultColorMixFilaments());
      setPalette(fallbackPalette);
      setLockManualPalette(false);
      setInsideMaterialIndex(3);
    }
    setStatus('Painting cleared. Filament mapping is unlocked.');
  };

  const handlePreviewExport = async () => {
    if (projectionEditing || imageLoading || isBuilding || modelLoading || isExporting || preparingExport) return;
    try {
      const result = await prepareExportModel(exportTarget);
      setMesh(result.mesh);
      setMeshValidation(result.validation);
      setShowingExportPreview(true);
      setStatus(`${exportTarget === 'baked' ? 'Last baked texture export preview' : 'Export preview'} ready. ${exportDetailStatus(result)}`);
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Export preview failed.'); }
  };

  const handleExport = async (destination: 'download' | PrusaTarget = 'download') => {
    if (projectionEditing || imageLoading || isBuilding || modelLoading || isExporting || preparingExport) return;
    if (destination === 'prusaslicer' && !canOpenPrusaSlicer()) return;
    if (projectExport && (templateLoading || !selectedProjectTemplate)) {
      setStatus('Choose a printer template or upload a PrusaSlicer project before exporting.'); return;
    }
    const exportOptions = projectExport && selectedProjectTemplate ? { template: selectedProjectTemplate } : {};
    const controller = destination === 'download' ? null : new AbortController();
    prusaController.current = controller;
    // Must run before the first await, while the click still allows opening a tab.
    let easyPrintTab = destination === 'easyprint' ? preopenEasyPrintTab() : null;
    setPrusaHandoff(null);
    if (destination !== 'download') setPrusaUpload({ target: destination, progress: null });
    setIsExporting(true);
    try {
      const customResult = modelSource === 'custom' ? await prepareExportModel(exportTarget) : null;
      const exportMesh = customResult?.mesh ?? buildMesh(triangulateBeforeExport ? 'highExport' : 'export') ?? mesh;
      if (!exportMesh) throw new Error('Generate a mesh before exporting.');
      const exportName = `${safeFileNamePart(modelSource === 'custom' && exportTarget === 'baked' ? bakedCache.current?.title ?? imageTitle : imageTitle)}_${modelSource === 'custom' ? safeFileNamePart(customModel?.name ?? 'model') : shape.type}`;
      const cleanupResult = modelSource === 'simple' && cleanupColorIslands ? cleanupSmallColorIslands(exportMesh, colorIslandMaxTriangles) : null;
      const namedExportMesh: MeshData = { ...(cleanupResult?.mesh ?? exportMesh), name: exportName };
      const exportValidation = customResult?.validation ?? validateMeshManifold(namedExportMesh);
      setStatus('Writing 3MF...');
      if (destination !== 'download' && controller) {
        const blob = await create3mfBlob(namedExportMesh, exportOptions);
        controller.signal.throwIfAborted();
        setPrusaUpload({ target: destination, progress: 0 });
        setStatus('Uploading 3MF to Prusa...');
        const result = await uploadPrusa3mf(blob, `${exportName}.3MF`, {
          signal: controller.signal,
          onProgress: progress => setPrusaUpload({ target: destination, progress }),
          sourceUrl: `${window.location.origin}${window.location.pathname}`,
        });
        controller.signal.throwIfAborted();
        const url = destination === 'easyprint' ? result.easyprint_url : result.prusaslicer_url;
        setPrusaHandoff({ target: destination, url });
        openPrusaDestination(destination, url, easyPrintTab);
        easyPrintTab = null;
        const validationStatus = exportValidation.boundaryEdges || exportValidation.nonManifoldEdges
          ? ` Model validation found ${exportValidation.boundaryEdges} boundary and ${exportValidation.nonManifoldEdges} non-manifold edges.` : '';
        const compatibilityStatus = projectExport ? ` Project template: ${selectedProjectTemplate?.name}.` : ' Printer-neutral export; for PS3 ColorMix, choose a project template under Advanced.';
        setStatus((destination === 'easyprint'
          ? '3MF sent to EasyPrint. If no new tab opened, use Continue to EasyPrint in the dialog.'
          : '3MF uploaded. Accept your browser’s prompt to open PrusaSlicer. If nothing opens, check that PrusaSlicer is installed.') + validationStatus + compatibilityStatus);
        return;
      }
      await export3mf(namedExportMesh, `${exportName}.3MF`, exportOptions);
      const cleanupStatus = customResult ? ` ${exportDetailStatus(customResult)}` : cleanupResult && cleanupResult.replacedTriangleCount > 0
        ? ` Cleaned ${cleanupResult.replacedIslandCount} color islands (${cleanupResult.replacedTriangleCount} triangles).`
        : cleanupColorIslands ? ' No small color islands found.' : '';
      setStatus((exportValidation.boundaryEdges || exportValidation.nonManifoldEdges
        ? `Exported 3MF, but validation found ${exportValidation.boundaryEdges} boundary and ${exportValidation.nonManifoldEdges} non-manifold edges.`
        : 'Exported 3MF with face material colors and Prusa metadata.') + cleanupStatus +
        (projectExport ? ` Project template: ${selectedProjectTemplate?.name}.` : ' Printer-neutral export; current slicer presets are not included.'));
    } catch (error) {
      setStatus(controller?.signal.aborted ? 'Prusa handoff cancelled.' : error instanceof Error ? error.message : '3MF export failed.');
    } finally {
      closePreopenedTab(easyPrintTab);
      prusaController.current = null;
      setPrusaUpload(null);
      setIsExporting(false);
    }
  };

  const cancelPrusaUpload = () => {
    prusaController.current?.abort();
    cancelExportPreparation();
  };

  const handleResetSettings = useCallback(() => {
    pushUndo();
    templateSequence.current++;
    setTemplateLoading(false);
    setTemplateError(null);
    setProjectExport(false);
    setProjectTemplateId('xl5');
    setCustomProjectTemplate(null);
    importSequence.current++;
    imageImportSequence.current++;
    setImageLoading(false);
    setModelLoading(false);
    setModelError(null);
    setBakedLayers([]);
    setBakedRecipe(null);
    bakedCache.current = null;
    setActiveTexture(true);
    setExportTarget('current');
    setModelSource('simple');
    setCustomModel(current => current?.extruderSetup ? withoutImportedPaint(current) : current);
    setCustomSettings(defaultCustomSettings);
    setCustomExportSettings(defaultCustomExportSettings);
    setShowingExportPreview(false);
    setMapping(defaultMapping);
    setShape(defaultShapeForImage(defaultShape.type, imageCanvas));
    setRelief(defaultRelief);
    setColorCount(4);
    setLockManualPalette(false);
    setPalette(fallbackPalette);
    setColorMixEnabled(true);
    setColorMixFilaments(defaultColorMixFilaments());
    setInsideMaterialIndex(3);
    setCleanupColorIslands(true);
    setColorIslandMaxTriangles(8);
    setTriangulateBeforeExport(true);
    setMesh(null);
    setMeshValidation(null);
    setStatus(imageCanvas ? 'Settings reset. Generating preview...' : 'Settings reset. Ready for an image.');
  }, [imageCanvas, pushUndo]);

  const handleColorCountChange = (count: number) => {
    pushUndo();
    setColorCount(count);
    if (lockManualPalette) {
      const next = [...palette];
      while (next.length < count) next.push(makePaletteColor('#dddddd', next.length));
      setPalette(next.slice(0, count));
    }
    setInsideMaterialIndex((current) => Math.min(current, count - 1));
  };

  const validationWarning = meshValidation && (meshValidation.boundaryEdges || meshValidation.nonManifoldEdges || meshValidation.duplicateTriangles)
    ? `${meshValidation.boundaryEdges} boundary edges, ${meshValidation.nonManifoldEdges} non-manifold edges, ${meshValidation.duplicateTriangles} duplicate triangles.`
    : null;

  return (
    <main className="app-shell">
      <aside className="control-panel" inert={preparingExport || isExporting}>
        <header>
          <h1 className="app-title">
            <img src={new URL('../../icons/favicon.svg', import.meta.url).href} alt="" aria-hidden="true" />
            <span>ColorMix Image Mapper</span>
          </h1>
          <p className="creator-credit">created by <a href="https://github.com/gzeus" target="_blank" rel="noopener noreferrer">Krystof K</a></p>
          <div className="header-actions">
            <button type="button" onClick={handleResetSettings} disabled={projectionEditing}>
              Reset settings
            </button>
            <button type="button" className="primary-button" onClick={() => handleExport()} disabled={projectionEditing || imageLoading || isExporting || preparingExport || isBuilding || modelLoading || (modelSource === 'custom' ? !mesh : (!mesh && !processedCanvas))}>
              {isExporting ? 'Exporting...' : 'Export 3MF'}
            </button>
          </div>
        </header>
        <ImageControls surfaceAspect={customSurfaceAspect} mapping={mapping} mappedPreviewUrl={mappedPreviewUrl} onImageChange={loadImage} onMappingChange={commitMapping}
          editing={projectionEditing && !projectionFromView} busy={imageLoading || isBuilding || modelLoading || preparingExport || isExporting} onApply={() => applyProjection(customSettings)} onReset={cancelProjection} />
        <ShapeControls sourceLocked={projectionEditing} source={modelSource} onSourceChange={changeModelSource}
          customControls={<CustomModelControls placementEditing={projectionEditing} model={customModel} settings={customSettings} loading={modelLoading} error={modelError} onLoad={loadModel} onChange={commitCustomSettings} />}
          settings={shape} imageAspectRatio={imageAspectRatio} onChange={commitShape} />
        {paletteLocked && <p className="helper-copy">{importedPainting ? 'The imported physical and virtual extruders are preserved. Use Clear all painting to unlock the filament setup.' : 'Filament mapping is locked while textures are baked. Clear baked textures in the projection menu to change it.'} Painting is kept in this tab until reload.</p>}
        <fieldset className={`palette-lock${importedPainting ? ' imported-palette' : ''}`} disabled={paletteLocked || projectionEditing}>
        <PaletteControls
          importedSetup={customModel?.extruderSetup} importedMaterials={customModel?.materials}
          colorCount={colorCount}
          palette={palette}
          colorMixEnabled={colorMixEnabled}
          colorMixFilaments={colorMixFilaments}
          colorMixPalette={colorMixPalette}
          insideMaterialIndex={insideMaterialIndex}
          lockManualPalette={lockManualPalette}
          onColorCountChange={handleColorCountChange}
          onLockManualPaletteChange={(enabled) => {
            pushUndo();
            setLockManualPalette(enabled);
          }}
          onPaletteChange={commitPalette}
          onColorMixEnabledChange={(enabled) => {
            pushUndo();
            setColorMixEnabled(enabled);
            setLockManualPalette(enabled || lockManualPalette);
            setInsideMaterialIndex(0);
          }}
          onColorMixFilamentsChange={commitColorMixFilaments}
          onInsideMaterialChange={(index) => {
            pushUndo();
            setInsideMaterialIndex(index);
          }}
        />
        </fieldset>
        {modelSource === 'simple' && <ReliefControls settings={relief} onChange={commitRelief} />}
      </aside>
      <section className="work-area">
        <Preview3D projectionEditing={projectionEditing} projectionFromView={projectionFromView} imageCanvas={processedCanvas} onBeginProjection={beginProjection} onApplyProjection={applyProjection} onCancelProjection={cancelProjection} mesh={mesh} customSettings={modelSource === 'custom' ? customSettings : undefined}
          imageAspect={imageAspectRatio} mapping={mapping} onBake={handleBake} onClearBaked={clearBakedTextures} bakedCount={bakedLayers.length} importedPainting={importedPainting} canBake={Boolean(!projectionEditing && processedCanvas && activeTexture && !(showingExportPreview && exportTarget === 'baked'))} activeTexture={activeTexture && !(showingExportPreview && exportTarget === 'baked')} onMappingChange={commitMapping} busy={imageLoading || isBuilding || modelLoading || preparingExport || isExporting} />
        <ExportPanel editingProjection={projectionEditing}
          projectExport={projectExport} onProjectExportChange={setProjectExport}
          projectTemplateId={projectTemplateId} onProjectTemplateIdChange={id => { templateSequence.current++; setTemplateLoading(false); setTemplateError(null); setProjectTemplateId(id); }}
          projectTemplate={selectedProjectTemplate} onLoadProjectTemplate={loadProjectTemplate}
          templateLoading={templateLoading} templateError={templateError}
          exportTarget={exportTarget} onExportTargetChange={setExportTarget} hasBakedTexture={bakedLayers.length > 0 || importedPainting} importedPainting={importedPainting}
          customModel={modelSource === 'custom'}
          customSettings={customExportSettings}
          onCustomSettingsChange={next => { pushUndo(); setCustomExportSettings(next); }}
          preparingExport={preparingExport}
          showingExportPreview={modelSource === 'custom' && showingExportPreview}
          onPreviewExport={handlePreviewExport}
          onCancelPreparation={cancelExportPreparation}
          canExport={!projectionEditing && !imageLoading && !isBuilding && !modelLoading && (modelSource === 'custom' ? Boolean(mesh) : Boolean(mesh || processedCanvas))}
          isExporting={isExporting}
          triangleCount={mesh?.triangles.length ?? 0}
          paintLeafCount={mesh?.paintLeafCount}
          status={status}
          validationWarning={validationWarning}
          cleanupColorIslands={cleanupColorIslands}
          colorIslandMaxTriangles={colorIslandMaxTriangles}
          triangulateBeforeExport={triangulateBeforeExport}
          onCleanupColorIslandsChange={(enabled) => {
            pushUndo();
            setCleanupColorIslands(enabled);
          }}
          onColorIslandMaxTrianglesChange={(count) => {
            pushUndo();
            setColorIslandMaxTriangles(Math.max(1, Math.min(500, Math.round(count) || 1)));
          }}
          onTriangulateBeforeExportChange={(enabled) => {
            pushUndo();
            setTriangulateBeforeExport(enabled);
          }}
          onExport={() => handleExport()}
          onOpenPrusa={handleExport}
          showPrusaSlicer={canOpenPrusaSlicer()}
          prusaUpload={prusaUpload}
        />
      </section>
      <PrusaHandoffDialog
        upload={prusaUpload}
        handoff={prusaHandoff}
        onCancel={cancelPrusaUpload}
        onDismiss={() => setPrusaHandoff(null)}
      />
    </main>
  );
}
