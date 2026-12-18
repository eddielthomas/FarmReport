// =============================================================================
// action-cards/checklists.mjs: what to check on the ground, by kind of alert.
// -----------------------------------------------------------------------------
// Every step is a check to make, never a prescription: no product names, no rates,
// no doses, and nothing that says what is wrong. The wording is ours; where each step
// comes from is in SOURCES and in docs/features/action-cards.md.
//
// A step's `key` is what a tick is stored under. Never give a key a new meaning:
// a step that changes meaning gets a new key, so old ticks do not turn into a claim
// that someone did something else.
// =============================================================================

// University extension pages the steps are drawn from. Read on 2026-12-18.
export const SOURCES = {
  'isu-scouting': { publisher: 'Iowa State University Extension and Outreach', title: 'Crop Scouting Basics',
    url: 'https://crops.extension.iastate.edu/encyclopedia/crop-scouting-basics' },
  'udel-troubleshoot': { publisher: 'University of Delaware Cooperative Extension', title: 'How to Scout and Troubleshoot Problems in Crops',
    url: 'https://www.udel.edu/content/dam/udelImages/canr/pdfs/extension/factsheets/Problems-Crops.pdf' },
  'umn-imagery': { publisher: 'University of Minnesota Extension', title: "Strategic Farming: Let's talk crops! session talks drones in row crop agriculture",
    url: 'https://blog-crop-news.extension.umn.edu/2025/03/strategic-farming-lets-talk-crops_25.html' },
  'psu-frost': { publisher: 'Penn State Extension', title: 'Frost, Critical Temperatures, and Frost Protection',
    url: 'https://extension.psu.edu/frost-critical-temperatures-and-frost-protection' },
  'ndsu-frost': { publisher: 'North Dakota State University Extension', title: 'Farmers should assess corn and soybeans for frost and freeze damage',
    url: 'https://www.ag.ndsu.edu/news/newsreleases/farmers-should-assess-corn-and-soybeans-for-frost-and-freeze-damage' },
  'psu-heat': { publisher: 'Penn State Extension', title: 'Preventing Heat Illnesses in Agriculture',
    url: 'https://extension.psu.edu/preventing-heat-illnesses-in-agriculture' },
  'udel-heat': { publisher: 'University of Delaware Cooperative Extension', title: 'More Heat (Weekly Crop Update)',
    url: 'https://sites.udel.edu/weeklycropupdate/?p=3175' },
  'uconn-wind': { publisher: 'University of Connecticut Extension', title: 'Preparing Farm Operations for Extreme Fall and Winter Weather',
    url: 'https://extension.uconn.edu/?p=20117' },
  'unl-wind': { publisher: 'University of Nebraska-Lincoln Extension', title: 'Wind-Damage to Corn (CropWatch)',
    url: 'https://cropwatch.unl.edu/2020/wind-damage-corn' },
  'uvm-flood': { publisher: 'University of Vermont Extension', title: 'Preparing Farms for Potential Flooding',
    url: 'https://uvm.edu/vtvegandberry/factsheets/PreparingFarmsPotentialFlooding.pdf' },
  'uconn-rain': { publisher: 'University of Connecticut Extension', title: 'Preparing for Heavy Rain: What Residents and Farmers Can Do',
    url: 'https://extension.uconn.edu/?p=17221' },
  'purdue-ponding': { publisher: 'Purdue University Extension', title: 'Effects of Flooding or Ponding on Corn Prior to Tasseling',
    url: 'https://www.agry.purdue.edu/ext/corn/news/timeless/pondingyoungcorn.html' },
};

// Steps shared by the two greenness lists.
const WALK = { key: 'walk', text: 'Walk the zone in a W or zigzag, so you see all of it and not only the edges.' };
const PATTERN = { key: 'pattern', text: 'Note where it shows: the whole zone, patches, certain rows, the edges, or wet and dry spots. See if it lines up with equipment passes.' };
const PLANTS = { key: 'plants', text: 'Look closely at a few plants where it looks worst and a few healthy ones nearby: leaves, stems and roots, old growth and new.' };
const SOIL = { key: 'soil', text: 'Check the soil there: is it too dry or too wet? If you irrigate, check that water is reaching this zone.' };
const RECORD = { key: 'record', text: 'Take photos and write down what you saw and where, with the date.' };
const ASK = { key: 'ask', text: 'Not sure what it is? Take a sample that includes the edge between healthy and affected plants to your county extension office or crop adviser before you act.' };
const GROUND = ['umn-imagery', 'isu-scouting', 'udel-troubleshoot'];

export const LISTS = {
  'greenness-drop': {
    about: 'The satellite shows where greenness fell, not why. These checks help you find out on the ground.',
    steps: [
      { key: 'planned-work', text: 'Think back over the last few weeks. Was this zone harvested, mowed, grazed or tilled, or was anything applied? Planned work can explain a drop.' },
      WALK, PATTERN, PLANTS, SOIL, RECORD, ASK,
    ],
    sources: GROUND,
  },
  'below-minimum': {
    about: 'Greenness in this zone is under the minimum you set. That does not say why.',
    steps: [
      { key: 'stage', text: 'Check that the minimum still fits. Is low greenness normal for this crop right now, for example just planted, ripening or harvested?' },
      WALK, PATTERN, PLANTS, SOIL, RECORD, ASK,
    ],
    sources: GROUND,
  },
  frost: {
    about: 'This comes from a forecast for the whole farm. It can be wrong, and low spots get colder.',
    steps: [
      { key: 'forecast', text: 'Look at the forecast again the evening before. Forecasts change.' },
      { key: 'sensitive', text: 'List which crops and fields are at a stage that cold can hurt. How much cold a crop takes changes with its growth stage.' },
      { key: 'low-spots', text: 'Find your low spots. Cold air flows downhill and settles there.' },
      { key: 'thermometer', text: 'Put a thermometer in the lowest spot, at the height of the crop, and check that it reads right.' },
      { key: 'equipment', text: 'If you use covers, wind machines or frost irrigation, check that they are ready and working before the cold night.' },
      { key: 'after', text: 'After the cold night, wait several days before judging the damage. Tissue can still look green while it is dying.' },
    ],
    sources: ['psu-frost', 'ndsu-frost'],
  },
  heat: {
    about: 'This comes from a forecast for the whole farm. It can be wrong.',
    steps: [
      { key: 'people', text: 'Plan the work so people stay safe: heavy jobs in the cool of the morning or evening, with water, shade and rest breaks. Watch each other for signs of heat illness.' },
      { key: 'moisture', text: 'Check soil moisture in each zone before the heat arrives.' },
      { key: 'irrigation', text: 'If you irrigate, check that the system works and can keep up. Water helps, but it cannot fully make up for extreme heat.' },
      { key: 'sensitive', text: 'Note which crops are flowering or setting fruit. Heat can reduce pollination.' },
      { key: 'after', text: 'Afterwards, walk the crop and look for wilting, and for sunscald on fruit where leaves gave less cover.' },
    ],
    sources: ['psu-heat', 'udel-heat'],
  },
  wind: {
    about: 'This comes from a forecast for the whole farm. It can be wrong.',
    steps: [
      { key: 'loose', text: 'Collect or tie down anything the wind could carry.' },
      { key: 'tunnels', text: 'Close up greenhouses and high tunnels if the temperature allows. Add weight to row covers, or take them off.' },
      { key: 'trees', text: 'Move animals, equipment and supplies away from trees.' },
      { key: 'after-buildings', text: 'Afterwards, walk the fence lines and check buildings, tunnels and covers for damage.' },
      { key: 'after-crops', text: 'Look for plants that are leaning, flattened or snapped. Leaning plants may recover, so wait and watch before deciding anything. Call your crop insurance agent if there is damage.' },
      { key: 'photos', text: 'Photograph any damage, with the date.' },
    ],
    sources: ['uconn-wind', 'unl-wind', 'uconn-rain'],
  },
  rain: {
    about: 'This comes from a forecast for the whole farm. It can be wrong in either direction.',
    steps: [
      { key: 'forecast', text: 'Keep an eye on the forecast as the rain gets closer.' },
      { key: 'drains', text: 'Check that ditches, culverts and drains are clear of debris.' },
      { key: 'move', text: 'Move equipment, pumps, feed and supplies out of low-lying fields and away from stream banks.' },
      { key: 'animals', text: 'Make sure animals can get to higher ground.' },
      { key: 'materials', text: 'Lift or secure fuel, fertilizer and other stored materials that water could ruin or wash away.' },
      { key: 'after', text: 'Afterwards, note where water stood and for how many days. Give plants a few days after the water drains before judging them.' },
      { key: 'photos', text: 'Photograph any damage, with the date.' },
    ],
    sources: ['uvm-flood', 'uconn-rain', 'purdue-ponding'],
  },
  general: {
    about: 'General checks for any alert.',
    steps: [
      { key: 'read', text: 'Read what the alert says was seen, and when.' },
      { key: 'look', text: 'Go and look before you act. Take in the big picture first, then the details.' },
      { key: 'recall', text: 'Think back: what work was done there lately, and what was the weather?' },
      { key: 'compare', text: 'Compare with what is normal for this crop at this stage, and with nearby ground that looks fine.' },
      RECORD,
      { key: 'ask', text: 'Not sure? Ask your county extension office or crop adviser before you act.' },
    ],
    sources: ['udel-troubleshoot', 'isu-scouting'],
  },
};

// The platform's own alerts, and the capability a customer needs to read each. Only
// these get a card. Alerts that features raise are not listed: only the platform knows
// which capability each belongs to (each feature's `alertKinds`), and the kit does not
// offer that yet. Until it does, the server cannot tell whether the customer may read
// such an alert, so it gives no card for it and refuses ticks and notes on it. The
// general list below is kept for the day the kit can answer.
export const MADE_BY = {
  'greenness-drop': 'change-alerts', 'below-minimum': 'change-alerts',
  frost: 'weather-alerts', heat: 'weather-alerts', wind: 'weather-alerts', rain: 'weather-alerts',
};

// Kinds that are always about one zone. With no zone left on such an alert, the zone
// was removed after the alert was raised; it does not make the alert about the farm.
export const ZONE_KINDS = new Set(['greenness-drop', 'below-minimum']);
