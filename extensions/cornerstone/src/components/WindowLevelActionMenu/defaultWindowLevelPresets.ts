// The following are the default window level presets and can be further
// configured via the customization service.
const defaultWindowLevelPresets = {
  CT: [
    { id: 'ct-soft-tissue', description: 'Soft tissue', window: '400', level: '40' },
    { id: 'ct-lung', description: 'Lung', window: '1500', level: '-600' },
    { id: 'ct-bone', description: 'Bone', window: '2500', level: '480' },
    { id: 'ct-brain', description: 'Brain', window: '80', level: '40' },
    { id: 'ct-liver', description: 'Liver', window: '150', level: '90' },
    { id: 'ct-mediastinum', description: 'Mediastinum', window: '350', level: '50' },
    { id: 'ct-angio', description: 'Angio / CTA', window: '600', level: '160' },
    { id: 'ct-stroke', description: 'Stroke (Narrow Brain)', window: '40', level: '40' },
  ],

  MR: [
    { id: 'mr-default', description: 'Standard Soft Tissue', window: '600', level: '300' },
    { id: 'mr-high-contrast', description: 'High Contrast', window: '350', level: '175' },
    { id: 'mr-fluid', description: 'Fluid / Wide', window: '1200', level: '500' },
  ],

  PT: [
    { id: 'pt-default', description: 'Default', window: '5', level: '2.5' },
    { id: 'pt-suv-3', description: 'SUV', window: '0', level: '3' },
    { id: 'pt-suv-5', description: 'SUV', window: '0', level: '5' },
    { id: 'pt-suv-7', description: 'SUV', window: '0', level: '7' },
    { id: 'pt-suv-8', description: 'SUV', window: '0', level: '8' },
    { id: 'pt-suv-10', description: 'SUV', window: '0', level: '10' },
    { id: 'pt-suv-15', description: 'SUV', window: '0', level: '15' },
  ],
};

export default defaultWindowLevelPresets;
