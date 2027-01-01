import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { it } from 'node:test';

function display(states={}) {
  const html=readFileSync(new URL('./ems-charts.html',import.meta.url),'utf8');
  let script=html.slice(html.indexOf('<script>')+8,html.lastIndexOf('</script>'));
  script=script.replace('if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();',
    'window.qa={cache:cache,renderBatteryPage:renderBatteryPage,renderClimatePage:renderClimatePage,renderThermalPage:renderThermalPage,renderWallboxPage:renderWallboxPage,renderStatistics:renderStatistics,renderHorizon:renderHorizon,renderPriceBoard:renderPriceBoard};');
  const elements=new Map();
  const element=()=>({innerHTML:'',value:'',options:[],style:{},classList:{add(){},remove(){},toggle(){}},
    querySelector(){return null;},querySelectorAll(){return [];},addEventListener(){},getAttribute(){return null;},setAttribute(){}});
  const document={getElementById(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);},
    querySelectorAll(){return [];},addEventListener(){},createElement:element};
  const window={location:{search:''},addEventListener(){}};
  vm.runInNewContext(script,{window,document,URLSearchParams,console,Date,setTimeout(){},setInterval(){},clearTimeout(){},clearInterval(){}});
  for(const [key,value] of Object.entries(states))window.qa.cache['ems.0.'+key]=typeof value==='object'?JSON.stringify(value):value;
  return {qa:window.qa,elements};
}

it('renders every detail page without live adapter or missing-data exceptions',()=>{
  const {qa,elements}=display();
  for(const key of Object.keys(qa))if(key.startsWith('render'))qa[key]();
  assert.match(elements.get('ems-battery-page').innerHTML,/Noch keine belastbare Prognose/);
});
it('winter mode overrides speculative climate and heater plans',()=>{
  const {qa,elements}=display({'global.winter_operation_active':true,'addons.air_conditioning.mode':'live','addons.immersion_heater.mode':'live'});
  qa.renderClimatePage();qa.renderThermalPage();
  assert.match(elements.get('ems-climate-page').innerHTML,/Heizsaison gestartet/);
  assert.doesNotMatch(elements.get('ems-climate-page').innerHTML,/keine Kühlung erforderlich/);
  assert.match(elements.get('ems-thermal-page').innerHTML,/externe Heizquelle/);
});
it('external vehicle control never advertises a competing EMS window',()=>{
  const {qa,elements}=display({'addons.wallbox.mode':'live','addons.wallbox.status.ev_foundation.external_authority_state':'active_without_plan','addons.wallbox.status.evcc.charging':false});
  qa.renderWallboxPage();
  assert.match(elements.get('ems-wallbox-page').innerHTML,/keinen konkurrierenden Ladeplan/);
  assert.match(elements.get('ems-wallbox-page').innerHTML,/Aktuell keine aktive Ladung/);
});
it('Gesamtersparnis-Karte zeigt Ersparnis und Hochrechnung',()=>{
  const {qa,elements}=display({'statistics.period_id':'this_year','statistics.home.period_json':{period:'this_year',periodLabelDe:'Dieses Jahr',savingsOverview:{daysTotal:60,daysMeasured:60,complete:true,houseKwhNoEv:800,electricityWithoutEur:250,fuelWithoutEur:180,withoutEur:430,paidEur:120,savingEur:310,yearProjectionEur:1886,noteDe:'Test'}}});
  qa.renderStatistics();
  const html=elements.get('ems-stats-grid').innerHTML;
  assert.match(html,/Gesamtersparnis/);
  assert.match(html,/310,00 €/);
  assert.match(html,/1886,00 €/);
});
it('Preisgrafik zeigt die gemischte Prognose und den Status',()=>{
  const t0=Date.parse('2027-01-02T10:00:00Z');
  const slots=[];
  for(let i=0;i<16;i++){const st=new Date(t0+i*900000).toISOString();slots.push({startIso:st,endIso:new Date(t0+(i+1)*900000).toISOString(),priceCt:25+i*0.1,forecast:i>3,current:i===0,efCt:i>3?24:null,akkCt:i>3?26:null});}
  const {qa,elements}=display({'operator.vis.price_timeline_json':{slots,forecastSource:'akkudoktor',forecastBlend:{ef:0.48,akk:0.52}},
    'learning.energyforecast.akkudoktor_status_de':'Fehler letzte 14 Tage: 3.37 ct/kWh. Planung nutzt: Mischung.'});
  qa.renderPriceBoard();
  const html=elements.get('ems-price').innerHTML;
  assert.match(html,/Mischung 48 % Energyforecast \/ 52 % Akkudoktor \(nutzt die Planung\)/);
  assert.match(html,/Akkudoktor \(Anteil\)/);
  assert.match(html,/Preisprognose: Fehler letzte 14 Tage: 3,37 ct/);
});
