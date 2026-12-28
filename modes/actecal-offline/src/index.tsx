// @ohif/mode-actecal-offline: the viewer of the public offline edition (route /offline/viewer/dicomlocal).
// It is the upstream basic mode (no measurement-tracking prompts; tag browser under More tools) plus
// locked Spectra features: three toolbar buttons and a right-hand panel from @ohif/extension-actecal-offline.
// It does not depend on @ohif/extension-actecal-erp, so it never calls the ERP API.
import { ToolbarService } from '@ohif/core';
import {
  basicLayout,
  basicRoute,
  cornerstone,
  extensionDependencies as basicDependencies,
  mode as basicMode,
  modeInstance as basicModeInstance,
  toolbarButtons as basicButtons,
  toolbarSections as basicSections,
} from '@ohif/mode-basic';
import { id } from './id';

const { TOOLBAR_SECTIONS } = ToolbarService;
const OFFLINE_EXTENSION = '@ohif/extension-actecal-offline';

const premiumButtons = [
  { id: 'SpectraPremiumAI', label: 'AI analysis', icon: 'tab-segmentation', feature: 'ai' },
  { id: 'SpectraPremiumReport', label: 'Report', icon: 'icon-list-view', feature: 'report' },
  { id: 'SpectraPremiumShare', label: 'Share', icon: 'icon-link', feature: 'share' },
].map(button => ({
  id: button.id,
  uiType: 'ohif.toolButton',
  props: {
    icon: button.icon,
    label: button.label,
    tooltip: `${button.label}: available in Actecal Spectra`,
    commands: { commandName: 'showSpectraPremium', commandOptions: { feature: button.feature } },
    evaluate: 'evaluate.action',
  },
}));

export const extensionDependencies = {
  ...basicDependencies,
  [OFFLINE_EXTENSION]: '^1.0.0',
};

const offlineLayout = {
  ...basicLayout,
  props: {
    ...basicLayout.props,
    rightPanels: [cornerstone.measurements, cornerstone.segmentation, `${OFFLINE_EXTENSION}.panelModule.spectraPremium`],
    rightPanelClosed: true,
  },
};

const projectionButtons = [
  { id: 'ProjectionSlabMenu', uiType: 'ohif.toolButtonList', props: { buttonSection: true, icon: 'icon-mpr', label: 'MIP / Slab', tooltip: 'MIP, MinIP, Average & Slab Thickness (mm)' } },
  { id: 'ProjMIP5', uiType: 'ohif.toolButton', props: { icon: 'icon-mpr', label: 'MIP (5 mm)', commands: { commandName: 'setViewportProjectionSlab', commandOptions: { blendMode: 'mip', slabThickness: 5 } }, evaluate: 'evaluate.action' } },
  { id: 'ProjMIP10', uiType: 'ohif.toolButton', props: { icon: 'icon-mpr', label: 'MIP (10 mm)', commands: { commandName: 'setViewportProjectionSlab', commandOptions: { blendMode: 'mip', slabThickness: 10 } }, evaluate: 'evaluate.action' } },
  { id: 'ProjMIP20', uiType: 'ohif.toolButton', props: { icon: 'icon-mpr', label: 'MIP (20 mm)', commands: { commandName: 'setViewportProjectionSlab', commandOptions: { blendMode: 'mip', slabThickness: 20 } }, evaluate: 'evaluate.action' } },
  { id: 'ProjMinIP5', uiType: 'ohif.toolButton', props: { icon: 'icon-mpr', label: 'MinIP (5 mm)', commands: { commandName: 'setViewportProjectionSlab', commandOptions: { blendMode: 'minip', slabThickness: 5 } }, evaluate: 'evaluate.action' } },
  { id: 'ProjAvg5', uiType: 'ohif.toolButton', props: { icon: 'icon-mpr', label: 'Average (5 mm)', commands: { commandName: 'setViewportProjectionSlab', commandOptions: { blendMode: 'avg', slabThickness: 5 } }, evaluate: 'evaluate.action' } },
  { id: 'ProjReset', uiType: 'ohif.toolButton', props: { icon: 'tool-reset', label: 'Thin Slice (Reset)', commands: { commandName: 'setViewportProjectionSlab', commandOptions: { blendMode: 'composite', slabThickness: 0.1 } }, evaluate: 'evaluate.action' } },
];

export const modeInstance = {
  ...basicModeInstance,
  id,
  routeName: 'viewer',
  displayName: 'Spectra free viewer',
  hide: false,
  routes: [{ ...basicRoute, path: 'viewer', layoutInstance: offlineLayout }],
  extensions: extensionDependencies,
  toolbarButtons: [...basicButtons, ...projectionButtons, ...premiumButtons],
  toolbarSections: {
    ...basicSections,
    [TOOLBAR_SECTIONS.primary]: [
      'WindowLevel',
      'windowLevelMenu',
      'Pan',
      'Zoom',
      'StackScroll',
      'MeasurementTools',
      'MPR',
      'ProjectionSlabMenu',
      'Crosshairs',
      'Cine',
      'ImageSliceSync',
      'ReferenceLines',
      'invert',
      'Reset',
      'MoreTools',
      'Layout',
      ...premiumButtons.map(button => button.id),
    ],
    ProjectionSlabMenu: ['ProjMIP5', 'ProjMIP10', 'ProjMIP20', 'ProjMinIP5', 'ProjAvg5', 'ProjReset'],
  },
};

const mode = {
  ...basicMode,
  id,
  modeInstance,
  extensionDependencies,
};

export default mode;
