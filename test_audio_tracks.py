#!/usr/bin/env python3
"""
Test multi-audio track detection in the video player.
Navigates root -> MKV folder -> opens video -> opens audio menu ->
verifies web-demuxer probes tracks without the "Failed after N attempts" error.
"""

from playwright.sync_api import sync_playwright
import sys, time

FOLDER_NAME = "AppDrive"  # contains the MKV (folder "Athiradi..." holds the file)
MKV_FOLDER = "Athiradi"    # folder whose name matches the mkv
FILE_NAME_FRAG = "Athiradi.2026.1080p"

def run():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_context().new_page()
        logs = []
        page.on("console", lambda m: (logs.append(f"[{m.type}] {m.text}"),
                                      print(f"CONSOLE [{m.type}] {m.text}")))
        try:
            print("1. Navigate to app root")
            page.goto("http://localhost:3000/", wait_until="networkidle", timeout=45000)
            time.sleep(2)

            # Dismiss the welcome overlay ("Open the World") if present.
            ow = page.locator('button:has-text("Open the World")')
            if ow.count() and ow.first.is_visible():
                print("1b. Dismissing welcome overlay")
                ow.first.click()
                time.sleep(2.5)  # overlay animates out over ~1.5s
            page.wait_for_load_state("networkidle")
            time.sleep(1)

            print(f"2. Open folder containing the MKV ('{MKV_FOLDER}')")
            folder = page.locator(f'text=/{MKV_FOLDER}/i').first
            # Folder may be below the fold in the virtualized grid — scroll to it.
            folder.scroll_into_view_if_needed(timeout=15000)
            folder.wait_for(timeout=15000)
            folder.click()
            page.wait_for_load_state("networkidle")
            time.sleep(2)
            page.screenshot(path="test_folder.png")

            print(f"3. Open the video ('{FILE_NAME_FRAG}')")
            file_el = page.locator(f'text=/{FILE_NAME_FRAG}/i').first
            file_el.wait_for(timeout=15000)
            # hover to reveal preview button, else click card
            file_el.hover()
            time.sleep(0.5)
            preview = page.locator('button[title="Preview"]').first
            if preview.count() and preview.is_visible():
                preview.click()
            else:
                file_el.click()

            print("4. Wait for video player")
            page.wait_for_selector('[data-vjs-player]', timeout=20000)
            time.sleep(3)
            page.screenshot(path="test_player.png")

            print("5. Click audio button")
            audio_btn = page.locator('button[title*="Audio"]').first
            audio_btn.wait_for(timeout=10000)
            audio_btn.click()

            print("6. Wait for probe (up to 30s)")
            for _ in range(30):
                time.sleep(1)
                if any("Failed after" in l or "probe failed" in l.lower() for l in logs):
                    break
                # Menu shows track buttons once ready
                if page.locator('text=/Detecting tracks/i').count() == 0 and \
                   page.locator('button:has-text("·")').count() > 0:
                    break
            page.screenshot(path="test_audio_menu.png")

            errs = [l for l in logs if "Failed after" in l or "probe failed" in l.lower()]
            if errs:
                print("\nRESULT: FAIL — probe errored:")
                for e in errs: print("   ", e)
                sys.exit(1)

            # Count track rows (labels contain '·' from buildLabel, e.g. 'Malayalam · AC3 5.1')
            tracks = page.locator('div:has-text("Audio") button:has-text("·")').count()
            print(f"\nRESULT: PASS — no probe error. Track rows with codec labels: {tracks}")

        except Exception as e:
            print(f"\nEXCEPTION: {e}")
            page.screenshot(path="test_error.png")
            print("Recent logs:")
            for l in logs[-15:]: print("   ", l)
            sys.exit(2)
        finally:
            browser.close()

if __name__ == "__main__":
    run()
