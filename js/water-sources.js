// Public water main layers, one entry per utility layer (tested Nov 2026). Johnston County Public Utilities is
// self-hosted (data/joco/water). Same fields as sewer-sources.js: n, u, b, w filter, f {d diameter, m material, y year, o owner}.
// Not public (Dec 2026): Raleigh Water (login required), Durham (login required), Greensboro, Burlington, CFPUA, Fayetteville PWC, Holly Springs.
// Fuquay-Varina's server is behind Cloudflare, which blocks LIKE filters: keep its filters to plain = and AND.
window.SIGHT_WATER = [
  { n: 'Town of Fuquay-Varina', u: 'https://gis1.fuquay-varina.org/server/rest/services/Public/All_Utilities/MapServer/15', b: [-78.87, 35.52, -78.64, 35.673], w: "ownedby = 'FV' AND wline_subtype = 1 AND diameter >= 2", f: { d: 'diameter', m: 'material', y: 'year_built' } },
  { n: 'Town of Cary (Cary, Morrisville, Wake RTP)', u: 'https://maps-apis.carync.gov/server/rest/services/Infrastructure/WaterDistribution/MapServer/24', b: [-78.952, 35.649, -78.725, 35.9], f: { d: 'DIAMETER', m: 'MATERIAL', y: 'INSTALLDATE' } },
  { n: 'Town of Apex', u: 'https://gis.apexnc.org/server/rest/services/Operational/Apex_WaterSystem/MapServer/13', b: [-78.964, 35.666, -78.799, 35.781], w: 'ACTIVEFLAG IS NULL OR ACTIVEFLAG <> 0', f: { d: 'DIAMETER', m: 'MATERIAL', y: 'INSTALL_YR' } },
  { n: 'Orange County utilities map', u: 'https://gis.orangecountync.gov/arcgis/rest/services/AGOL/Utilities/MapServer/3', b: [-79.368, 35.857, -78.982, 36.175], f: { d: 'Pipe_Size', m: 'MATERIAL', o: 'Utility_Co' } },
  { n: 'Town of Smithfield', u: 'https://services3.arcgis.com/xKbvijdNdEqtlvpl/arcgis/rest/services/Smithfield_Water_Map__Public_WFL1/FeatureServer/54', b: [-78.417, 35.462, -78.301, 35.566], w: "STATUS_1 IS NULL OR STATUS_1 NOT IN ('PROPOSED', 'ABANDONED', 'INACTIVE', 'OUT OF SERVICE', 'RAW_WATER_INLET')", f: { d: 'DIAMETER', m: 'MATERIAL_1' } },
  { n: 'City of Sanford', u: 'https://services7.arcgis.com/LUfTdS74clzPPde3/arcgis/rest/services/Sanford_Utilities/FeatureServer/17', b: [-79.323, 35.304, -78.985, 35.619], w: "LifecycleStatus IS NULL OR LifecycleStatus NOT IN ('Proposed', 'Abandoned')", f: { d: 'Diameter', m: 'Material', y: 'InstallDate' } },
  { n: 'Harnett Regional Water', u: 'https://gis.harnett.org/arcgis/rest/services/Public_Utilities/PU_Master_Water/MapServer/14', b: [-79.225, 35.173, -78.529, 35.595], f: { d: 'DIAMETER', m: 'MATERIAL', y: 'YEAR_CONST', o: 'OWNER' } },
  { n: 'Town of Angier (Harnett County map)', u: 'https://gis.harnett.org/arcgis/rest/services/Public_Utilities/PU_General/MapServer/17', b: [-78.78, 35.457, -78.712, 35.548], f: { d: 'DIAMETER' } },
  { n: 'Town of Coats (Harnett County map)', u: 'https://gis.harnett.org/arcgis/rest/services/Public_Utilities/PU_General/MapServer/18', b: [-78.7, 35.391, -78.645, 35.438], f: { d: 'Size', m: 'Material' } },
  { n: 'Town of Lillington (Harnett County map)', u: 'https://gis.harnett.org/arcgis/rest/services/Public_Utilities/PU_General/MapServer/19', b: [-78.856, 35.337, -78.778, 35.423], w: "Status IS NULL OR Status <> 'INACTIVE'", f: { d: 'DIAMETER', m: 'MATERIAL' } },
  { n: 'City of Dunn (Harnett County map)', u: 'https://gis.harnett.org/arcgis/rest/services/Dunn/Dunn_Water_311/MapServer/7', b: [-78.766, 35.119, -78.55, 35.37], w: 'ACTIVEFLAG IS NULL OR ACTIVEFLAG <> 0', f: { d: 'DIAMETER', m: 'MATERIAL', y: 'YEAR' } },
  { n: 'South Granville Water and Sewer Authority (Butner, Creedmoor, Stem)', u: 'https://services7.arcgis.com/bKZo2XWGZ9iRhr3T/arcgis/rest/services/SGWASA_GIS_PUBLIC_VIEW/FeatureServer/18', b: [-78.798, 36.076, -78.566, 36.222], f: { d: 'DIAMETER', m: 'MATERIAL', y: 'DATE_CONST' } },
  { n: 'City of Rocky Mount', u: 'https://services.arcgis.com/4MdqIsNzxG7xyTvf/arcgis/rest/services/Sewer_Lines/FeatureServer/28', b: [-77.923, 35.882, -77.716, 36.103], w: "STATUS IS NULL OR STATUS <> 'OS'", f: { d: 'DIAMETER', m: 'MATERIAL' } },
  { n: 'City of Asheboro', u: 'https://services8.arcgis.com/9QE58QTmzLaWSc9H/arcgis/rest/services/Asheboro_AGOL_Utilities/FeatureServer/19', b: [-79.917, 35.62, -79.73, 35.795], f: { d: 'Pipe_Size', m: 'Material' } },
  { n: 'Randolph County utilities map', u: 'https://services3.arcgis.com/P4svYWrn4xHobm3O/arcgis/rest/services/WaterLines/FeatureServer/0', b: [-80.069, 35.51, -79.546, 35.928], w: "PROVIDER IS NULL OR PROVIDER <> 'ASHEBORO'", f: { d: 'DIAMETER', o: 'PROVIDER' } },
  { n: 'Town of Jamestown (Piedmont Triad Regional Council map)', u: 'https://maps.ptrc.org/arcgis/rest/services/Jamestown/JamestownUtilityUpdate/MapServer/2', b: [-79.955, 35.983, -79.902, 36.025], f: { d: 'Diameters', m: 'Material', y: 'Year' } },
  { n: 'Rockingham County', u: 'https://services2.arcgis.com/6ceReeeoWYqSyV5I/arcgis/rest/services/Utilities/FeatureServer/2', b: [-79.955, 36.251, -79.691, 36.38], f: { d: 'DIAMETER', m: 'MATERIAL', y: 'DATE_INSTALLED' } },
  { n: 'Dan River Water (Rockingham County map)', u: 'https://services2.arcgis.com/6ceReeeoWYqSyV5I/arcgis/rest/services/Utilities/FeatureServer/10', b: [-79.893, 36.369, -79.522, 36.545], f: {} },
  { n: 'City of Eden', u: 'https://services3.arcgis.com/e3NxHWC9V2lElNX2/arcgis/rest/services/Eden_Utility_Map_WFL1/FeatureServer/6', b: [-79.797, 36.471, -79.627, 36.545], f: { d: 'PipeSize', m: 'PipeMateri', y: 'DateInstal' } },
  { n: 'Onslow Water and Sewer Authority (ONWASA)', u: 'https://services7.arcgis.com/RLKshC6KfXm2kCVy/arcgis/rest/services/ONWASA_Water_Mains/FeatureServer/0', b: [-77.687, 34.433, -77.104, 34.974], f: { d: 'DIAMETER', m: 'MATERIAL', y: 'INSTALLDAT' } },
  { n: 'City of Jacksonville', u: 'https://services3.arcgis.com/16nyMR1mdhEaLG41/arcgis/rest/services/Onslow_County_Water_and_Wastewater/FeatureServer/8', b: [-77.528, 34.732, -77.345, 34.882], f: { d: 'LINE_SIZE', m: 'MATERIAL', y: 'INSTALL_DATE' } }
];

// Fire hydrants where the utility publishes no water mains. A public hydrant sits on a public water main, so it shows
// where mains run (size unknown). Each from the city or town's own public service (checked Dec 2026).
window.SIGHT_HYDRANTS = [
  { n: 'City of Durham fire hydrants', u: 'https://webgis2.durhamnc.gov/server/rest/services/PublicWorksServices/FireFlow2/MapServer/2', b: [-79.02, 35.86, -78.7, 36.14], f: {} },
  { n: 'Town of Garner fire hydrants (Raleigh Water mains)', u: 'https://services1.arcgis.com/o3ok0s2woZDh8Saq/arcgis/rest/services/GarnerHydrants2025/FeatureServer/0', b: [-78.72, 35.6, -78.52, 35.76], f: {} },
  { n: 'City of Burlington fire hydrants', u: 'https://maps.regisnc.org/arcgis/rest/services/Burl/BurlFireWorks/MapServer/0', b: [-79.6, 36.03, -79.37, 36.16], f: {} },
  { n: 'CFPUA fire hydrants (City of Wilmington copy, last edited 2021)', u: 'https://services1.arcgis.com/GwaLJVJq0Y6voqEc/arcgis/rest/services/CFPUA_Hydrant_Map/FeatureServer/0', b: [-78.01, 34.08, -77.74, 34.38], f: {} }
];
