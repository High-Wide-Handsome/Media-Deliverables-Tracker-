"""Browser test for conflicting duplicates on the review screen: python3 tests/e2e_conflicts.py"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
import e2e_common as C

def card_states(pg):
    return pg.eval_on_selector_all('#reviewBody .group.conflict', 'cs => cs.map(c => c.querySelector(".group-h .t").textContent + " | " + c.querySelector(".cstate").textContent)')

with sync_playwright() as p:
    b = p.chromium.launch(); pg = C.page(b)
    pg.add_init_script('window.__CONFLICTS = true;')
    C.start_campaign(pg, [C.D + 'Media Plan.xlsx', C.D + 'ESPN Specs.pdf'])
    pg.click('#upRead'); pg.wait_for_selector('#reviewScrim.open', timeout=20000)
    print('lede:', pg.inner_text('#reviewLede'))
    meta = pg.get_attribute('#reviewBody input.pubin[value="Meta"]', 'data-ru')
    print('Meta video dimensions:', pg.input_value(f'#reviewBody input[data-rf=dimensions][data-ru="{meta}"]'))
    print('Hulu visible while YouTube conflict is open:', pg.locator('#reviewBody input.pubin[value="Hulu"]').count() == 1)
    print('cards:', card_states(pg))

    # The reported sequence: Keep one version, then Remove the other, in the same card.
    yt300 = pg.get_attribute('#reviewBody .group.conflict input[data-rf=max_weight][value="300MB"]', 'data-ru')
    yt500 = pg.get_attribute('#reviewBody .group.conflict input[data-rf=max_weight][value="500MB"]', 'data-ru')
    pg.click(f'[data-keep="{yt300}"]'); pg.wait_for_timeout(150)
    print('after Keep 300MB:', card_states(pg))
    pg.click(f'[data-drop="{yt500}"]'); pg.wait_for_timeout(150)
    print('after Remove 500MB:', card_states(pg), '|', pg.inner_text('#reviewLede'))
    print('300MB still on screen:', pg.locator(f'#reviewBody input[data-rf=max_weight][data-ru="{yt300}"]').count() == 1,
          '| 500MB faded:', pg.locator(f'#reviewBody td.rmcol input[data-ru="{yt500}"]').count() > 0)
    pg.locator('#reviewBody .group.conflict').first.screenshot(path=os.path.join(C.HERE, 'out-conflict.png'))

    # Undo, then redo, on the second card in the opposite order.
    card300 = '#reviewBody .group.conflict:has(.group-h .t:text-matches("300x250"))'
    td200 = pg.get_attribute(card300 + ' input[data-rf=max_weight][value="200MB"]', 'data-ru')
    td100 = pg.get_attribute(card300 + ' input[data-rf=max_weight][value="100MB"]', 'data-ru')
    pg.click(f'[data-drop="{td200}"]'); pg.click(f'[data-drop="{td200}"]'); pg.wait_for_timeout(100)
    print('after Remove + undo 200MB:', [c for c in card_states(pg) if '300x250' in c])
    pg.click(f'[data-drop="{td200}"]'); pg.click(f'[data-keep="{td100}"]'); pg.wait_for_timeout(150)
    print('after Remove 200MB, Keep 100MB:', [c for c in card_states(pg) if '300x250' in c], '|', pg.inner_text('#reviewLede'))

    print('confirm cards:', pg.eval_on_selector_all('#reviewBody .group.confirm', 'cs => cs.map(c => c.querySelector(".group-h .t").textContent + " | " + c.querySelector(".cstate").textContent)'))
    print('instructions shown:', pg.inner_text('#reviewBody .group.confirm .instr').split('\n')[:2])
    pg.locator('#reviewBody .group.confirm').first.screenshot(path=os.path.join(C.HERE, 'out-confirm.png'))
    inter = pg.get_attribute('#reviewBody .group.confirm input.pubin[value^="Display"]', 'data-ru')
    spot = pg.get_attribute('#reviewBody .group.confirm input.pubin[value="Spotify"]', 'data-ru')
    pg.click(f'[data-add="{inter}"]'); pg.click(f'[data-skip="{spot}"]'); pg.wait_for_timeout(150)
    print('after Add / Leave out:', pg.eval_on_selector_all('#reviewBody .group.confirm .cstate', 'els => els.map(e => e.textContent)'), '|', pg.inner_text('#reviewLede'))
    print('single-build labels:', pg.eval_on_selector_all('#reviewBody table.sub select[data-rf=variant]', 'els => [...new Set(els.map(e => e.options[0].textContent))]'))
    td2x = pg.get_attribute('#reviewBody .group.conflict input[data-rf=dimensions][value="1456x180"]', 'data-ru')
    td1x = pg.get_attribute('#reviewBody .group.conflict input[data-rf=dimensions][value="728x90"]', 'data-ru')
    print('728x90 vs 2x in conflict window:', bool(td2x and td1x))
    pg.click(f'[data-keep="{td1x}"]'); pg.click(f'[data-drop="{td2x}"]'); pg.wait_for_timeout(150)
    pg.click('#rvSave'); pg.wait_for_selector('.summary', timeout=20000); pg.wait_for_timeout(500)
    print('interscroller on tracker:', pg.locator('tr.row', has_text='Display / Programmatic').count(), '| spotify left out:', pg.locator('tr.row', has_text='Spotify').count() == 0)
    print('tracker rows:', pg.eval_on_selector_all('tr.row', 'rows => rows.map(r => r.querySelector(".u-size").textContent + " " + r.children[1].textContent + " " + r.children[5].textContent.trim() + " [" + r.querySelector(".u-sub").textContent + "]")'))
    print('Back to review button:', pg.locator('#backToReview').count() == 1)
    pg.click('#backToReview'); pg.wait_for_selector('#reviewScrim.open')
    print('reopened:', card_states(pg), '| back button:', pg.inner_text('#rvBack'))
    pg.click('#rvBack'); pg.wait_for_timeout(200)
    print('Cancel closes:', pg.locator('#reviewScrim.open').count() == 0)
    pg.click('#backToReview'); pg.wait_for_selector('#reviewScrim.open')
    yt500 = pg.get_attribute('#reviewBody .group.conflict input[data-rf=max_weight][value="500MB"]', 'data-ru')
    yt300 = pg.get_attribute('#reviewBody .group.conflict input[data-rf=max_weight][value="300MB"]', 'data-ru')
    pg.click(f'[data-drop="{yt500}"]'); pg.click(f'[data-keep="{yt500}"]'); pg.click(f'[data-keep="{yt300}"]'); pg.click(f'[data-drop="{yt300}"]'); pg.wait_for_timeout(150)
    print('changed my mind (keep 500MB instead):', card_states(pg)[0])
    pg.click('#rvSave'); pg.wait_for_selector('#reviewScrim.open', state='detached', timeout=20000); pg.wait_for_timeout(500)
    print('grouped tracker:', pg.eval_on_selector_all('main tbody > tr.pubgroup, main tbody > tr.row', 'rs => rs.map(r => r.classList.contains("pubgroup") ? "## " + r.textContent : "   " + r.querySelector(".u-size").textContent + " " + r.children[1].textContent)'))
    pg.screenshot(path=os.path.join(C.HERE, 'out-grouped.png'), full_page=True)
    print('tracker after re-save:', pg.eval_on_selector_all('tr.row', 'rows => rows.map(r => r.querySelector(".u-size").textContent + " " + r.children[5].textContent.trim() + " [" + r.querySelector(".u-sub").textContent + "]")'))
    saved = pg.evaluate("Object.entries(Object.fromEntries([...window.__db])).filter(([k]) => k.includes('/plan/')).flatMap(([k, v]) => v.units.filter(u => ['YouTube', 'Trade Desk'].includes(u.publisher)).map(u => u.publisher + ' ' + u.max_weight))")
    print('saved YouTube/Trade Desk versions:', saved)
    b.close()
print('ERRORS', C.errs)
