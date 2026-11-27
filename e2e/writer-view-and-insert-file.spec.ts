import { expect, test, type Page } from "@playwright/test";

/** 视图导航停靠/拆分窗口与插入文件中的文字/附件测试（docs/writer-provenance.json）。 */

const CRC32_POLY = 0xedb88320;

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? CRC32_POLY : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeStoreZip(entries: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, "utf8");
    const dataBuf = Buffer.from(item.content, "utf8");
    const sum = crc32(dataBuf);
    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt32LE(sum, 14);
    localHdr.writeUInt32LE(dataBuf.length, 18);
    localHdr.writeUInt32LE(dataBuf.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localParts.push(localHdr, nameBuf, dataBuf);

    const centralHdr = Buffer.alloc(46);
    centralHdr.writeUInt32LE(0x02014b50, 0);
    centralHdr.writeUInt16LE(20, 4);
    centralHdr.writeUInt16LE(20, 6);
    centralHdr.writeUInt32LE(sum, 16);
    centralHdr.writeUInt32LE(dataBuf.length, 20);
    centralHdr.writeUInt32LE(dataBuf.length, 24);
    centralHdr.writeUInt16LE(nameBuf.length, 28);
    centralHdr.writeUInt32LE(offset, 42);
    centralParts.push(centralHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + dataBuf.length;
  }
  const centralSize = centralParts.reduce((acc, buf) => acc + buf.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function buildMinimalDocxBuffer(paragraphText: string): Buffer {
  const xmlDoc =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body><w:p><w:r><w:t>${paragraphText}</w:t></w:r></w:p></w:body></w:document>`;
  return writeStoreZip([{ name: "word/document.xml", content: xmlDoc }]);
}

async function openSubmenuItem(page: Page, tabLabel: string, ctrlId: string, itemRegex: RegExp): Promise<void> {
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf(tabLabel)).click();
  await page.locator(`.ribbon-groups-band [data-wo-ctrl-id="${ctrlId}"]`).first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: itemRegex }).first().click();
}

test("视图 → 导航窗格：靠左 / 靠右 / 隐藏", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await openSubmenuItem(page, "视图", "sp_ShowDocumentMap", /^靠左$/);
  const docMap = page.locator("#wo-writer-docmap-pane");
  await expect(docMap).toHaveAttribute("data-dock", "left");
  const leftBox = await docMap.boundingBox();
  const vpBoxLeft = await page.locator(".writer-viewport").boundingBox();
  expect(leftBox && vpBoxLeft && leftBox.x < vpBoxLeft.x).toBe(true);

  await openSubmenuItem(page, "视图", "sp_ShowDocumentMap", /^靠右$/);
  await expect(docMap).toHaveAttribute("data-dock", "right");
  const rightBox = await docMap.boundingBox();
  const vpBoxRight = await page.locator(".writer-viewport").boundingBox();
  expect(rightBox && vpBoxRight && rightBox.x > vpBoxRight.x).toBe(true);

  await openSubmenuItem(page, "视图", "sp_ShowDocumentMap", /^隐藏$/);
  await expect(docMap).toHaveCount(0);
});

test("视图 → 拆分窗口：水平拆分 / 纵向分割 / 实时同步镜像与保留滚动", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await openSubmenuItem(page, "视图", "Split Window", /^水平拆分$/);
  const splitPane = page.locator("#wo-writer-split-pane");
  await expect(splitPane).toHaveAttribute("data-split-dir", "horizontal");
  const mirrorBody = splitPane.locator(".wo-split-mirror-body");
  await expect(mirrorBody).toContainText("欢迎使用 Web Office 文字");

  await mirrorBody.evaluate((el) => { el.scrollTop = 48; });
  await page.evaluate(() => {
    const editor = document.getElementById("wo-writer-active-page");
    if (!editor) return;
    editor.insertAdjacentHTML("beforeend", "<p>SPLIT_SYNC_MARKER</p>");
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(mirrorBody).toContainText("SPLIT_SYNC_MARKER");
  const preservedScroll = await mirrorBody.evaluate((el) => el.scrollTop);
  expect(preservedScroll).toBeGreaterThanOrEqual(40);

  await openSubmenuItem(page, "视图", "Split Window", /^纵向分割$/);
  await expect(splitPane).toHaveAttribute("data-split-dir", "vertical");
  const splitBox = await splitPane.boundingBox();
  const vpBox = await page.locator(".writer-viewport").boundingBox();
  expect(splitBox && vpBox && splitBox.x > vpBox.x).toBe(true);

  await splitPane.locator('[data-action="cancel-split"]').click();
  await expect(splitPane).toHaveCount(0);
});

test("插入 → 对象附件：文件中的文字（txt 与 docx）及附件卡片", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  await page.locator("#wo-writer-active-page p").first().click();

  const txtChooserPromise = page.waitForEvent("filechooser");
  await openSubmenuItem(page, "插入", "sp_InsertObject", /^文件中的文字$/);
  const txtChooser = await txtChooserPromise;
  await txtChooser.setFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("导入TXT第一段\n导入TXT第二段", "utf8")
  });
  await expect(page.locator("#wo-writer-active-page")).toContainText("导入TXT第一段");
  await expect(page.locator("#wo-writer-active-page")).toContainText("导入TXT第二段");

  const docxChooserPromise = page.waitForEvent("filechooser");
  await openSubmenuItem(page, "插入", "sp_InsertObject", /^文件中的文字$/);
  const docxChooser = await docxChooserPromise;
  await docxChooser.setFiles({
    name: "sample.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: buildMinimalDocxBuffer("DOCX导入验证段落")
  });
  await expect(page.locator("#wo-writer-active-page")).toContainText("DOCX导入验证段落");

  const attachChooserPromise = page.waitForEvent("filechooser");
  await openSubmenuItem(page, "插入", "sp_InsertObject", /^附件$/);
  const attachChooser = await attachChooserPromise;
  await attachChooser.setFiles({
    name: "spec-sheet.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.alloc(2048, 0x25)
  });
  const card = page.locator('#wo-writer-active-page [data-wo-file-attachment="1"]');
  await expect(card).toContainText("PDF");
  await expect(card).toContainText("spec-sheet.pdf");
  await expect(card).toContainText("2.0 KB");
});
