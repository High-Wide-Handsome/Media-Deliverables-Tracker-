"""Browser test: python3 tests/e2e.py (needs Python Playwright + Chromium).
Local end-to-end test of the Firebase version with stand-ins for Firebase (mock-firebase.js) and Google's Sheets/Drive APIs.
Files are served to the browser straight from the repo's public/ folder via Playwright routing (no server process)."""
import json, mimetypes, os
HERE = os.path.dirname(os.path.abspath(__file__))
from playwright.sync_api import sync_playwright

ROOT = os.path.join(HERE, '..', 'public')
D = os.path.join(HERE, 'docs') + os.sep
errs, gcalls = [], []
TEST_CONFIG = "window.HWH_CONFIG = {firebase: {apiKey:'k', authDomain:'x.firebaseapp.com', projectId:'x', appId:'a'}, domain: 'hwh.example', region: 'us-central1'};"

def serve(route):
    path = route.request.url.split('://test.local/', 1)[1].split('?')[0].split('#')[0] or 'index.html'
    if path == 'config.js':
        return route.fulfill(body=TEST_CONFIG, content_type='text/javascript')
    if path.startswith('lib/firebase/'):
        return route.fulfill(body='', content_type='text/javascript')  # replaced by mock-firebase.js
    full = os.path.join(ROOT, path)
    if not os.path.isfile(full):
        return route.fulfill(status=404, body='not found')
    route.fulfill(path=full, content_type=mimetypes.guess_type(full)[0] or 'application/octet-stream')

SHEET_READS = []
def google(route):
    r = route.request
    gcalls.append((r.method, r.url.split('?')[0], r.headers.get('authorization')))
    if '/v4/spreadsheets/PLANSHEET_1234567890abcdef' in r.url:
        if 'values:batchGet' in r.url:
            SHEET_READS.append(r.url)
            cost = '12000' if len(SHEET_READS) == 1 else '15000'
            return route.fulfill(json={'valueRanges': [{'values': [['Publisher', 'Placement', 'Size', 'Cost'], ['ESPN', 'MREC', '300x250', cost], ['Pinterest', 'Pin', '1000x1500']]}]})
        return route.fulfill(json={'properties': {'title': 'Q1 Plan (Google Sheet)'}, 'sheets': [{'properties': {'title': 'Plan', 'hidden': False}}, {'properties': {'title': 'Old', 'hidden': True}}]})
    if r.method == 'POST' and r.url.endswith('/v4/spreadsheets'):
        body = json.loads(r.post_data)
        return route.fulfill(json={'spreadsheetId': 'SHEET1', 'sheets': [{'properties': {'title': s['properties']['title'], 'sheetId': i}} for i, s in enumerate(body['sheets'])]})
    if r.method == 'GET' and '/v4/spreadsheets/SHEET1' in r.url:
        return route.fulfill(json={'sheets': [{'properties': {'title': t}} for t in ['Builds', 'Full Media Plan', 'Sources']]})
    if 'values:batchUpdate' in r.url:
        gcalls.append(('ROWS', [len(d['values']) for d in json.loads(r.post_data)['data']], None))
    route.fulfill(json={})

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1400, 'height': 900}, accept_downloads=True)
    pg = ctx.new_page()
    pg.on('console', lambda m: errs.append(m.text) if m.type in ('error', 'warning') else None)
    pg.on('pageerror', lambda e: errs.append('PAGEERROR ' + str(e)))
    pg.route('http://test.local/**', serve)
    pg.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(status=200, body='', content_type='text/css'))
    pg.route('https://sheets.googleapis.com/**', google)
    pg.route('https://www.googleapis.com/**', google)
    pg.add_init_script(path=os.path.join(HERE, 'mock-firebase.js'))
    pg.goto('http://test.local/index.html'); pg.wait_for_timeout(600)
    pg.screenshot(path=os.path.join(HERE, 'out-signin.png'))
    print('sign-in screen:', pg.inner_text('main').replace('\n', ' | '))

    pg.click('#signIn'); pg.wait_for_selector('#newCampaign2')
    print('signIn hd param:', pg.evaluate('window.__calls[0]'))
    pg.click('#newCampaign2'); pg.fill('#dlgField input', 'Tree Top Apple Crisps K-12 2027'); pg.click('#dlgOk')
    pg.wait_for_selector('#uploadBtn2')
    pg.click('#uploadBtn2')
    pg.fill('#gsUrl', 'not a link'); pg.click('#gsAdd'); pg.wait_for_timeout(200)
    print('bad link toast:', pg.inner_text('#toast'))
    pg.fill('#gsUrl', 'https://docs.google.com/spreadsheets/d/PLANSHEET_1234567890abcdef/edit#gid=0'); pg.click('#gsAdd')
    pg.wait_for_selector('#pendingList li:has-text("Q1 Plan (Google Sheet)")', timeout=10000)
    pg.fill('#gsUrl', 'https://docs.google.com/spreadsheets/d/PLANSHEET_1234567890abcdef/edit'); pg.click('#gsAdd'); pg.wait_for_timeout(200)
    print('duplicate toast:', pg.inner_text('#toast'))
    pg.set_input_files('#fileIn', [D + 'Media Plan.xlsx', D + 'ESPN Specs.pdf', D + 'Hulu Specs.docx', D + 'Meta Specs scanned.pdf'])
    pg.wait_for_function("!document.querySelector('#upRead').disabled", timeout=30000)
    pg.click('#upRead'); pg.wait_for_selector('#reviewScrim.open', timeout=20000)
    rd = pg.evaluate("window.__calls.filter(c => c.read)[0].read")
    print('payload docs:', [(d['name'], len(d['text']), len(d['images'])) for d in rd['docs']])
    sheet_doc = [d for d in rd['docs'] if 'Google Sheet' in d['name']][0]
    print('sheet text:', repr(sheet_doc['text']))
    print('image is raw base64:', [d for d in rd['docs'] if 'scanned' in d['name']][0]['images'][0][:4] == '/9j/', '| callable:', pg.evaluate("window.__calls.find(c => c.callable)"))
    rv = pg.evaluate("""() => [...document.querySelectorAll('#reviewBody input.pubin')].map(p => {
        const id = p.dataset.ru;
        const sel = document.querySelector('#reviewBody select[data-rf=deliver_format][data-ru="' + id + '"]');
        return p.value + ': ' + (sel ? sel.value + ' of [' + [...sel.options].map(o => o.value) + ']' : 'single');
    })""")
    print('compare table:', pg.eval_on_selector_all('#reviewBody table.cmp tr', 'rows => rows.map(r => r.querySelector("th").textContent + (r.classList.contains("diff") ? "*" : "") + " x" + (r.children.length - 1))'))
    print('review deliver-as:', rv)
    print('media type options:', pg.eval_on_selector('#reviewBody select[data-rf=media_type]', 'e => [...e.options].map(o => o.value)'), '| header:', 'MEDIA TYPE' in pg.inner_text('#reviewBody thead').upper())
    nyt_id = pg.get_attribute('#reviewBody table.cmp input.pubin[value="NYT"]', 'data-ru')
    pg.select_option(f'#reviewBody select[data-rf=media_type][data-ru="{nyt_id}"]', 'HTML'); pg.wait_for_timeout(200)
    print('NYT as HTML -> build type:', pg.input_value(f'#reviewBody select[data-rf=build_type][data-ru="{nyt_id}"]'), '| groups:', pg.eval_on_selector_all('#reviewBody .group-h .t', 'els => els.map(e => e.textContent)'), '|', pg.inner_text('#reviewLede'))
    pg.select_option(f'#reviewBody select[data-rf=media_type][data-ru="{nyt_id}"]', 'Static'); pg.wait_for_timeout(200)
    print('back to Static -> build type:', pg.input_value(f'#reviewBody select[data-rf=build_type][data-ru="{nyt_id}"]'), '| merged again:', pg.locator('#reviewBody table.cmp').count())
    pin_id = pg.get_attribute('#reviewBody input.pubin[value="Pinterest"]', 'data-ru')
    pg.select_option(f'#reviewBody select[data-rf=media_type][data-ru="{pin_id}"]', 'Other'); pg.wait_for_timeout(150)
    print('Other -> build type:', pg.input_value(f'#reviewBody select[data-rf=build_type][data-ru="{pin_id}"]'))
    pg.select_option(f'#reviewBody select[data-rf=media_type][data-ru="{pin_id}"]', 'HTML'); pg.wait_for_timeout(150)
    hulu = pg.locator('#reviewBody input.pubin[value="Hulu"]')
    hulu.click(); hulu.fill('Hulu Ads'); hulu.press('Tab'); pg.wait_for_timeout(200)
    print('review publisher edit:', pg.eval_on_selector_all('#reviewBody input.pubin', 'els => els.map(e => e.value)'))
    print('review order:', pg.eval_on_selector_all('#reviewBody .section-h, #reviewBody .group-h .t, #reviewBody table.sub > tbody > tr', 'els => els.map(e => e.matches(".section-h") ? "[" + e.textContent.trim() + "]" : e.matches(".t") ? e.textContent : e.querySelector(".pubin").value + " " + (e.querySelector("[data-rf=dimensions]") || {}).value + " " + e.querySelector("[data-rf=media_type]").value)'))
    pg.locator('#reviewBody .claude-sum').screenshot(path=os.path.join(HERE, 'out-summary.png'))
    print('summary:', pg.inner_text('#reviewBody .claude-sum').replace('\n', ' / '))
    pin = pg.get_attribute('#reviewBody input.pubin[value="Pinterest"]', 'data-ru')
    print('build options:', pg.eval_on_selector(f'#reviewBody select[data-rf=variant][data-ru="{pin}"]', 'e => [...e.options].map(o => o.textContent)'))
    nyt_box = pg.get_attribute('#reviewBody table.cmp input.pubin[value="NYT"]', 'data-ru')
    pg.select_option(f'#reviewBody select[data-rf=variant][data-ru="{nyt_box}"]', 'delete'); pg.wait_for_timeout(250)
    card = pg.locator('#reviewBody .group', has=pg.locator(f'input.pubin[data-ru="{nyt_box}"]'))
    print('remove one in shared build:', card.locator('.group-h .d').inner_text(), '| ESPN still in card:', card.locator('input.pubin[value="ESPN"]').count() == 1,
          '| NYT faded:', card.locator('td.rmcol input.pubin[value="NYT"]').count() == 1, '| dialog shown:', pg.locator('#dlgScrim.open').count() == 1)
    card.screenshot(path=os.path.join(HERE, 'out-remove-one.png'))
    pg.click(f'[data-undo="{nyt_box}"]'); pg.wait_for_timeout(200)
    print('after undo:', pg.locator('#reviewBody .group', has=pg.locator(f'input.pubin[data-ru="{nyt_box}"]')).locator('.group-h .d').inner_text())
    pg.select_option(f'#reviewBody select[data-rf=variant][data-ru="{pin}"]', 'delete'); pg.wait_for_timeout(250)
    print('after remove:', pg.locator('#reviewBody tr.removed input.pubin[value="Pinterest"]').count(), 'faded row |', pg.inner_text('#reviewLede'))
    pg.locator('#reviewBody input[data-rf=reviewed]').nth(0).check(); pg.wait_for_timeout(150)
    pg.locator('#reviewBody input[data-rf=reviewed]').nth(2).check(); pg.wait_for_timeout(150)
    print('reviewed rows:', pg.locator('#reviewBody tr.reviewed').count(), '|', pg.inner_text('#reviewLede .rv-count'))
    pg.screenshot(path=os.path.join(HERE, 'out-review.png'), full_page=True)
    pg.locator('#reviewBody .group').first.screenshot(path=os.path.join(HERE, 'out-compare.png'))
    pg.click('#rvSave'); pg.wait_for_selector('.summary', timeout=20000); pg.wait_for_timeout(600)

    print('chips:', pg.eval_on_selector_all('.toolbar .chip', 'els => els.map(e => e.childNodes[0].textContent)'))
    print('row order:', pg.eval_on_selector_all('tr.row', 'rows => rows.map(r => r.querySelector(".u-size").textContent + " " + r.children[1].textContent + (r.children[2].textContent.trim() !== "—" ? " " + r.children[2].textContent.trim() : ""))'))
    print('saved publishers:', pg.evaluate("Object.entries(Object.fromEntries([...window.__db])).filter(([k]) => k.includes('/plan/')).flatMap(([k, v]) => v.units.map(u => u.publisher))"))
    pg.locator('tr.row', has_text='728x90').locator('[data-edit=publishers]').click()
    pg.keyboard.press('Control+A'); pg.keyboard.type('New York Times'); pg.keyboard.press('Enter'); pg.wait_for_timeout(500)
    row = pg.locator('tr.row', has_text='728x90')
    print('tracker publisher edit:', row.locator('.u-sub').inner_text(), '| edited dot:', row.locator('.u-sub .edited').count())
    print('tracker deliver-as:', pg.evaluate("""() => [...document.querySelectorAll('tr.row')].map(r => r.querySelector('.u-size').textContent + ' ' + (r.querySelector('select.dsel') ? r.querySelector('select.dsel').value : r.children[6].querySelector('b').textContent) + (r.children[6].textContent.includes('Not MP4') ? ' NOT-MP4' : ''))"""))
    pg.locator('tr.row', has_text='300x250').locator('select.dsel').select_option('png'); pg.wait_for_timeout(800)
    print('after picking PNG:', pg.locator('tr.row', has_text='300x250').locator('select.dsel').input_value(), '| units:', pg.evaluate("Object.entries(Object.fromEntries([...window.__db])).filter(([k]) => k.includes('/plan/')).flatMap(([k, v]) => v.units.filter(u => u.ad_unit_size === '300x250').map(u => u.deliver_format))"))
    pg.locator('tr.row', has_text='300x250').locator('button.exp').click(); pg.wait_for_timeout(300)
    pg.screenshot(path=os.path.join(HERE, 'out-guidelines.png'))
    pg.locator('tr.row', has_text='300x250').locator('button.exp').click(); pg.wait_for_timeout(200)
    pg.locator('input[data-check=hwh_review]').first.check(); pg.wait_for_timeout(300)
    pg.locator('[data-edit=max_weight]').first.click(); pg.keyboard.press('Control+A'); pg.keyboard.type('120KB'); pg.keyboard.press('Enter'); pg.wait_for_timeout(300)
    pg.locator('tr.row', has_text='Static').first.locator('[data-edit=length]').click(); pg.keyboard.type(':06'); pg.keyboard.press('Enter'); pg.wait_for_timeout(300)
    print('length edited:', pg.locator('tr.row', has_text='Static').first.locator('[data-edit=length]').text_content(), '| edited dot:', pg.locator('tr.row', has_text='Static').first.locator('[data-edit=length].edited').count())
    pg.locator('button.exp').first.click(); pg.fill('textarea[data-notes]', 'Use the spring palette'); pg.click('h1'); pg.wait_for_timeout(200)
    pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
    tip = pg.get_attribute('input[data-check=hwh_review]', 'title')
    print('tick tooltip:', tip)

    pg.locator('tr.row', has_text='300x250').locator('[data-edit=publishers]').click()
    pg.keyboard.press('Control+A'); pg.keyboard.type('ESPN Digital, New York Times'); pg.keyboard.press('Enter'); pg.wait_for_timeout(500)
    pg.locator('tr.row', has_text='300x250').locator('button.exp').click(); pg.wait_for_timeout(300)
    print('edited line:', pg.locator('tr.detail p.muted', has_text='Edited on the tracker').all_inner_texts())
    pg.locator('tr.row', has_text='300x250').locator('button.exp').click(); pg.wait_for_timeout(200)
    pg.click('#nav button[data-tab=plan]'); pg.wait_for_timeout(400)
    print('full plan rows:', pg.eval_on_selector_all('main tbody tr', 'rows => rows.map(r => [r.children[0].textContent, r.children[1].textContent, r.children[7].textContent, r.querySelectorAll(".edited").length].join(" | "))'))
    pg.screenshot(path=os.path.join(HERE, 'out-plan.png'))
    pg.click('#nav button[data-tab=tracker]'); pg.wait_for_timeout(300)
    pg.click('#uploadBtn'); pg.wait_for_timeout(200)
    pg.locator('#existingList li', has_text='Meta Specs').locator('button').click()
    pg.click('#upRead'); pg.wait_for_selector('#reviewScrim.open', timeout=20000)
    print('pills:', pg.inner_text('.pills').replace('\n', ' | '))
    rd2 = pg.evaluate("window.__calls.filter(c => c.read)[1].read")
    print('re-read used fresh sheet:', '15000' in [d for d in rd2['docs'] if 'Google Sheet' in d['name']][0]['text'], '| sheet reads:', len(SHEET_READS))
    pg.click('#rvSave'); pg.wait_for_selector('#reviewScrim.open', state='detached', timeout=20000); pg.wait_for_timeout(600)
    st = pg.evaluate("""() => ({checks: [...document.querySelectorAll('input[data-check=hwh_review]')].map(x => x.checked),
        weight: document.querySelector('[data-edit=max_weight]').textContent})""")
    print('after re-upload', st)
    pg.screenshot(path=os.path.join(HERE, 'out-tracker.png'))

    pg.click('#whoBtn')
    with pg.expect_download() as dl:
        pg.click('#mXlsx')
    print('excel download:', dl.value.suggested_filename)

    pg.click('#sheetBtn'); pg.wait_for_selector('#dlgScrim.open', timeout=10000)
    print('sheet dialog 1:', pg.inner_text('#dlgTitle'))
    pg.click('#dlgCancel'); pg.wait_for_timeout(300)
    pg.click('#sheetBtn'); pg.wait_for_selector('#dlgScrim.open', timeout=10000)
    print('sheet dialog 2:', pg.inner_text('#dlgTitle'))
    pg.click('#dlgCancel')
    for c in gcalls: print('  google:', c[0], c[1] if c[0] == 'ROWS' else c[1].replace('https://', ''), '' if c[0] == 'ROWS' else c[2])
    print('reauth scopes:', [c['reauth'] for c in pg.evaluate('window.__calls') if 'reauth' in c])
    src = [v for k, v in pg.evaluate("Object.fromEntries([...window.__db])").items() if '/sources/' in k and v.get('kind') == 'gsheet'][0]
    print('saved sheet source:', {k: src.get(k) for k in ('name', 'ref', 'link')}, '| stored text updated:', '15000' in src['text'])
    pg.click('#nav button[data-tab=sources]'); pg.wait_for_timeout(300)
    print('documents tab link:', pg.get_attribute('main a[href*="docs.google.com"]', 'href'))
    print('campaign sheet fields:', {k: v for k, v in pg.evaluate("Object.fromEntries([...window.__db].filter(([k]) => k.split('/').length === 2 && k.startsWith('campaigns')))").popitem()[1].items() if k.startswith('sheet')})

    pg.click('#nav button[data-tab=home]'); pg.wait_for_timeout(500)
    print('home row:', pg.inner_text('tbody tr').replace('\n', ' ').replace('\t', ' '))
    pg.click('#whoBtn'); pg.click('#mSignOut'); pg.wait_for_timeout(300)
    print('after sign-out:', pg.inner_text('main')[:60].replace('\n', ' | '))
    b.close()
print('ERRORS', errs)
