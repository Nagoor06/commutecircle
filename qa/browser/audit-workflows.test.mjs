import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {offlineLogin} from './identity.mjs';

const base='http://127.0.0.1:8765';
const tokens=JSON.parse(await readFile(process.env.CC_BROWSER_IDENTITIES,'utf8'));
async function signedPage(t,setup) {
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',args:['--no-sandbox']});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
  await context.route('https://tiles.openfreemap.org/**',r=>r.abort());
  await context.route('https://router.project-osrm.org/**',r=>r.abort());
  await context.route('https://photon.komoot.io/**',r=>r.fulfill({json:{features:[]}}));
  await context.addInitScript(()=>Object.defineProperty(navigator,'geolocation',{value:undefined}));
  await offlineLogin(context,base,'session-rider',tokens['session-rider']);
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  await setup(page);
  await page.goto(base+'/studio/#/profile');
  await page.locator('#account button').click();
  await page.getByRole('button',{name:/Continue to secure sign-in/}).click();
  await page.getByRole('button',{name:'Sign out',exact:true}).waitFor();
  await page.getByRole('button',{name:'Save my commute',exact:true}).waitFor();
  return page;
}

test('a delayed profile save cannot race deletion or overwrite a newer planner',async t=>{
  let release,started;
  const gate=new Promise(resolve=>{release=resolve;});
  const writing=new Promise(resolve=>{started=resolve;});
  const saved={pickup:{name:'Old pickup'},workplace:{name:'Old workplace'},employer:'Office'};
  const page=await signedPage(t,async page=>{
    await page.route('**/v1/me/commute',async route=>{
      if(route.request().method()==='GET')return route.fulfill({json:saved});
      assert.equal(route.request().method(),'PUT');
      started();await gate;
      return route.fulfill({json:route.request().postDataJSON()});
    });
    await page.route('**/v1/journeys/search',r=>r.fulfill({json:{items:[],more:false}}));
  });
  await page.getByRole('button',{name:'Save my commute',exact:true}).click();
  await writing;
  assert.equal(await page.getByRole('button',{name:'Delete saved commute',exact:true}).isEnabled(),false);
  await page.getByRole('link',{name:'Book a ride',exact:true}).click();
  await page.getByRole('combobox',{name:'Pickup',exact:true}).fill('New pickup');
  await page.getByRole('combobox',{name:'Drop-off',exact:true}).fill('New destination');
  await page.getByRole('link',{name:'Help',exact:true}).click();
  const finished=page.waitForResponse(r=>r.url().endsWith('/v1/me/commute')&&r.request().method()==='PUT');
  release();await finished;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(new URL(page.url()).hash,'#/help');
  await page.getByRole('link',{name:'Book a ride',exact:true}).click();
  assert.equal(await page.getByRole('combobox',{name:'Pickup',exact:true}).inputValue(),'New pickup');
  assert.equal(await page.getByRole('combobox',{name:'Drop-off',exact:true}).inputValue(),'New destination');
});

test('failed profile saves retain input and unlock the controls for retry',async t=>{
  const page=await signedPage(t,async page=>{
    await page.route('**/v1/me/commute',route=>route.request().method()==='GET'?
      route.fulfill({json:null}):route.fulfill({status:503,json:{detail:'Please retry saving your commute.'}}));
  });
  await page.getByRole('combobox',{name:'Public pickup point',exact:true}).fill('Library');
  await page.getByRole('combobox',{name:'Office-area meeting point',exact:true}).fill('Central station');
  await page.getByLabel('These are public meeting points').check();
  await page.getByRole('button',{name:'Save my commute',exact:true}).click();
  await page.getByText('Please retry saving your commute.',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Save my commute',exact:true}).isEnabled(),true);
  assert.equal(await page.getByRole('button',{name:'Delete saved commute',exact:true}).isEnabled(),true);
  assert.equal(await page.getByRole('combobox',{name:'Public pickup point',exact:true}).inputValue(),'Library');
});

test('main workspaces fit phone, tablet and desktop breakpoint boundaries', {timeout:150000},async t=>{
  const label='LongStationName'.repeat(5);
  const page=await signedPage(t,async page=>{
    await page.route('**/v1/me/commute',r=>r.fulfill({json:null}));
    await page.route('**/v1/journeys/mine?*',r=>r.fulfill({json:[]}));
    await page.route('**/v1/me/earlier-trips?*',r=>r.fulfill({json:[]}));
    await page.route('**/v1/journeys/search',r=>r.fulfill({json:{items:[],more:false}}));
    await page.route('**/v1/me/conversations?*',r=>r.fulfill({json:{items:[],has_more:false}}));
    await page.route('**/v1/circles',r=>r.fulfill({json:[{id:'test-circle',name:label,role:'owner'}]}));
    await page.route('**/v1/me/driver-eligibility',r=>r.fulfill({json:{driver_status:'unverified',vehicles:[]}}));
    await page.route('**/v1/recurring-rides',r=>r.fulfill({json:[{
      id:'test-template',stops:[{name:label},{name:label}],local_time:'08:00',weekdays:[0,1,2,3,4],starts_on:'2099-01-01',ends_on:'2099-01-31',active:true
    }]}));
  });
  const errors=[],overflows=[];page.on('pageerror',e=>errors.push(e.message));
  for(const [route,ready] of [['book','.planner-card'],['offer','[data-offer-form]'],['circles','.circle-row'],['recurring','[data-create]'],['trips','[data-trip-list]'],['messages','.inbox'],['profile','[data-profile]']]) {
    await page.evaluate(route=>{location.hash='/'+route;},route);
    await page.locator(ready==='[data-trip-list]'?'.trip-tools':ready).waitFor();
    for(const width of [320,360,390,540,720,721,768,950,1024,1150,1151,1280,1281,1440]) {
      await page.setViewportSize({width,height:844});
      await page.waitForFunction(w=>matchMedia('(width: '+w+'px)').matches,width);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      // Chromium applies viewport emulation and responsive layout asynchronously.
      // Persistent overflow still fails; a pending resize frame is not a defect.
      await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth+1,null,{timeout:1500}).catch(()=>{});
      const overflow=await page.evaluate(()=>({viewport:innerWidth,page:document.documentElement.scrollWidth,
        offenders:[...document.querySelectorAll('body *')].filter(el=>{const r=el.getBoundingClientRect();return r.width&&r.right>innerWidth+1&&!el.closest('.leaflet-container');}).slice(0,8).map(el=>({tag:el.tagName,id:el.id,cls:el.getAttribute('class'),right:el.getBoundingClientRect().right,width:el.getBoundingClientRect().width,font:getComputedStyle(el).fontSize,text:el.textContent.slice(0,80)}))}));
      if(overflow.page>width+1)overflows.push(`${route} at ${width}px: ${JSON.stringify(overflow)}`);
    }
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(overflows,[]);
});

test('location search shows local and international matches in distance order without scope controls',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',args:['--no-sandbox']});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
  await context.addInitScript(()=>Object.defineProperty(navigator,'geolocation',{value:{
    getCurrentPosition:success=>success({coords:{latitude:12.9715987,longitude:77.5945627}})
  }}));
  await context.route('https://tiles.openfreemap.org/**',r=>r.abort());
  await context.route('**/assets/stations/*.json',r=>r.fulfill({json:[]}));
  const queries=[];
  await context.route('https://photon.komoot.io/**',r=>{
    const url = new URL(r.request().url());
    if (url.pathname === '/reverse') return r.fulfill({json:{features:[{
      geometry:{coordinates:[77.59,12.97]},properties:{district:'Sampangi Rama Nagar',city:'Bengaluru'}
    }]}});
    queries.push(url);
    const point=(name,lat,lon,countrycode)=>({properties:{name,countrycode},geometry:{coordinates:[lon,lat]}});
    return r.fulfill({json:{features:[
      point('Central Delhi',28.61,77.20,'IN'),point('Central Mysuru',12.30,76.64,'IN'),point('Central Bengaluru',12.98,77.60,'IN'),
      point('Central London',51.50,-.12,'GB'),point('Central Unknown',12.99,77.61,'')
    ]}});
  });
  const page=await context.newPage();page.setDefaultTimeout(10000);
  await page.goto(base+'/studio/#/book');
  await page.waitForFunction(()=>document.querySelector('[aria-label=Pickup]')?.value==='Sampangi Rama Nagar, Bengaluru');
  await page.getByRole('combobox',{name:'Pickup',exact:true}).fill('Central');
  await page.getByRole('option',{name:/Central Bengaluru/}).waitFor();
  await page.getByRole('option',{name:/Central Delhi/}).waitFor();
  assert.deepEqual(await page.getByRole('option').locator('b').allTextContents(),['Central Bengaluru','Central Unknown','Central Mysuru','Central Delhi','Central London']);
  assert.equal(queries.at(-1).searchParams.get('lat'),'12.9700');
  assert.equal(queries.at(-1).searchParams.get('lon'),'77.5900');
  assert.equal(queries.at(-1).searchParams.has('bbox'),false);
  assert.ok(queries.every(u=>!u.searchParams.has('countrycode')));
  assert.equal(await page.locator('[data-scope]').count(),0);
  await page.getByText('Nearest matches first',{exact:true}).waitFor();
  assert.doesNotMatch(await page.locator('.suggestions:not([hidden])').textContent(),/India only|25 km|Search across India/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
});
