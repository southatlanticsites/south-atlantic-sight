// Broker-only layers built from public data. Listed for South Atlantic Sites admins and active brokers, not clients (Mike, 2026-12-30).
// Called by map/hub.js after sign-in and before the map loads.
window.SIGHT_BROKER_LAYERS = function (S) {
  if (!(S.me.is_admin || (S.me.is_broker && !S.me.broker_suspended))) return;
  const V = { 100: ['#06B6D4', 2], 115: ['#16A34A', 2], 138: ['#F59E0B', 2.5], 161: ['#F59E0B', 2.5], 230: ['#2563EB', 3.5], 232: ['#2563EB', 3.5], 500: ['#9333EA', 5] };
  const styles = {};
  Object.keys(V).forEach(k => { styles[k] = { stroke: V[k][0], weight: V[k][1] }; });
  const row = (k, name) => '<div class="row"><i style="background:' + V[k][0] + ';height:' + Math.round(V[k][1] + 1) + 'px"></i>' + name + '</div>';
  const LINES = 'https://services1.arcgis.com/Hp6G80Pky0om7QvQ/arcgis/rest/services/Electric_Power_Transmission_Lines/FeatureServer/0';
  const G = 'Brokers only';
  window.SIGHT_GROUPS.unshift(G);
  window.SIGHT_LAYERS.unshift({
    id: 'transmission', group: G, name: 'Electric transmission lines by voltage', type: 'features', swatch: 'line:#2563EB', minZoom: 10, max: 2000,
    url: LINES,
    kind: 'line', style: { stroke: '#6B7280', weight: 2 }, by: { field: 'VOLTAGE', styles: styles }, title: 'Transmission line',
    spot: 'line', identify: [{ url: LINES, title: 'Transmission line', tol: 8, pick: [['VOLTAGE', 'Voltage (kV)'], ['OWNER', 'Owner'], ['TYPE', 'Type'], ['STATUS', 'Status'], ['SUB_1', 'From substation'], ['SUB_2', 'To substation']] }],  // a click within 8 pixels of a line counts
    legend: '<h4>Transmission lines</h4>' + row(100, '100 kV') + row(115, '115 kV') + row(138, '138 and 161 kV') + row(230, '230 kV') + row(500, '500 kV') + '<p>Zoom 10+ to see them.</p>',
    note: 'Federal HIFLD transmission lines, every utility, 100 kV and up. This copy was last edited in September 2023, so newer lines are missing and some owner names are old. Positions are approximate. Click on or near a line for voltage, owner and the substations it connects. Hidden from clients.'
  });
};
