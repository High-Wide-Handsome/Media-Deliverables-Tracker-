"""Browser test for links in documents: python3 tests/e2e_links.py"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
import e2e_common as C

with sync_playwright() as p:
    b = p.chromium.launch(); pg = C.page(b)
    C.start_campaign(pg, [C.D + 'Linked Plan.xlsx', C.D + 'Linked Specs.docx', C.D + 'Linked Specs.pdf'])
    pg.click('#upRead'); pg.wait_for_selector('#reviewScrim.open', timeout=20000)
    rd = pg.evaluate("window.__calls.filter(c => c.read)[0].read")
    print('links sent:', [(l['url'], l['from']) for l in rd['links']])
    print('excel text shows hidden link:', [d for d in rd['docs'] if d['name'] == 'Linked Plan.xlsx'][0]['text'].split('--- Links in this tab ---')[-1].strip())
    print('word text:', [d for d in rd['docs'] if d['name'] == 'Linked Specs.docx'][0]['text'])
    print('linked pages box:', pg.inner_text('#reviewBody .note.linked').replace('\n', ' / '))
    pg.locator('#reviewBody .note.linked').screenshot(path=os.path.join(C.HERE, 'out-links.png'))
    b.close()
print('ERRORS', C.errs)
