/** The parts of the page that load and save on their own. One tag in edit-merchant.component.html for each. */
export type SectionId =
  | 'basic' | 'bank' | 'acquirers' | 'routing' | 'terminals' | 'tdr' | 'velocity' | 'webhooks' | 'tokens' | 'mcp' | 'other';

export interface Tab {
  id: string;
  label: string;
  /** What is on screen here. A section may be in several tabs; it is still one component with one save. */
  sections: SectionId[];
}

export interface Area {
  id: string;
  label: string;
  tabs: Tab[];
}

/** Every place on the page. The address keeps the open one as `?area=fees&tab=payment`. */
export const AREAS: Area[] = [
  { id: 'overview', label: 'Overview', tabs: [] },
  {
    id: 'business', label: 'Business', tabs: [
      { id: 'details', label: 'Details', sections: ['basic'] },
      { id: 'emails', label: 'Emails', sections: ['other'] },
    ],
  },
  {
    id: 'payments', label: 'Payments', tabs: [
      { id: 'methods', label: 'Payment methods', sections: ['bank'] },
      { id: 'acquirers', label: 'Acquirers', sections: ['acquirers'] },
      { id: 'routing', label: 'Routing rules', sections: ['routing'] },
      { id: 'terminals', label: 'Terminals', sections: ['terminals'] },
      { id: 'checkout', label: 'Checkout page', sections: ['other'] },
    ],
  },
  {
    id: 'fees', label: 'Fees', tabs: [
      { id: 'payment', label: 'Payment fees', sections: ['tdr'] },
      { id: 'refunds', label: 'Refunds and surcharges', sections: ['other'] },
      { id: 'settlement', label: 'Settlement and costs', sections: ['other'] },
    ],
  },
  {
    id: 'safety', label: 'Safety', tabs: [
      { id: 'lists', label: 'Block and allow lists', sections: ['velocity', 'other'] },
      { id: 'limits', label: 'Spending limits', sections: ['velocity'] },
    ],
  },
  {
    id: 'developers', label: 'Developers', tabs: [
      { id: 'keys', label: 'Keys and security', sections: ['basic', 'other'] },
      { id: 'webhooks', label: 'Webhooks', sections: ['webhooks'] },
      { id: 'status', label: 'Status checks', sections: ['other'] },
      { id: 'saved-cards', label: 'Saved cards', sections: ['tokens', 'other'] },
      { id: 'ai', label: 'AI access', sections: ['mcp'] },
    ],
  },
];

/** A place as text: `fees/payment`, or `overview`. */
export type Place = string;

export interface OpenPlace {
  area: Area;
  tab: Tab | null;
  place: Place;
}

/** The place the address asks for. Anything unknown opens the overview, or the first tab of the area. */
export function findPlace(area: string | null, tab: string | null): OpenPlace {
  const found = AREAS.find(a => a.id === area) ?? AREAS[0];
  const open = found.tabs.find(t => t.id === tab) ?? found.tabs[0] ?? null;
  return { area: found, tab: open, place: open ? `${found.id}/${open.id}` : found.id };
}

export const parsePlace = (place: Place): OpenPlace => {
  const [area, tab] = place.split('/');
  return findPlace(area, tab ?? null);
};

/** "Fees, Payment fees" */
export const placeName = (place: Place): string => {
  const { area, tab } = parsePlace(place);
  return tab ? `${area.label}, ${tab.label}` : area.label;
};
