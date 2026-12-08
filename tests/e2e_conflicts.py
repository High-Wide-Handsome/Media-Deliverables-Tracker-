"""Browser test for conflicting duplicates on the review screen: python3 tests/e2e_conflicts.py"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
import e2e_common as C

with sync_playwright() as p:
    b = p.chromium.launch(); pg = C.page(b)
    pg.add_init_script('window.__CONFLICTS = true;')
    C.start_campaign(pg, [C.D + 'Media Plan.xlsx', C.D + 'ESPN Specs.pdf'])
    pg.click('#upRead'); pg.wait_for_selector('#reviewScrim.open', timeout=20000)
    print('lede:', pg.inner_text('#reviewLede'))
    meta = pg.get_attribute('#reviewBody input.pubin[value="Meta"]', 'data-ru')
    print('Meta video dimensions:', pg.input_value(f'#reviewBody input[data-rf=dimensions][data-ru="{meta}"]'))
    print('conflict cards:', pg.eval_on_selector_all('#reviewBody .group.conflict .group-h .t', 'els => els.map(e => e.textContent)'))
    print('diff rows in first card:', pg.eval_on_selector_all('#reviewBody .group.conflict >> nth=0 >> tr.diff th', 'els => els.map(e => e.textContent)'))
    pg.locator('#reviewBody .group.conflict').first.screenshot(path=os.path.join(C.HERE, 'out-conflict.png'))
    yt300 = pg.get_attribute('#reviewBody .group.conflict input[data-rf=max_weight][value="300MB"]', 'data-ru')
    pg.click(f'[data-keep="{yt300}"]'); pg.wait_for_timeout(200)
    print('after keep:', pg.inner_text('#reviewLede'), '| cards left:', pg.locator('#reviewBody .group.conflict').count())
    td200 = pg.get_attribute('#reviewBody .group.conflict input[data-rf=max_weight][value="200MB"]', 'data-ru')
    pg.click(f'[data-drop="{td200}"]'); pg.wait_for_timeout(200)
    print('after remove:', pg.inner_text('#reviewLede'), '| cards left:', pg.locator('#reviewBody .group.conflict').count())
    weights = pg.eval_on_selector_all('#reviewBody input[data-rf=max_weight]', 'els => els.map(e => e.value)')
    print('remaining weights:', weights)
    pg.click('#rvSave'); pg.wait_for_selector('.summary', timeout=20000); pg.wait_for_timeout(500)
    print('tracker rows:', pg.eval_on_selector_all('tr.row', 'rows => rows.map(r => r.querySelector(".u-size").textContent + " " + r.children[1].textContent + " " + r.children[5].textContent.trim())'))
    b.close()
print('ERRORS', C.errs)
