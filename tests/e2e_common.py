"""Shared setup for the browser tests: serves public/ through Playwright routing, stands in for Firebase and Google."""
import json, mimetypes, os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, '..', 'public')
D = os.path.join(HERE, 'docs') + os.sep
TEST_CONFIG = "window.HWH_CONFIG = {firebase: {apiKey:'k', authDomain:'x.firebaseapp.com', projectId:'x', appId:'a'}, domain: 'hwh.example', region: 'us-central1'};"
errs = []


def _serve(route):
    path = route.request.url.split('://test.local/', 1)[1].split('?')[0].split('#')[0] or 'index.html'
    if path == 'config.js':
        return route.fulfill(body=TEST_CONFIG, content_type='text/javascript')
    if path.startswith('lib/firebase/'):
        return route.fulfill(body='', content_type='text/javascript')  # replaced by mock-firebase.js
    full = os.path.join(ROOT, path)
    if not os.path.isfile(full):
        return route.fulfill(status=404, body='not found')
    route.fulfill(path=full, content_type=mimetypes.guess_type(full)[0] or 'application/octet-stream')


def page(browser):
    ctx = browser.new_context(viewport={'width': 1400, 'height': 900}, accept_downloads=True)
    pg = ctx.new_page()
    pg.on('console', lambda m: errs.append(m.text) if m.type in ('error', 'warning') else None)
    pg.on('pageerror', lambda e: errs.append('PAGEERROR ' + str(e)))
    pg.route('http://test.local/**', _serve)
    pg.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(status=200, body='', content_type='text/css'))
    pg.add_init_script(path=os.path.join(HERE, 'mock-firebase.js'))
    return pg


def start_campaign(pg, files, name='Test campaign'):
    """Signs in, creates a campaign, opens the upload window and adds files (ready to Read)."""
    pg.goto('http://test.local/index.html'); pg.wait_for_timeout(500)
    pg.click('#signIn'); pg.wait_for_selector('#newCampaign2')
    pg.click('#newCampaign2'); pg.fill('#dlgField input', name); pg.click('#dlgOk')
    pg.wait_for_selector('#uploadBtn2'); pg.click('#uploadBtn2')
    pg.set_input_files('#fileIn', files)
    pg.wait_for_function("!document.querySelector('#upRead').disabled", timeout=30000)
