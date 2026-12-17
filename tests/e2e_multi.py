"""Browser test for a plan that covers several campaigns: python3 tests/e2e_multi.py"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
import e2e_common as C

with sync_playwright() as p:
    b = p.chromium.launch(); pg = C.page(b)
    pg.add_init_script('window.__MULTI = true;')
    C.start_campaign(pg, [C.D + 'Media Plan.xlsx'], name='FY27 Tea')
    pg.click('#upRead'); pg.wait_for_selector('#reviewScrim.open', timeout=20000)
    print('lede:', pg.inner_text('#reviewLede'))
    print('campaigns box:', pg.eval_on_selector_all('.campbox tbody tr', 'rs => rs.map(r => r.innerText.replace(/\\s+/g, " ").trim())'))
    print('sections:', pg.eval_on_selector_all('.camp-h', 'hs => hs.map(h => h.innerText.replace(/\\s+/g, " "))'))
    print('conflict cards (should be 0):', pg.locator('#reviewBody .group.conflict').count())
    print('merged across campaigns (should be TC only):', pg.eval_on_selector_all('#reviewBody .group:not(.conflict):not(.confirm) .group-h', 'hs => hs.map(h => h.innerText.replace(/\\s+/g, " "))'))
    pg.locator('.campbox').screenshot(path=os.path.join(C.HERE, 'out-campaigns.png'))
    # Rename one and leave one out.
    pg.fill('input[data-camp-name="2"]', 'FY27 Tea – NNE'); pg.press('input[data-camp-name="2"]', 'Tab'); pg.wait_for_timeout(150)
    pg.uncheck('input[data-camp-inc="0"]'); pg.wait_for_timeout(150)
    print('after untick:', pg.inner_text('#reviewLede'))
    pg.click('#rvSave'); pg.wait_for_timeout(1500)
    print('banner:', pg.inner_text('.banner.split') if pg.locator('.banner.split').count() else None)
    names = pg.eval_on_selector_all('.banner.split a', 'as => as.map(a => a.textContent)')
    print('made:', names)
    pg.click('.banner.split a >> nth=0'); pg.wait_for_selector('tr.row', timeout=10000); pg.wait_for_timeout(400)
    print('child banner:', pg.inner_text('.banner.split'))
    print('child rows:', pg.eval_on_selector_all('tr.row', 'rs => rs.map(r => r.querySelector(".u-size").textContent + " " + r.children[1].textContent + " | due " + r.querySelector("td.due").innerText + " | overdue " + !!r.querySelector("td.due .overdue"))'))
    pg.screenshot(path=os.path.join(C.HERE, 'out-multi-tracker.png'), full_page=True)
    # Edit due date
    pg.locator('tr.row').first.locator('[data-edit=due_date]').click(); pg.keyboard.press('Control+A'); pg.keyboard.type('1/15/27'); pg.keyboard.press('Enter'); pg.wait_for_timeout(300)
    print('due edited:', pg.locator('tr.row').first.locator('td.due').inner_text())
    # Re-read in the child: only its own placements, no campaigns box.
    pg.click('#uploadBtn'); pg.wait_for_selector('#uploadScrim.open'); pg.click('#upRead'); pg.wait_for_selector('#reviewScrim.open', timeout=20000)
    print('child re-read:', pg.inner_text('#reviewLede').split(' Nothing')[0], '| box:', pg.locator('.campbox').count(), '|', pg.inner_text('#reviewBody .note[style*=amber]') if pg.locator('#reviewBody .note[style*=amber]').count() else '')
    print('ERRORS', [e for e in C.errs if 'favicon' not in e])
    b.close()
