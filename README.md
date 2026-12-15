# Its-a-mOracle!

A small browser extension that does the repetitive part of translating and approving documents (DO) and articles (AR) in Oracle Service Cloud Knowledge (InfoManager).

It works in Chrome, Edge and Vivaldi, on both Windows and Mac.

## What it does

When the translation screen is open, a **⚡ Translate & approve** button appears in the bottom-right corner of the page. Above it is a **Suppress notifications** tickbox, and below it the **Exit when done** and **Batch translations** tickboxes.

Pressing the button runs these steps for you:

1. **Copy All from Source**
2. Sets **Suppress subscription notifications** to match your tickbox
3. **Save Document**
4. **Approve**
5. **Approve**
6. **Done**, to leave the article. This step only runs if **Exit when done** or **Batch translations** is ticked.

### Batch translations

An article has one **Translation** task per language in your task list, all with the same ID (for example `AR12345`). With **Batch translations** ticked, after **Done** the extension goes back to the task list, opens the next Translation task with the same ID, and runs the steps again. It stops when there are none left and shows how many it translated. While it's ticked, **Exit when done** is greyed out, because a batch always ends each article with **Done**.

For safety it also stops if a finished task is still in the list (so it never redoes one), and after 25 translations in one go. Open the first task from the task list so the extension knows which article it is.

A progress bar with a **Cancel** button shows while it runs. If a step can't be completed, the extension stops and shows a red message so you can finish that item by hand. It never skips ahead. If the notifications setting can't be applied, it stops before saving.

The tickboxes are remembered between items.

## Install

1. Download **Its-a-mOracle.zip** from the [latest release](../../releases/latest) and unzip it.
   - Windows: right-click the zip → **Extract All…**
   - Mac: double-click the zip.
2. Move the unzipped **Its-a-mOracle** folder somewhere it can stay. The browser loads the extension from that folder, so don't delete it or leave it in Downloads.
3. Open the extensions page:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Vivaldi: `vivaldi:extensions`
4. Turn on **Developer mode**. In Edge, it's in the left-hand panel.
5. Click **Load unpacked** and select the **Its-a-mOracle** folder, the one that contains `manifest.json`.
6. Reload your Oracle Service Cloud tab.

## Update

Replace the files in your **Its-a-mOracle** folder with the ones from the new release. Then click the reload button on the extension's card on the extensions page, and reload the Oracle tab.

## Notes

- The extension only runs on `*.custhelp.com` pages.
- It finds Oracle's buttons by their English labels. If your Oracle interface is in another language, it won't find them.

---

Not affiliated with or endorsed by Oracle. Oracle is a registered trademark of Oracle Corporation.
