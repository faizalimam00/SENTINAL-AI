"""Black-box browser regression. The public path only ever uses the temporary demo."""
import os
import shutil
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.request import urlopen

from playwright.sync_api import sync_playwright, expect


@contextmanager
def origin():
    if '--live' in sys.argv:
        host='https://sentinal-ai.faizalimam580.workers.dev'
        yield host
        return
    host='http://127.0.0.1:8541'
    with tempfile.TemporaryDirectory() as tmp:
        env=dict(os.environ,SENTINEL_DB=str(Path(tmp)/'browser.db'),SENTINEL_NO_WORKERS='1',
                 SENTINEL_INTEGRATIONS='{}',SENTINEL_HTTPS='0',SENTINEL_INVITE_ONLY='0')
        process=subprocess.Popen([sys.executable,'-m','uvicorn','main:app','--port','8541'],env=env)
        try:
            for _ in range(80):
                try:
                    with urlopen(host+'/api/health',timeout=1):
                        break
                except OSError:
                    time.sleep(.15)
            yield host
        finally:
            process.terminate()
            process.wait(timeout=10)


def exercise(browser,host):
    page=browser.new_page(viewport={'width':1440,'height':920})
    page.set_default_timeout(9000)
    errors=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.on('console',lambda msg:print(msg.text) if msg.type=='error' else None)
    for attempt in range(24 if '--live' in sys.argv else 1):
        response=page.reload() if attempt else page.goto(host+'/?demo=1#lab')
        if response and not response.ok:
            raise RuntimeError(f'HTTP {response.status} from {response.url}')
        if page.locator('meta[name="sentinel-release"][content="recovery-v2"]').count():
            break
        print('Waiting for Workers rollout',attempt+1, page.title(),page.locator('meta[name="sentinel-release"]').get_attribute('content'),flush=True)
        time.sleep(5)
    else:
        raise RuntimeError('Expected release not active')
    expect(page.locator('#analysis h3')).to_contain_text('payment provider')
    expect(page.locator('.spanline')).to_have_count(5)
    page.locator('#scenario').select_option(label='Healthy checkout')
    expect(page.locator('#analysis')).to_contain_text('No alert triggered')
    page.locator('#payload').fill('invalid')
    page.locator('#analyze').click()
    expect(page.locator('#problem')).to_contain_text('Invalid JSON')
    page.locator('#scenario').select_option(label='Slow shipment')
    with page.expect_download() as download:
        page.locator('#download').click()
    assert 'Shipping' in download.value.path().read_text()
    page.locator('nav a[href="#handoff"]').click()
    page.locator('.case').first.click()
    page.locator('[data-op="investigate"]').click()
    expect(page.locator('dialog')).to_contain_text('Matched evidence')
    page.locator('[data-op="remediate"]').click()
    page.locator('[data-op="approve"]').click()
    expect(page.locator('dialog')).to_contain_text('Three checkout probes passed')
    page.locator('[data-act="close"]').click()
    expect(page.locator('main')).to_contain_text('No open incidents')
    page.locator('nav a[href="#dashboard"]').click()
    expect(page.locator('.kpi')).to_have_count(4)
    page.set_viewport_size({'width':390,'height':844})
    page.goto(host+'/?demo=1#lab')
    expect(page.locator('#analysis')).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    if '--live' not in sys.argv:
        page.set_viewport_size({'width':1280,'height':800})
        page.goto(host+'/')
        page.locator('[data-act="register"]').click()
        for name,value in {'name':'QA','org_name':'Test','email':'test@example.invalid','password':'temporary-local-only'}.items():
            page.locator('#auth input[name="'+name+'"]').fill(value)
        page.get_by_role('button',name='Register',exact=True).click()
        page.locator('#source').select_option('ingest')
        expect(page.locator('main')).to_contain_text('Waiting for SDK events')
        page.locator('#source').select_option('simulation')
        expect(page.locator('.kpi')).to_have_count(4)
        page.locator('nav a[href="#recovery"]').click()
        page.get_by_label('Service label').fill('shop')
        page.get_by_role('button',name='Create monitor').click()
        expect(page.locator('#secret p')).to_contain_text('sam_')
        page.get_by_role('button',name='Hide key').click()
        page.on("dialog",lambda d:d.accept())
        page.get_by_role('button',name='Enable auto').click()
        expect(page.locator('#monitors')).to_contain_text('Automatic recovery needs')
        page.get_by_role('button',name='Pause').click()
        expect(page.locator('#monitors')).to_contain_text('paused')
        page.get_by_role('button',name='Revoke key').click()
        expect(page.locator('#monitors')).to_contain_text('No supervised services')
    else:
        page.goto(host+'/?demo=1#recovery')
        expect(page.locator('main')).to_contain_text('Supervised services')
        assert page.request.get(host+'/api/monitors').status==401
    assert not errors,errors
    print('Browser workflow passed')


if __name__=='__main__':
    with origin() as host, sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=shutil.which('google-chrome'),headless=True)
        exercise(browser,host)
        browser.close()
