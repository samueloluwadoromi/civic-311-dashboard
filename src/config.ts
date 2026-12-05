/**
 * Everything specific to the cities. To add one that publishes 311 data on Socrata
 * or ArcGIS, describe it here, add it to `cities` and build its snapshot.
 *
 * The Node scripts import this file directly, so keep it free of browser APIs
 * and of TypeScript syntax that needs compiling (such as enums).
 */
interface CityBase {
  /** Names the city's page and its snapshot file. Lower case, with hyphens. */
  slug: string;
  name: string;
  dataset: {
    /** Address of the data service, without a trailing slash. */
    baseUrl: string;
    /** On ArcGIS, what the names of the yearly files start with. */
    id: string;
    name: string;
    publisher: string;
    /** Human-readable dataset page, linked from the header. */
    pageUrl: string;
  };
  /** The `status` values that count as resolved. */
  closedStatuses: readonly string[];
  /** What the city calls the areas below, in lower case. */
  areaLabel: string;
  /**
   * Areas offered in the filter. `includes` lists the values in the dataset that belong to an area.
   * Without it, that is `value` itself.
   */
  areas: readonly { value: string; label: string; includes?: readonly string[] }[];
  /** The map opens on this box. Locations outside it are treated as errors and left off the map. */
  bounds: { south: number; west: number; north: number; east: number };
  /** Explanations shown with the overview, the complaint types and the areas, and in the footer. */
  notes?: { scope?: string; types?: string; areas?: string; footer?: string };
}

/** Our name for each field, mapped to the dataset's column name. */
interface Fields {
  id: string;
  createdDate: string;
  closedDate: string;
  complaintType: string;
  status: string;
}

/** One dataset for all years, which can also answer questions from the browser. */
export interface SocrataCity extends CityBase {
  kind: 'socrata';
  fields: Fields & { area: string; latitude: string; longitude: string };
  /** Complaint types that are left out of every figure. Say so in `notes.scope`. */
  excludedTypes?: readonly string[];
  /** Left out for cities whose service is too slow or too limited to answer while people wait. */
  live?: {
    /** SoQL that turns the id into a whole number. Map points are sampled by dividing it. */
    idNumber: string;
  };
}

/** One file per year, with locations but without areas. */
export interface ArcgisCity extends CityBase {
  kind: 'arcgis';
  fields: Fields;
  /** The outlines of the areas, used to find the area of each request. */
  areaLayer: { name: string; nameField: string };
  live?: undefined;
}

/** Everything specific to a city. */
export type CityConfig = SocrataCity | ArcgisCity;

/** One area per council or supervisor district, numbered from 1. */
const districts = (count: number, includes?: (number: number) => string[]) =>
  Array.from({ length: count }, (_, index) => ({
    value: String(index + 1),
    label: `District ${index + 1}`,
    ...(includes && { includes: includes(index + 1) }),
  }));

// Column names, statuses and areas verified against each dataset on 2026-12-04.
export const newYork: SocrataCity = {
  kind: 'socrata',
  slug: 'new-york',
  name: 'New York City',
  dataset: {
    baseUrl: 'https://data.cityofnewyork.us',
    id: 'erm2-nwe9',
    name: '311 Service Requests from 2020 to Present',
    publisher: 'NYC Open Data',
    pageUrl: 'https://data.cityofnewyork.us/d/erm2-nwe9',
  },
  fields: {
    id: 'unique_key',
    createdDate: 'created_date',
    closedDate: 'closed_date',
    complaintType: 'complaint_type',
    area: 'borough',
    status: 'status',
    latitude: 'latitude',
    longitude: 'longitude',
  },
  live: { idNumber: 'unique_key::number' },
  closedStatuses: ['Closed'],
  areaLabel: 'borough',
  areas: [
    { value: 'BRONX', label: 'Bronx' },
    { value: 'BROOKLYN', label: 'Brooklyn' },
    { value: 'MANHATTAN', label: 'Manhattan' },
    { value: 'QUEENS', label: 'Queens' },
    { value: 'STATEN ISLAND', label: 'Staten Island' },
  ],
  bounds: { south: 40.49, west: -74.26, north: 40.92, east: -73.69 },
};

export const austin: SocrataCity = {
  kind: 'socrata',
  slug: 'austin',
  name: 'Austin',
  dataset: {
    baseUrl: 'https://data.austintexas.gov',
    id: 'xwdj-i9he',
    name: 'Austin 311 Public Data',
    publisher: 'City of Austin Open Data',
    pageUrl: 'https://data.austintexas.gov/d/xwdj-i9he',
  },
  fields: {
    id: 'sr_number',
    createdDate: 'sr_created_date',
    closedDate: 'sr_closed_date',
    complaintType: 'sr_type_desc',
    area: 'sr_location_council_district',
    status: 'sr_status_desc',
    latitude: 'sr_location_lat',
    longitude: 'sr_location_long',
  },
  // Numbers look like 26-00356108.
  live: { idNumber: "replace(sr_number, '-', '')::number" },
  closedStatuses: ['Closed', 'Duplicate (closed)', 'Closed -Incomplete'],
  areaLabel: 'council district',
  areas: districts(10),
  bounds: { south: 30.08, west: -97.95, north: 30.52, east: -97.5 },
  notes: {
    // From the dataset's department column.
    types:
      'Letters at the start of a type stand for the city department: AE Austin Energy, ' +
      'AFD Fire, AFS Financial Services, APD Police, APH Public Health, APR Parks and Recreation, ' +
      'ARR Austin Resource Recovery (waste), AW Austin Water, DSD Development Services, ' +
      'TPW Transportation and Public Works, WPD Watershed Protection.',
  },
};

export const sanFrancisco: SocrataCity = {
  kind: 'socrata',
  slug: 'san-francisco',
  name: 'San Francisco',
  dataset: {
    baseUrl: 'https://data.sf.gov',
    id: 'vw6y-z8j6',
    name: '311 Cases',
    publisher: 'DataSF',
    pageUrl: 'https://data.sf.gov/d/vw6y-z8j6',
  },
  fields: {
    id: 'service_request_id',
    createdDate: 'requested_datetime',
    closedDate: 'closed_date',
    complaintType: 'service_name',
    area: 'supervisor_district',
    status: 'status_description',
    latitude: 'lat',
    longitude: 'long',
  },
  closedStatuses: ['Closed'],
  areaLabel: 'supervisor district',
  // The dataset has them as 1.0, 2.0 and so on.
  areas: districts(11, (number) => [`${number}`, `${number}.0`]),
  bounds: { south: 37.7, west: -122.52, north: 37.84, east: -122.35 },
  notes: {
    types:
      'MTA is the Municipal Transportation Agency, Muni its public transport, and RPD the Recreation and Parks Department.',
  },
};

/** Whole numbers as text, from the first to the last. */
const numbers = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, index) => String(first + index));

export const chicago: SocrataCity = {
  kind: 'socrata',
  slug: 'chicago',
  name: 'Chicago',
  dataset: {
    baseUrl: 'https://data.cityofchicago.org',
    id: 'v6vf-nfxy',
    name: '311 Service Requests',
    publisher: 'City of Chicago Data Portal',
    pageUrl: 'https://data.cityofchicago.org/d/v6vf-nfxy',
  },
  fields: {
    id: 'sr_number',
    createdDate: 'created_date',
    closedDate: 'closed_date',
    complaintType: 'sr_type',
    area: 'community_area',
    status: 'status',
    latitude: 'latitude',
    longitude: 'longitude',
  },
  // Closed the moment they are recorded. The calls also carry the address of the call centre.
  excludedTypes: ['311 INFORMATION ONLY CALL', 'Aircraft Noise Complaint'],
  closedStatuses: ['Completed', 'Canceled'],
  areaLabel: 'part of the city',
  // 50 wards or 77 community areas are too many to compare. This grouping is the one on
  // https://en.wikipedia.org/wiki/Community_areas_of_Chicago.
  areas: [
    {
      value: 'far-north',
      label: 'Far North Side',
      includes: [...numbers(1, 4), ...numbers(9, 14), ...numbers(76, 77)],
    },
    { value: 'northwest', label: 'Northwest Side', includes: numbers(15, 20) },
    { value: 'north', label: 'North Side', includes: [...numbers(5, 7), ...numbers(21, 22)] },
    { value: 'central', label: 'Central', includes: ['8', ...numbers(32, 33)] },
    { value: 'west', label: 'West Side', includes: numbers(23, 31) },
    {
      value: 'south',
      label: 'South Side',
      includes: [...numbers(34, 43), '60', ...numbers(68, 69)],
    },
    {
      value: 'southwest',
      label: 'Southwest Side',
      includes: [...numbers(56, 59), ...numbers(61, 67)],
    },
    { value: 'far-southwest', label: 'Far Southwest Side', includes: numbers(70, 75) },
    { value: 'far-southeast', label: 'Far Southeast Side', includes: numbers(44, 55) },
  ],
  bounds: { south: 41.64, west: -87.95, north: 42.03, east: -87.52 },
  notes: {
    scope:
      'Leaves out information-only calls and aircraft noise complaints. They were more than half ' +
      'of the city’s records in November 2026, and most are closed the moment they are recorded.',
    areas:
      'The parts group Chicago’s 77 official community areas. The grouping is common, but not official.',
    // Required word for word by https://www.chicago.gov/city/en/narr/foia/data_disclaimer.html.
    footer:
      'This site provides applications using data that has been modified for use from its original ' +
      'source, www.cityofchicago.org, the official website of the City of Chicago. The City of ' +
      'Chicago makes no claims as to the content, accuracy, timeliness, or completeness of any of ' +
      'the data provided at this site. The data provided at this site is subject to change at any ' +
      'time. It is understood that the data provided at this site is being used at one’s own risk.',
  },
};

export const minneapolis: ArcgisCity = {
  kind: 'arcgis',
  slug: 'minneapolis',
  name: 'Minneapolis',
  dataset: {
    baseUrl: 'https://services.arcgis.com/afSMGVsC7QlRK1kZ/ArcGIS/rest/services',
    id: 'Public_311_',
    name: 'Public 311',
    publisher: 'Open Data Minneapolis',
    pageUrl: 'https://opendata.minneapolismn.gov/search?q=public%20311',
  },
  fields: {
    id: 'CASEID',
    createdDate: 'OPENEDDATETIME',
    closedDate: 'CLOSEDDATETIME',
    complaintType: 'TYPENAME',
    status: 'CASESTATUS',
  },
  closedStatuses: ['0'],
  areaLabel: 'community',
  areaLayer: { name: 'Minneapolis_Communities', nameField: 'CommName' },
  areas: [
    { value: 'Calhoun Isle', label: 'Calhoun-Isles' },
    ...[
      'Camden',
      'Central',
      'Longfellow',
      'Near North',
      'Nokomis',
      'Northeast',
      'Phillips',
      'Powderhorn',
      'Southwest',
      'University',
    ].map((name) => ({ value: name, label: name })),
  ],
  bounds: { south: 44.89, west: -93.33, north: 45.052, east: -93.19 },
  notes: {
    types:
      'Types that end in “Open311” are reports that came in through the Open311 interface, which apps use.',
    areas:
      'The city publishes some requests without a location, such as complaints about homes. They count in the citywide figures only.',
  },
};

/** In the order of the city picker. The first one is the site's home page. */
export const cities: readonly CityConfig[] = [newYork, chicago, sanFrancisco, austin, minneapolis];

/** The picture that apps show with a link to the city's page, below `public`. */
export const previewPath = ({ slug }: CityConfig) => `previews/${slug}.png`;

/** Address of a city's page, relative to the site's root. */
export const pagePath = (city: CityConfig) => (city === cities[0] ? '' : `${city.slug}/`);

/** Address of one of a city's data files, relative to the site's root and to public/. */
export const dataPath = (city: CityConfig, name: string) => `data/${city.slug}/${name}.json`;

/** Dashboard choices that apply to any city. */
export const settings = {
  /** Date ranges in days. The page opens on the longest one. */
  rangeDays: [7, 30],
  /** Complete months to keep. Two years, so that a year can be compared with the one before. */
  historyMonths: 24,
  /** How many complaint types the chart shows. */
  topTypeCount: 10,
  /** How many complaint types the filter offers: the most common ones of the last 12 months. */
  typeOptionCount: 20,
  /** How often refresh-snapshot.yml runs, and how far a city's data may lag before the page says so. */
  refreshDays: 7,
  usualDelayDays: 7,
  /** Complete months that every refresh downloads again, because their requests are still being closed. */
  refreshMonths: 2,
  /** Upper limit on the points sampled for the map. */
  mapSampleSize: 2000,
  /** Where the browser remembers the light or dark theme. Other sites of the same owner share that place. */
  themeKey: 'civic-311-dashboard-theme',
  /** Size of the link preview pictures in pixels, which is what most apps ask for. */
  preview: { width: 1200, height: 630 },
  /** Leaflet tile address. Check the provider's usage policy before changing it. */
  tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  /** HTML credit required by the tile provider, shown on the map. */
  tileAttribution:
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
} as const;
