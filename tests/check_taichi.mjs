import { chromium } from '/Users/ngmt4a.mtk/Projects/violin-sakkyoku-test/node_modules/playwright/index.mjs';

const [url, originalUrl] = process.argv.slice(2);
if (!url) {
  console.error('使い方: node tests/check_taichi.mjs URL [元の版のURL]');
  process.exit(1);
}
let failures = 0;
const browser = await chromium.launch({ channel: 'chrome' });
// Fresh storage for each run, without changing the application's storage through script.
const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
const page = await context.newPage();
page.setDefaultTimeout(10000);
function assert(ok, message) { if (!ok) throw new Error(message); }
async function check(name, fn) {
  try { await fn(); console.log(`合格: ${name}`); }
  catch (e) { failures++; console.error(`不合格: ${name}: ${e.message}`); }
}

const cells = '#s3 .cell[data-col][data-row]';
const selector = (col, row) => `${cells}[data-col="${col}"][data-row="${row}"]`;
async function visibleCells() {
  // Only rendered DOM is read; no application variables or functions are accessed.
  return page.locator(cells).evaluateAll(elements => elements.map(el => ({
    col: Number(el.dataset.col), row: Number(el.dataset.row),
    on: el.classList.contains('on'), rest: el.classList.contains('restcol'),
    tail: el.classList.contains('tail'),
  })));
}
async function cell(col, row) {
  if (!(await page.locator(selector(col, row)).isVisible())) {
    const tabs = page.locator('#halfTabs button');
    const count = await tabs.count();
    for (let i = 0; i < count; i++) {
      await tabs.nth(i).click();
      if (await page.locator(selector(col, row)).isVisible()) break;
    }
  }
  await page.locator(selector(col, row)).click();
}
async function notes() {
  const rendered = new Map();
  function collect(items) {
    // A tab click replaces the grid, so replace each column rather than appending it.
    for (const col of new Set(items.map(item => item.col))) rendered.set(col, []);
    for (const item of items) rendered.get(item.col).push(item);
  }
  collect(await visibleCells());
  if (rendered.size !== 16) {
    const tabs = page.locator('#halfTabs button');
    const selected = await page.locator('#halfTabs button.on').getAttribute('data-half');
    const count = await tabs.count();
    assert(count > 1, '16列が出ておらず、切替タブもない');
    for (let i = 0; i < count; i++) {
      await tabs.nth(i).click();
      collect(await visibleCells());
    }
    await page.locator(`#halfTabs button[data-half="${selected}"]`).click();
  }
  assert(rendered.size === 16, `盤面が${rendered.size}列しか読めない`);
  return Array.from({ length: 16 }, (_, col) => {
    const items = rendered.get(col);
    assert(items?.length === 8 && new Set(items.map(item => item.row)).size === 8,
      `${col}列の8段がそろっていない`);
    const heads = items.filter(item => item.on);
    const tails = items.filter(item => item.tail);
    const rests = items.filter(item => item.rest);
    assert(heads.length <= 1 && tails.length <= 1, `${col}列に複数の音がある`);
    assert(rests.length === 0 || rests.length === 8, `${col}列の休み表示が不完全`);
    assert(!(heads.length && tails.length) && !(rests.length && (heads.length || tails.length)),
      `${col}列の音・続き・休み表示が重複`);
    if (rests.length) return { rest: true };
    if (heads.length) return { row: heads[0].row };
    if (tails.length) return { tail: true, row: tails[0].row };
    return null;
  });
}
function maxSameRun(columns) {
  let last, run = 0, max = 0;
  for (const note of columns) {
    // Rests, gaps and tails neither count as a head nor break a run.
    if (!note || note.rest || note.tail) continue;
    run = note.row === last ? run + 1 : 1;
    last = note.row;
    max = Math.max(max, run);
  }
  return max;
}
async function setLength(length) {
  const button = page.locator(`.lenRow button[data-len="${length}"]`);
  await button.click();
  assert((await button.getAttribute('class')).split(/ +/).includes('on'), `長さ${length}を選べない`);
}
async function reset(mode, target = url) {
  await page.goto(target);
  const modeButton = page.locator(mode === 'kantan' ? '#modeKantan' : '#modeJikkuri');
  await modeButton.click();
  assert((await modeButton.getAttribute('class')).split(/ +/).includes('on'), 'モードが選ばれていない');
  await page.locator('#startBtn').click();
  await page.locator('#diceMood').click();
  await page.locator('#toBanso').click();
  await page.locator('#toMelody').click();
  await page.locator('#s3').waitFor({ state: 'visible' });
  if (mode === 'jikkuri') await setLength(1);
  assert((await notes()).every(note => note === null), '開始時の盤面が空ではない');
}
async function hint(fragment) {
  // Read immediately after the rejected click, before the temporary hint expires.
  const text = await page.locator('#toDone').textContent();
  assert(text.includes(fragment), `案内が違う: ${JSON.stringify(text)}`);
}

try {
  for (const mode of ['kantan', 'jikkuri']) {
    await check(`a/g: ${mode} 同じ段は2個まで・拒否の案内・別の段は置ける`, async () => {
      await reset(mode);
      await cell(0, 0); await cell(1, 0); await cell(2, 0);
      await hint('おなじ 音は 2こ まで');
      let n = await notes();
      assert(n[0]?.row === 0 && n[1]?.row === 0 && n[2] === null, '3個目の制限が違う');
      await cell(2, 1); n = await notes();
      assert(n[2]?.row === 1, '別の段を置けない');
    });
    await check(`b: ${mode} 空の列をはさんでも続く`, async () => {
      await reset(mode);
      await cell(0, 0); await cell(2, 0); await cell(4, 0);
      const n = await notes();
      assert(n[0]?.row === 0 && n[2]?.row === 0 && n[1] === null && n[3] === null && n[4] === null,
        '空の列をはさんだ3個目の制限が違う');
    });
    await check(`c: ${mode} 休みをはさんでも続く`, async () => {
      await reset(mode);
      await cell(0, 0);
      await page.locator('#restBtn').click(); await cell(1, 0);
      await page.locator('#restBtn').click();
      await cell(2, 0); await cell(3, 0);
      const n = await notes();
      assert(n[0]?.row === 0 && n[1]?.rest && n[2]?.row === 0 && n[3] === null,
        '休みをはさんだ3個目の制限が違う');
    });
    await check(`d/g: ${mode} 消せない音の案内・別の段への置きかえ`, async () => {
      await reset(mode);
      const rows = [0, 0, 1, 0, 0];
      for (const [col, row] of rows.entries()) await cell(col, row);
      assert((await notes()).slice(0, 5).every((note, col) => note?.row === rows[col]), '消す前の配置が違う');
      await cell(2, 1); await hint('けすと おなじ 音が 3こ');
      assert((await notes())[2]?.row === 1, '真ん中の音を消せた');
      await cell(2, 2);
      assert((await notes()).slice(0, 5).every((note, col) => note?.row === (col === 2 ? 2 : rows[col])),
        '別の段への置きかえが違う');
    });
    await check(`e: ${mode} おまかせ30回すべて最大連続数2以下`, async () => {
      await reset(mode);
      for (let i = 0; i < 30; i++) {
        await page.locator('#autoMel').click();
        const n = await notes();
        assert(n.some(note => note && !note.rest && !note.tail), `${i + 1}回目が空`);
        const max = maxSameRun(n);
        assert(max <= 2, `${i + 1}回目の最大連続数が${max}`);
      }
    });
  }
  await check('f/g: じっくりの長さ2も1音と数え、3個目を拒否する', async () => {
    await reset('jikkuri'); await setLength(2);
    await cell(0, 0); await cell(2, 0); await cell(4, 0);
    await hint('おなじ 音は 2こ まで');
    const n = await notes();
    assert(n[0]?.row === 0 && !n[0].tail && n[1]?.tail && n[1].row === 0 &&
      n[2]?.row === 0 && !n[2].tail && n[3]?.tail && n[3].row === 0 && n[4] === null && n[5] === null,
      '長さ2の音の頭・続き・3個目の制限が違う');
    assert(maxSameRun(n) === 2, '長い音の数え方が違う');
  });
  await check('h: できた！→とっておくで太一版の保存鍵だけがある', async () => {
    await reset('kantan');
    for (const [col, row] of [0, 0, 1, 1].entries()) await cell(col, row);
    assert((await page.locator('#toDone').textContent()).includes('できた！'), 'できた！にならない');
    await page.locator('#toDone').click();
    await page.locator('#saveBtn').click();
    assert((await page.locator('#saveMsg').textContent()).includes('とっておいたよ'), '保存成功の案内がない');
    const keys = await page.evaluate(() => ({
      old: localStorage.getItem('ongaku-kids-v1'),
      current: localStorage.getItem('ongaku-kids-taichi-v1'),
    }));
    assert(keys.old === null && keys.current !== null, '保存鍵が違う');
  });
  if (originalUrl) {
    for (const mode of ['kantan', 'jikkuri']) {
      await check(`i: 元の版の${mode}は同じ段を3個置ける`, async () => {
        await reset(mode, originalUrl);
        await cell(0, 0); await cell(1, 0); await cell(2, 0);
        const n = await notes();
        assert(n.slice(0, 3).every(note => note?.row === 0 && !note.tail), '元の版で3個目が置かれない');
      });
    }
  }
} finally {
  await browser.close();
}
if (failures) process.exitCode = 1;
