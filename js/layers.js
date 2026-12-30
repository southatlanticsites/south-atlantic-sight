// Layer registry for South Atlantic Sight (client-facing, public data only).
// To add a layer, add one entry here. Types:
//   arcgis   - a public ArcGIS MapServer drawn by its own server (one image per view) with click lookup
//   image    - an ArcGIS ImageServer (aerial photos)
//   features - a hosted feature layer drawn in the browser
//   custom   - built in app.js (brands, demographics, school zones)
//   grid     - local line data cut into grid cells under data/ (scripts/build_johnston.py), drawn as canvas tiles
(function () {
  const NC1 = 'https://services.nconemap.gov/secure/rest/services/';
  const NCEL = NC1 + 'Elevation/';
  const DOT = 'https://gis11.services.ncdot.gov/arcgis/rest/services/';
  const WAKE = 'https://maps.wakegov.com/arcgis/rest/services/';
  const GSO = 'https://gis.greensboro-nc.gov/arcgis/rest/services/';
  const MECK = 'https://meckgis.mecklenburgcountync.gov/server/rest/services/';

  const STIP = [['TIP', 'Project ID'], ['Route', 'Route'], ['Description', 'Description'], ['Category', 'Funding category'], ['RightOfWayYear', 'Right-of-way year'], ['ConstructionYear', 'Construction year'], ['ProjectCost', 'Estimated cost'], ['Counties', 'Counties'], ['COMMENT', 'Notes']];

  const WATER = { fill: '#2563EB', stroke: '#1D4ED8' };
  window.SIGHT_GROUPS = ['Property', 'Market', 'Transportation', 'Planning and zoning', 'Environment', 'Community', 'Utilities', 'Imagery'];

  window.SIGHT_LAYERS = [
    // ---------- Property
    { id: 'parcels', group: 'Property', name: 'Parcels', type: 'arcgis', swatch: 'line:#E6399B',
      url: NC1 + 'NC1Map_Parcels/MapServer', layers: [1], minZoom: 14, opacity: 0.95,
      note: 'Zoom in to see lines; click a parcel for details. Wake, Durham, Guilford, Forsyth, New Hanover and Johnston come straight from the county: details are live on each click (Johnston weekly) and the lines are refreshed weekly. Every other county comes from NC OneMap, which counties update about quarterly. Where this map keeps its own copy (the Wilmington, Triangle, Triad and Fayetteville areas) parcels keep working when those servers are down.' },

    // ---------- Market
    { id: 'demographics', group: 'Market', name: 'Demographics', type: 'custom', swatch: '#3F7CAC',
      note: 'Census block groups, aged to 2025 with county growth factors. Can also be shaded by daytime workers (2024 Census LEHD jobs, by where people work). Click anywhere for 1, 3 and 5 mile totals.' },
    { id: 'brands', group: 'Market', name: 'Retail brand locations', type: 'custom', swatch: '#B4532A',
      note: 'Coffee, QSR, grocery, big box, convenience and childcare brands. Mainly from each brand\'s store locator (All The Places, newest complete weekly run), with OpenStreetMap (© OpenStreetMap contributors) filling stores the locators miss and brands with no locator feed, such as Harris Teeter and 7 Brew. Refreshed every Monday; click a dot for its source.' },

    // ---------- Transportation
    { id: 'aadt-roads', group: 'Transportation', name: 'Traffic volume by road (2025)', type: 'grid', render: 'volume', grid: 'data/traffic/detail', overview: 'data/traffic/overview', split: 11, byName: true, reach: 0.005, swatch: 'line:#9D174D',
      note: 'NCDOT 2025 average daily traffic for each stretch of road, statewide, with a color for every 5,000 vehicles a day up to 50,000 and one color above that. Main roads show when zoomed out; every road NCDOT publishes a volume for shows from zoom 11, with numbers as you zoom in. Click a spot for the volume on the nearest roads, including both streets at a corner. Most neighborhood streets have no published volume.' },
    { id: 'stip', group: 'Transportation', name: 'NCDOT planned projects (STIP)', type: 'arcgis', swatch: 'line:#D9480F',
      url: DOT + 'NCDOT_STIP/MapServer', layers: [0, 1],
      note: 'NCDOT 2026-2035 State Transportation Improvement Program. Click a project for schedule and cost.',
      identify: [
        { layer: 1, title: 'NCDOT planned project', tol: 6, pick: STIP },
        { layer: 0, title: 'NCDOT planned project', tol: 8, pick: STIP }] },
    { id: 'construction', group: 'Transportation', name: 'NCDOT active construction', type: 'arcgis', swatch: 'line:#B91C1C',
      url: DOT + 'NCDOT_RoadProjects/NCDOT_ActiveConstructionProjects/MapServer', layers: [0, 1],
      note: 'Road projects NCDOT has under contract now.',
      identify: [{ layer: 1, title: 'Active road project', tol: 6 }, { layer: 0, title: 'Active road project', tol: 8 }] },

    // ---------- Planning and zoning
    { id: 'citylimits', group: 'Planning and zoning', name: 'City and town limits', type: 'arcgis', swatch: 'line:#6D28D9',
      url: DOT + 'NCDOT_CityBdy_Poly/MapServer', layers: [0], opacity: 0.55,
      note: 'Municipal boundaries from NCDOT (Powell Bill maps). Recent annexations may lag.',
      identify: [{ layer: 0, title: 'Municipality', tol: 1, pick: [['MunicipalBoundaryName', 'Municipality'], ['CountyName1', 'County'], ['PopulationEstimate', 'Population estimate'], ['PopulationEstimateYear', 'Estimate year']] }] },
    { id: 'etj-wake', group: 'Planning and zoning', name: 'Planning jurisdictions and ETJ (Wake County)', type: 'arcgis', swatch: 'line:#0E7490',
      url: WAKE + 'Jurisdictions/Jurisdictions/MapServer', layers: [1], opacity: 0.6,
      note: 'Which town or county has planning authority, including ETJ areas. Wake County only; no statewide ETJ map is published.',
      identify: [{ layer: 1, title: 'Planning jurisdiction', tol: 1 }] },
    { id: 'zoning', group: 'Planning and zoning', name: 'Zoning', type: 'custom', swatch: '#D9A441', minZoom: 11,
      note: 'Zoning from city and county map services.' },
    { id: 'oz', group: 'Planning and zoning', name: 'Opportunity Zones', type: 'features', swatch: '#15803D', minZoom: 8,
      url: 'https://services.arcgis.com/VTyQ9soqVukalItT/arcgis/rest/services/Opportunity_Zones/FeatureServer/13',
      where: "STUSAB='NC'", kind: 'polygon', style: { fill: '#15803D', stroke: '#166534' },
      title: 'Opportunity Zone', pick: [['GEOID10', 'Census tract']], note: 'Federal Qualified Opportunity Zone census tracts (HUD).' },

    // ---------- Environment
    { id: 'flood', group: 'Environment', name: 'Flood zones', type: 'arcgis', swatch: '#3B82F6', minZoom: 12,
      url: 'https://spartagis.ncem.org/arcgis/rest/services/Public/FRIS_FloodZones/MapServer', layers: [2], opacity: 0.6,
      note: 'North Carolina\'s effective flood maps (NC Floodplain Mapping Program, the state partner that produces FEMA\'s maps here). A screening view, not a flood determination.',
      identify: [{ layer: 2, title: 'Flood zone', tol: 1, pick: [['ZONE_LID_VALUE', 'Zone'], ['ZONESUB_LID_VALUE', 'Description'], ['SFHA_TF', 'In the 100-year floodplain'], ['STATIC_BFE', 'Base flood elevation (ft)']] }] },
    // NCDOT's statewide copy of the federal map: the federal server refused most requests on 2026-12-30 (Mike approved the switch)
    { id: 'wetlands', group: 'Environment', name: 'Wetlands (National Wetlands Inventory)', type: 'features', swatch: '#0F766E', minZoom: 13,
      url: 'https://services.arcgis.com/NuWFvHYDMVmmxMeM/arcgis/rest/services/UWFWS_National_Wetland_Inventory/FeatureServer/0', kind: 'polygon', max: 2000, split: true, fields: 'OBJECTID,WETLAND_TYPE', spot: 'wetland',
      style: { fill: '#0F766E', stroke: '#115E59' }, by: { field: 'WETLAND_TYPE', styles: { 'Freshwater Pond': WATER, Lake: WATER, Riverine: WATER, 'Estuarine and Marine Deepwater': WATER } },
      legend: '<h4>Mapped wetlands</h4><div class="row"><i style="background:rgba(15,118,110,.35);border:1px solid #115E59"></i>Wetland</div><div class="row"><i style="background:rgba(37,99,235,.35);border:1px solid #1D4ED8"></i>Pond, lake, stream or open water</div><p>Zoom 13+ to see them.</p>',
      note: 'US Fish and Wildlife Service National Wetlands Inventory, from the statewide copy NCDOT downloaded in February 2026. Indicative only; a delineation is needed for any site.',
      identify: [{ url: 'https://services.arcgis.com/NuWFvHYDMVmmxMeM/arcgis/rest/services/UWFWS_National_Wetland_Inventory/FeatureServer/0', title: 'Mapped wetland or water', tol: 1, noLimit: true, pick: [['WETLAND_TYPE', 'Type'], ['Attribute', 'Federal code'], ['Acres', 'Size of the whole feature (acres)']] }] },

    { id: 'tanks', group: 'Environment', name: 'Storage tanks and contamination', type: 'custom', swatch: 'dot:#DC2626', minZoom: 12,
      note: 'State records from NC DEQ, Division of Waste Management: underground tank leaks and other spills, gas stations and other sites with registered tanks, former tank sites, dry cleaners, hazardous sites, old landfills and brownfields. Our copy refreshes weekly. Click a spot for every record within 500 feet. Dots can be off by a parcel or more, some former tank sites have no location in the state\'s list, and a spot with no dots is not proof of clean ground. A screening view that does not replace a Phase I environmental report.' },
    { id: 'hydro', group: 'Environment', name: 'Streams, ponds and lakes', type: 'grid', render: 'hydro', grid: 'data/hydro', swatch: 'line:#2563EB', minZoom: 12, reach: 0.01,
      note: 'Statewide USGS National Hydrography Dataset, high resolution (the last USGS release, 2023). Solid lines are perennial streams, dashed are intermittent, dotted are ephemeral; ponds, lakes, rivers and swamps are shaded. Click a spot for the nearest stream or water body, its name and the distance.' },
    { id: 'contours', group: 'Environment', name: 'Topography (contours and ground elevation)', type: 'image', png: true, swatch: 'line:#1F2937', minZoom: 13, opacity: 0.6, z: 8, elev: true,
      url: NCEL + 'DEM03_Contours2_raster/ImageServer', byZoom: [[15, NCEL + 'DEM03_Contours2_raster/ImageServer'], [13, NCEL + 'DEM03_Contours20_raster/ImageServer']],
      note: 'Statewide contours from North Carolina\'s LiDAR elevation program (bare ground, 3-foot grid, flown county by county; flight years vary). 20-foot lines at zoom 13-14, 2-foot lines from zoom 15. Click any spot for its ground elevation. Sites graded after the county\'s flight will differ; a survey governs.' },

    // ---------- Community
    { id: 'schools', group: 'Community', name: 'Public schools', type: 'arcgis', swatch: 'dot:#1D4ED8',
      url: NC1 + 'NC1Map_Education/MapServer', layers: [3], minZoom: 9,
      identify: [{ layer: 3, title: 'Public school', tol: 10, pick: [['school_nam', 'School'], ['phys_addr', 'Address'], ['phys_city', 'City'], ['sch_type', 'Type'], ['bgn_grade', 'Lowest grade'], ['end_grade', 'Highest grade'], ['url_addres', 'Website']] }] },
    { id: 'fire', group: 'Community', name: 'Fire and EMS stations', type: 'arcgis', swatch: 'dot:#DC2626',
      url: 'https://carto.nationalmap.gov/arcgis/rest/services/structures/MapServer', layers: [51], minZoom: 10,
      note: 'USGS National Map structures.',
      identify: [{ layer: 51, title: 'Fire or EMS station', tol: 10, pick: [['name', 'Station'], ['address', 'Address'], ['city', 'City']] }] },
    { id: 'jc-schoolzones', group: 'Community', name: 'School attendance zones: Johnston County', type: 'custom', swatch: 'line:#1E3A8A', minZoom: 9,
      note: 'Johnston County Public Schools elementary, middle and high school zones, from the county GIS site. Pick a level below; click any spot in the county for all three assigned schools.' },
    { id: 'planned', group: 'Community', name: 'Planned schools and fire stations', type: 'custom', swatch: 'dot:#F59E0B', hideWhenEmpty: true,
      note: 'New facilities from school board and city capital plans.' },

    // ---------- Utilities
    { id: 'duke-easements', group: 'Utilities', name: 'Power and gas transmission easements (Duke Energy)', type: 'features', swatch: '#DC2626', minZoom: 13,
      url: 'https://services3.arcgis.com/oX5r75R7mapdoI2F/arcgis/rest/services/DukeTransmission/FeatureServer/0',
      kind: 'polygon', max: 2000, detail: 4000, style: { fill: '#DC2626', stroke: '#B91C1C' }, by: { field: 'Service', styles: { Gas: { fill: '#EAB308', stroke: '#A16207' } } }, spot: 'easement',
      legend: '<h4>Duke Energy transmission easements</h4><div class="row"><i style="background:rgba(220,38,38,.3);border:1px solid #B91C1C"></i>Electric</div><div class="row"><i style="background:rgba(234,179,8,.35);border:1px solid #A16207"></i>Natural gas (Piedmont)</div><p>Zoom 13+ to see them.</p>',
      note: 'Easements Duke Energy and Piedmont Natural Gas hold for large power lines and gas pipelines in North Carolina, published by Duke Energy and updated about monthly. Click a spot for the type and, where Duke lists it, the deed book and page. It leaves out neighborhood lines, other utilities (Dominion, co-ops, cities) and some Duke lines, so a blank spot does not mean there is no easement. For general information only: confirm with a survey and title work, and call 811 before digging.' },
    { id: 'water', group: 'Utilities', name: 'Water lines', type: 'custom', swatch: 'line:#2563EB', minZoom: 11,
      note: 'Public water mains from about 90 utilities in 60 counties, plus fire hydrants from 32 cities and counties where mains are not published (a public hydrant sits on a public main). Mains show from zoom 14, hydrants from 15; thicker lines are larger mains. Click any spot for the nearest public main, its size and distance, and which water system serves the area. Raleigh Water, Charlotte Water, Durham, Winston-Salem, High Point, Wilmington (CFPUA) and Greenville do not publish their mains; most of those show hydrants instead. Some small-town maps are older copies kept by the county and say so.' },
    { id: 'sewer', group: 'Utilities', name: 'Sewer lines', type: 'custom', swatch: 'line:#15803D', minZoom: 11,
      note: 'Public sewer mains from about 80 utilities in 57 counties. Green is gravity sewer, orange is force main (Goldsboro, Burke County and Moore County use their own colors); thicker lines are larger pipes. Pipes show from zoom 14 (Johnston County from 11, Greensboro from 12). Click any spot for the nearest public sewer line, its size and distance. The light green area around Fayetteville is the city and county sewer service agreement area (2020 map). Charlotte Water, Durham, Winston-Salem, High Point, Wilmington (CFPUA) and Greenville do not publish their sewer maps.' },
    { id: 'waterareas', group: 'Utilities', name: 'Water service areas (statewide)', type: 'features', swatch: '#0284C7', minZoom: 9,
      url: 'https://services.arcgis.com/cJ9YHowT8TU7DUyn/arcgis/rest/services/Water_System_Boundaries/FeatureServer/0', where: "Primacy_Agency = 'NC'",
      kind: 'polygon', style: { fill: '#0284C7', stroke: '#0369A1' }, title: 'Water service area', pick: [['PWS_Name', 'Water system'], ['PWSID', 'State ID'], ['Service_Area_Type', 'Type'], ['Population_Served_Count', 'People served'], ['Service_Connections_Count', 'Connections'], ['Symbology_Field', 'Boundary']],
      note: 'EPA map of 1,841 North Carolina water systems, all 100 counties. About two thirds of the boundaries came from the utility or the state; the rest, mostly very small systems, are estimated by EPA and say Modeled. Being inside an area does not guarantee a main at the lot.' },
    { id: 'watersewer', group: 'Utilities', name: 'Public water and sewer service areas (2004)', type: 'arcgis', swatch: '#0284C7',
      url: NC1 + 'NC1Map_Water_Sewer_2004/MapServer', layers: [2, 4], opacity: 0.45, minZoom: 9,
      note: 'Compiled by the state in 2004. Still the best statewide sewer map: EPA\'s newer one mostly reuses it. For water, use the newer layer above.',
      identify: [{ layer: 2, title: 'Public sewer system (2004)', tol: 1, pick: [['sssyname', 'System'], ['wapcs', 'County']] },
                 { layer: 4, title: 'Public water system (2004)', tol: 1, pick: [['wasyname', 'System'], ['wapcs', 'County']] }] },

    // ---------- Imagery
    { id: 'ortho', group: 'Imagery', name: 'NC aerial photos (latest state flight)', type: 'image', swatch: '#4B5563', minZoom: 12,
      url: NC1 + 'Imagery/Orthoimagery_Latest/ImageServer',
      note: 'North Carolina\'s own high-resolution aerials, often newer than the Google satellite view.' }
  ];
})();
