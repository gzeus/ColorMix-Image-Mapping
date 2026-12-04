import { useId, useState, type KeyboardEvent } from 'react';
import type { CustomExportSettings } from '../lib/geometry/useCustomExport';
import type { PrusaTarget } from '../lib/export/prusaImport';
import { bundledProjectTemplates, type ProjectTemplate } from '../lib/export/prusaProjectTemplate';

type Props = {
  projectExport: boolean;
  onProjectExportChange: (enabled: boolean) => void;
  projectTemplateId: string;
  onProjectTemplateIdChange: (id: string) => void;
  projectTemplate: ProjectTemplate | null | undefined;
  onLoadProjectTemplate: (file: File) => void;
  templateLoading: boolean;
  templateError: string | null;
  onOpenPrusa: (target: PrusaTarget) => void;
  showPrusaSlicer: boolean;
  prusaUpload: { target: PrusaTarget; progress: number | null } | null;
  prusaHandoff: { target: PrusaTarget; url: string } | null;
  onCancelPrusaUpload: () => void;
  customModel?: boolean;
  editingProjection?: boolean;
  importedPainting?: boolean;
  exportTarget: 'current' | 'baked';
  onExportTargetChange: (target: 'current' | 'baked') => void;
  hasBakedTexture: boolean;
  customSettings: CustomExportSettings;
  onCustomSettingsChange: (settings: CustomExportSettings) => void;
  onPreviewExport: () => void;
  onCancelPreparation: () => void;
  preparingExport: boolean;
  showingExportPreview: boolean;
  canExport: boolean;
  isExporting: boolean;
  triangleCount: number;
  paintLeafCount?: number;
  status: string;
  validationWarning: string | null;
  cleanupColorIslands: boolean;
  colorIslandMaxTriangles: number;
  triangulateBeforeExport: boolean;
  onCleanupColorIslandsChange: (enabled: boolean) => void;
  onColorIslandMaxTrianglesChange: (count: number) => void;
  onTriangulateBeforeExportChange: (enabled: boolean) => void;
  onExport: () => void;
};

export function ExportPanel({
  projectExport, onProjectExportChange, projectTemplateId, onProjectTemplateIdChange,
  projectTemplate, onLoadProjectTemplate, templateLoading, templateError,
  onOpenPrusa, showPrusaSlicer, prusaUpload, prusaHandoff, onCancelPrusaUpload,
  customModel, editingProjection, importedPainting, exportTarget, onExportTargetChange, hasBakedTexture,
  customSettings,
  onCustomSettingsChange,
  onPreviewExport,
  onCancelPreparation,
  preparingExport,
  showingExportPreview,
  canExport,
  isExporting,
  triangleCount,
  paintLeafCount,
  status,
  validationWarning,
  cleanupColorIslands,
  colorIslandMaxTriangles,
  triangulateBeforeExport,
  onCleanupColorIslandsChange,
  onColorIslandMaxTrianglesChange,
  onTriangulateBeforeExportChange,
  onExport,
}: Props) {
  const [activeTab, setActiveTab] = useState<'export' | 'advanced'>('export');
  const tabId = useId();
  const changeTab = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 'export' : event.key === 'End' ? 'advanced' : activeTab === 'export' ? 'advanced' : 'export';
    setActiveTab(next);
    document.getElementById(`${tabId}-${next}-tab`)?.focus();
  };
  return (
    <section className={`export-bar${customModel ? ' custom-export' : ''}`}>
      <div className="export-content">
        <div className="export-header">
          <div className="export-tabs" role="tablist" aria-label="Export options">
            {(['export', 'advanced'] as const).map(tab => <button key={tab} type="button" role="tab"
              id={`${tabId}-${tab}-tab`} aria-controls={`${tabId}-${tab}-panel`} aria-selected={activeTab === tab}
              tabIndex={activeTab === tab ? 0 : -1} onKeyDown={changeTab} onClick={() => setActiveTab(tab)}>
              {tab === 'export' ? 'Export' : 'Advanced'}
            </button>)}
          </div>
        </div>
        <div className="export-summary" id={`${tabId}-export-panel`} role="tabpanel" aria-labelledby={`${tabId}-export-tab`} hidden={activeTab !== 'export'}>
          <strong>{triangleCount.toLocaleString()} triangles{showingExportPreview ? ' · export preview' : ''}</strong>
          <p>{projectExport ? `PS3 project · ${projectTemplate?.name ?? 'Choose a printer template in Advanced'}` : 'Printer-neutral 3MF · no slicer presets'}</p>
          {paintLeafCount !== undefined && <p>{paintLeafCount.toLocaleString()} paint regions · original mesh</p>}
        </div>
        <div className="export-advanced" id={`${tabId}-advanced-panel`} role="tabpanel" aria-labelledby={`${tabId}-advanced-tab`} hidden={activeTab !== 'advanced'}>
          <div className="project-export-settings">
            <label className="field"><span>3MF export mode</span>
              <select aria-label="3MF export mode" disabled={editingProjection || isExporting || preparingExport} value={projectExport ? 'ps3' : 'neutral'} onChange={e => onProjectExportChange(e.target.value === 'ps3')}>
                <option value="neutral">Printer-neutral · PS2.9.7</option>
                <option value="ps3">PrusaSlicer 3 · printer project</option>
              </select>
            </label>
            {projectExport ? <>
              <label className="field"><span>Printer template</span>
                <select aria-label="Printer template" disabled={editingProjection || isExporting || preparingExport} value={projectTemplateId} onChange={e => onProjectTemplateIdChange(e.target.value)}>
                  {Object.entries(bundledProjectTemplates).map(([id, template]) => <option key={id} value={id}>{template.name}</option>)}
                  <option value="custom">Upload my PrusaSlicer project…</option>
                </select>
              </label>
              {projectTemplateId === 'custom' && <label className="file-button">
                <input aria-label="Upload printer project" type="file" accept=".3mf" disabled={editingProjection || isExporting || preparingExport || templateLoading} onChange={e => { const file = e.target.files?.[0]; if (file) onLoadProjectTemplate(file); e.target.value = ''; }} />
                {templateLoading ? 'Reading project…' : projectTemplate ? 'Replace template…' : 'Choose 3MF project…'}
              </label>}
              {projectTemplate && <p className="helper-copy">{projectTemplate.name} · {projectTemplate.slots} filament slots<br />{projectTemplate.printer}</p>}
              {templateError && <p className="warning" role="alert">{templateError}</p>}
              <p className="helper-copy">Uses the selected template’s printer, print and filament presets. Your model replaces any existing models; painting and mixing recipes are mapped to its filament slots. Templates stay in this tab until reload.</p>
            </> : <p className="helper-copy">Includes painting and ColorMix recipes without printer, print or filament presets. For PS3 ColorMix, select a printer project above.</p>}
          </div>
          {customModel && <label className="field"><span>Export content</span><select aria-label="Export content" disabled={editingProjection || isExporting || preparingExport} value={exportTarget} onChange={e => onExportTargetChange(e.target.value as 'current' | 'baked')}>
            <option value="current">Export current preview</option>
            <option value="baked" disabled={!hasBakedTexture}>Export last baked texture</option>
          </select></label>}
          {customModel && exportTarget === 'baked' && <span className="helper-copy">Exports the last baked result, including earlier textures and any imported painting. Unbaked edits and changes to export settings are excluded.</span>}

          {customModel && <label className="field"><span>Color storage</span><select disabled={editingProjection || isExporting || preparingExport || importedPainting || customModel && exportTarget === 'baked'} value={customSettings.encoding} onChange={e => onCustomSettingsChange({ ...customSettings, encoding: e.target.value as CustomExportSettings['encoding'] })}>
            <option value="subtriangle">PrusaSlicer paint · original mesh</option><option value="geometry">Subdivided mesh · legacy</option>
          </select></label>}
          <label className="check-row"><input type="checkbox" disabled={editingProjection || isExporting || preparingExport || customModel && exportTarget === 'baked'} checked={triangulateBeforeExport} onChange={(event) => onTriangulateBeforeExportChange(event.target.checked)} /> {customModel && customSettings.encoding === 'subtriangle' ? 'Extra paint detail on export' : 'Triangulate detail on export'}</label>
          {customModel && triangulateBeforeExport && <>
            <label className="field"><span>Export detail</span><select disabled={editingProjection || isExporting || preparingExport || customModel && exportTarget === 'baked'} value={customSettings.multiplier} onChange={e => onCustomSettingsChange({ ...customSettings, multiplier: Number(e.target.value) })}>
              <option value={2}>2× finer</option><option value={4}>4× finer</option>
            </select></label>
            <label className="field"><span>{customSettings.encoding === 'subtriangle' ? 'Paint sampling budget' : 'Triangle budget'}</span><select disabled={editingProjection || isExporting || preparingExport || customModel && exportTarget === 'baked'} value={customSettings.budget} onChange={e => onCustomSettingsChange({ ...customSettings, budget: Number(e.target.value) })}>
              <option value={1000000}>1 million</option><option value={2000000}>2 million · more memory</option>
            </select></label>
          </>}
          <label className="check-row"><input type="checkbox" disabled={editingProjection || isExporting || preparingExport || customModel && exportTarget === 'baked'} checked={cleanupColorIslands} onChange={(event) => onCleanupColorIslandsChange(event.target.checked)} /> Clean small color islands</label>
          {cleanupColorIslands ? (
            <label className="export-number-row">
              <span>{customModel ? 'Max island mm²' : 'Max island tris'}</span>
              <input type="number" disabled={editingProjection || isExporting || preparingExport || customModel && exportTarget === 'baked'} min={customModel ? 0.001 : 1} max={customModel ? 10 : 500} step={customModel ? 0.01 : 1} value={customModel ? customSettings.islandAreaMm2 : colorIslandMaxTriangles} onChange={(event) => {
                const value = Number(event.target.value);
                if (customModel) onCustomSettingsChange({ ...customSettings, islandAreaMm2: Math.max(0.001, Math.min(10, value || 0.001)) });
                else onColorIslandMaxTrianglesChange(value);
              }} />
            </label>
          ) : null}
          {customModel && <>
            {customSettings.encoding === 'subtriangle' && <span className="helper-copy">Keeps the original geometry and stores detail as editable PrusaSlicer paint. Paint still needs processing memory.</span>}
            <span className="helper-copy">Extra detail resamples the image. Cleanup can remove tiny lettering; preview the export to check it. Larger budgets take more time and memory.</span>
          </>}
        </div>
        <div className="export-status" role="status">
          <p>{status}</p>
          {validationWarning ? <p className="warning">{validationWarning}</p> : null}
        </div>
        {prusaUpload && <div className="prusa-upload">
          <label>
            <span>{prusaUpload.progress === null ? 'Preparing 3MF' : prusaUpload.progress === 100 ? 'Finishing upload' : `Uploading ${prusaUpload.progress}%`} for {prusaUpload.target === 'easyprint' ? 'EasyPrint' : 'PrusaSlicer'}…</span>
            <progress aria-label="Prusa upload progress" max="100" value={prusaUpload.progress ?? undefined} />
          </label>
          <button type="button" onClick={onCancelPrusaUpload}>Cancel handoff</button>
        </div>}
        {prusaHandoff && <p className="prusa-handoff">
          <a href={prusaHandoff.url} target={prusaHandoff.target === 'easyprint' ? '_blank' : undefined} rel="noopener noreferrer">
            {prusaHandoff.target === 'easyprint' ? 'Continue to EasyPrint' : 'Open PrusaSlicer again'}
          </a>
          <span className="helper-copy">This handoff link expires 30 minutes after upload.</span>
        </p>}
        <p className="helper-copy export-note">Slicer buttons upload your 3MF temporarily to Prusa. Export 3MF saves a local copy.</p>
      </div>
      <div className="export-actions">
        {customModel && <button type="button" disabled={!canExport || isExporting || preparingExport} onClick={onPreviewExport}>Preview export</button>}
        {preparingExport && !prusaUpload && <button type="button" onClick={onCancelPreparation}>Cancel preparation</button>}
        <button type="button" className="primary-button" disabled={!canExport || isExporting || preparingExport} onClick={onExport}>
          {isExporting ? 'Exporting...' : 'Export 3MF'}
        </button>
        <button type="button" className="slicer-brand-button easyprint-button" aria-label="Open in EasyPrint" disabled={!canExport || isExporting || preparingExport} onClick={() => onOpenPrusa('easyprint')}>
          <span>Print with</span>
          <img className="easyprint-logo" src={new URL('../assets/easyprint.svg', import.meta.url).href} alt="" aria-hidden="true" />
        </button>
        {showPrusaSlicer && <button type="button" className="slicer-brand-button prusaslicer-button" aria-label="Open in PrusaSlicer" disabled={!canExport || isExporting || preparingExport} onClick={() => onOpenPrusa('prusaslicer')}>
          <img className="prusaslicer-logo" src={new URL('../assets/prusaslicer.svg', import.meta.url).href} alt="" aria-hidden="true" />
          <span>Open in <strong>PrusaSlicer</strong></span>
        </button>}
      </div>
    </section>
  );
}
